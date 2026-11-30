import { NormalizedAlertSchema, type NormalizedAlert } from '../../shared/alert-schema';
import { stableUuid } from '../lib/stableId';

/**
 * Stage 6: Transport for NSW Live Traffic Hazards ([feed:nsw]).
 *
 * Source: the public Live Traffic GeoJSON layers (no key needed, checked
 * 30 Nov 2026), © Transport for NSW, CC BY - attribution "Transport for
 * NSW" on every alert and the attribution screen. The keyed Open Data Hub
 * API serves the same data and can replace FEED_BASE once a key exists.
 *
 * Mapping (from the live feed, 30 Nov 2026):
 *   CRASH                       -> accident
 *   BREAKDOWN / HAZARD          -> hazard (ROAD_DAMAGE, BREAKDOWN...)
 *   ADVERSE WEATHER, water/flood-> hazard FLOOD
 *   fire layer                  -> hazard FIRE
 *   flood layer                 -> hazard FLOOD
 *   anything saying the road is closed -> closure (keeps FLOOD/FIRE subtype)
 *   roadworks / planned items   -> only while the road is actually closed
 *   major events, alpine, ferries, "changed conditions" -> skipped unless closed
 */
export const NSW_AUTHORITY = 'Transport for NSW';
export const FEED_BASE = 'https://data.livetraffic.com/traffic/hazards/';
export const NSW_LAYERS = ['incident-open', 'fire-open', 'flood-open', 'roadwork-open'] as const;
export type NswLayer = (typeof NSW_LAYERS)[number];

/** Official hazards start high (owner decision 30 Nov 2026). */
export const OFFICIAL_HAZARD_CONFIDENCE = 90;
/** Every run pushes expiry this far out; a dead feed lets its alerts lapse
 * within this window instead of showing stale ones for days. */
export const ROLLING_EXPIRY_MS = 20 * 60_000;
/** A line/area alert's radius is capped - a 200 km closure is announced
 * from its nearest point by road matching, not as a giant circle. */
const MAX_RADIUS_M = 5_000;

interface NswRoad {
  mainStreet?: string;
  suburb?: string;
}

interface NswProperties {
  mainCategory?: string;
  subCategoryA?: string | null;
  displayName?: string;
  headline?: string;
  adviceA?: string;
  adviceB?: string;
  otherAdvice?: string;
  incidentKind?: string;
  created?: number;
  start?: number;
  end?: number | null;
  ended?: boolean;
  roads?: NswRoad[];
  periods?: NswPeriod[];
}

/** A planned item's working window ("Weekdays 7:00am-6:00pm, road
 * Affected"). Only roadextent "Closed" is a real closure; "Affected" means
 * lanes or speed, not a closed road. */
export interface NswPeriod {
  closureType?: string;
  roadextent?: string;
  fromDay?: string;
  toDay?: string;
  startTime?: string;
  finishTime?: string;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Day of week (0 = Sunday) and minutes past midnight in Sydney time. */
export function sydneyClock(nowMs: number): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    weekday: 'long',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  return { day: DAYS.indexOf(get('weekday').toLowerCase()), minutes: hour * 60 + Number(get('minute')) };
}

function parseClock(value: string | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec((value ?? '').trim());
  if (!match) return null;
  let hour = Number(match[1]) % 12;
  if (match[3].toLowerCase() === 'pm') hour += 12;
  return hour * 60 + Number(match[2]);
}

function dayMatches(period: NswPeriod, day: number): boolean {
  const from = (period.fromDay ?? '').trim().toLowerCase();
  const to = (period.toDay ?? '').trim().toLowerCase();
  if (!from || from === 'every day' || from === 'daily') return true;
  if (from === 'weekdays') return day >= 1 && day <= 5;
  if (from === 'weekends') return day === 0 || day === 6;
  const start = DAYS.indexOf(from);
  if (start < 0) return false;
  const end = DAYS.indexOf(to);
  if (end < 0) return day === start;
  return start <= end ? day >= start && day <= end : day >= start || day <= end;
}

/** Whether this period has the road fully closed at this moment. */
export function periodClosedNow(period: NswPeriod, nowMs: number): boolean {
  if ((period.roadextent ?? '').toLowerCase() !== 'closed') return false;
  const start = parseClock(period.startTime);
  const finish = parseClock(period.finishTime);
  if (start === null || finish === null) return false;
  const { day, minutes } = sydneyClock(nowMs);
  if (start <= finish) return dayMatches(period, day) && minutes >= start && minutes < finish;
  // Overnight (9:30pm-4:30am): the evening belongs to today's start day,
  // the small hours to yesterday's.
  if (minutes >= start) return dayMatches(period, day);
  if (minutes < finish) return dayMatches(period, (day + 6) % 7);
  return false;
}

export interface NswFeature {
  id: number | string;
  geometry: { type: string; coordinates: unknown };
  properties: NswProperties;
}

const CLOSED = /\b(road|roads|bridge|highway|lanes?)\s+(is\s+|are\s+)?closed\b|\bclosure\b|\bclosed\s+in\s+both\s+directions\b/i;

function text(p: NswProperties): string {
  return [p.displayName, p.headline, p.adviceA, p.adviceB, p.otherAdvice, p.subCategoryA]
    .filter((part): part is string => typeof part === 'string' && part !== 'null')
    .join(' ');
}

function subtypeFor(layer: NswLayer, p: NswProperties): string | null {
  const t = text(p);
  if (layer === 'fire-open' || /\b(bush|grass)?fire\b/i.test(t)) return 'FIRE';
  if (layer === 'flood-open' || /flood|water over road/i.test(t)) return 'FLOOD';
  const category = (p.mainCategory ?? '').toUpperCase();
  if (category === 'BREAKDOWN') return 'BREAKDOWN';
  // The feed often leaves subCategoryA as the string "null" and puts the
  // kind only in displayName ("HAZARD Road damage") - strip the category.
  const fromName = (p.displayName ?? '').toUpperCase().startsWith(category)
    ? (p.displayName ?? '').slice(category.length)
    : '';
  const sub = (p.subCategoryA && p.subCategoryA !== 'null' ? p.subCategoryA : fromName).trim().toUpperCase();
  if (sub) return sub.replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || null;
  return null;
}

/** Point for the alert, plus a radius covering a line/area feature. */
function locate(geometry: NswFeature['geometry']): { lat: number; lng: number; radius_m: number } | null {
  const points: [number, number][] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number') {
      points.push([value[0], value[1]]);
    } else if (Array.isArray(value)) {
      value.forEach(collect);
    }
  };
  collect(geometry?.coordinates);
  if (points.length === 0) return null;
  const lng = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const lat = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  let radius = 0;
  for (const [x, y] of points) {
    const dx = (x - lng) * 111_320 * Math.cos((lat * Math.PI) / 180);
    const dy = (y - lat) * 110_574;
    radius = Math.max(radius, Math.hypot(dx, dy));
  }
  // Australia only - a stray (0,0) or swapped pair is dropped, not mapped.
  if (lat > -8 || lat < -45 || lng < 110 || lng > 156) return null;
  return { lat, lng, radius_m: Math.min(MAX_RADIUS_M, Math.round(radius)) };
}

/** One feed item -> one alert, or null when it isn't something drivers
 * need called out (or isn't valid). Pure: the runner and tests share it. */
export function mapNswFeature(feature: NswFeature, layer: NswLayer, nowMs: number): NormalizedAlert | null {
  const p = feature.properties ?? {};
  if (p.ended) return null;
  const where = locate(feature.geometry);
  if (!where) return null;
  const category = (p.mainCategory ?? '').toUpperCase();
  const planned = (p.incidentKind ?? '').toLowerCase() === 'planned' || layer === 'roadwork-open';
  const periods = Array.isArray(p.periods) ? p.periods : [];
  // Planned work with working hours is only a closure inside a window where
  // the road is fully "Closed" - most roadworks only narrow lanes, and only
  // at set hours. Without periods, fall back to what the text says.
  const closed = periods.length > 0 ? periods.some((period) => periodClosedNow(period, nowMs)) : CLOSED.test(text(p));
  // A planned item only matters while it's actually happening and closing a road.
  if (planned && (!closed || (p.start && p.start > nowMs) || (p.end && p.end < nowMs))) return null;

  const subtype = subtypeFor(layer, p);
  let type: NormalizedAlert['type'] | null;
  if (closed) type = 'closure';
  else if (category === 'CRASH') type = 'accident';
  else if (layer === 'fire-open' || layer === 'flood-open') type = 'hazard';
  else if (category === 'HAZARD' || category === 'BREAKDOWN') type = 'hazard';
  else if (category === 'ADVERSE WEATHER') type = 'hazard';
  else type = null;
  if (!type) return null;

  const end = typeof p.end === 'number' && p.end > nowMs ? p.end : null;
  const expiresMs = Math.min(end ?? Number.POSITIVE_INFINITY, nowMs + ROLLING_EXPIRY_MS);
  const createdMs = typeof p.created === 'number' && p.created <= nowMs ? p.created : nowMs;
  const street = p.roads?.[0]?.mainStreet?.trim() || null;

  const candidate = {
    id: stableUuid(`nsw:${layer}:${feature.id}`),
    type,
    lat: where.lat,
    lng: where.lng,
    radius_m: where.radius_m,
    confidence: OFFICIAL_HAZARD_CONFIDENCE,
    source: 'official' as const,
    first_seen: new Date(createdMs).toISOString(),
    expires_at: new Date(expiresMs).toISOString(),
    corroboration_count: 0,
    street: street ? street.slice(0, 120) : null,
    subtype,
    authority: NSW_AUTHORITY,
  };
  const parsed = NormalizedAlertSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export interface FeedRun {
  alerts: NormalizedAlert[];
  /** Layers that failed - their existing alerts are left to lapse, not closed. */
  failedLayers: string[];
}

type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export async function fetchNswHazards(nowMs: number, fetcher: Fetcher = fetch): Promise<FeedRun> {
  const alerts: NormalizedAlert[] = [];
  const failedLayers: string[] = [];
  await Promise.all(
    NSW_LAYERS.map(async (layer) => {
      try {
        const res = await fetcher(`${FEED_BASE}${layer}.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { features?: NswFeature[] };
        if (!Array.isArray(body.features)) throw new Error('no features array');
        for (const feature of body.features) {
          const alert = mapNswFeature(feature, layer, nowMs);
          if (alert) alerts.push(alert);
        }
      } catch (error) {
        console.warn(`[feed:nsw] ${layer} failed`, error);
        failedLayers.push(layer);
      }
    })
  );
  return { alerts, failedLayers };
}
