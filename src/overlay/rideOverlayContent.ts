import type { WazeAlert } from '../api/waze/types';
import type { FixedSpeedCamera } from '../data/fixedSpeedCameras';
import type { GeoPoint } from '../geo/types';
import { FIXED_CAMERA_CORRIDOR_M, ON_ROUTE_CORRIDOR_M } from '../handoff/onRouteCounts';
import type { FeedState } from '../screens/cruise/feedState';
import { wazeTypeToAlertFilter, type AlertFilterCategory } from '../store/settingsDefaults';
import { colors } from '../theme/tokens';
import { ROADKILL_ALERTS_ENABLED } from '../config/featureFlags';

/**
 * What the "Riding shotgun" strip over the nav app says (Android overlay,
 * mockup board 4). Plain TypeScript: the trip runtime builds it on every
 * fix, the native module only draws it.
 */
/** How a page catches the eye - the strip's whole fill changes:
 * police flash blue/red like a light bar, cameras are amber with a white
 * "flash", hazards (crash, closure, traffic, hazard) pulse coral, animals
 * pulse green; 'none' is the navy greeting / summary page. */
export type OverlayEffect = 'police' | 'camera' | 'hazard' | 'animal' | 'none';

export interface RideOverlayPage {
  /** "Speed camera · 1.4 km". */
  title: string;
  /** Street or route summary, plus any feed problem in words. */
  subtitle: string;
  /** Outline colour for this page. */
  accentColor: string;
  effect: OverlayEffect;
}

export interface RideOverlayState {
  /** The strip rotates through these (native timer, ~5 s each). */
  pages: RideOverlayPage[];
  /** Ping centre: teal live, amber stale, coral offline. */
  dotColor: string;
}

/** How many upcoming alerts the strip cycles through. */
const MAX_ALERT_PAGES = 3;

const LABEL: Record<AlertFilterCategory, string> = {
  police: 'Police',
  mobile_camera: 'Mobile camera',
  fixed_camera: 'Speed camera',
  traffic: 'Traffic',
  accident: 'Crash',
  closure: 'Road closed',
  roadkill: 'Animal on road',
  hazard: 'Hazard',
};

const COLOR: Record<AlertFilterCategory, string> = {
  police: colors.police,
  mobile_camera: colors.camera,
  fixed_camera: colors.camera,
  traffic: colors.critical,
  accident: colors.critical,
  closure: colors.critical,
  roadkill: colors.roadkill,
  hazard: colors.critical,
};

const EFFECT: Record<AlertFilterCategory, OverlayEffect> = {
  police: 'police',
  mobile_camera: 'camera',
  fixed_camera: 'camera',
  traffic: 'hazard',
  accident: 'hazard',
  closure: 'hazard',
  roadkill: 'animal',
  hazard: 'hazard',
};

const FEED_DOT: Record<FeedState, string> = {
  live: colors.accent,
  stale: colors.caution,
  paused: colors.caution,
  offline: colors.critical,
};

/** Behind the driver by more than this along the route = passed. */
const PASSED_TOLERANCE_M = 30;

export interface RideOverlayInput {
  ride: {
    status: string;
    destination: { label: string } | null;
    route: { polyline: GeoPoint[] } | null;
  };
  driver: GeoPoint | null;
  alerts: readonly WazeAlert[];
  fixedCameras: readonly FixedSpeedCamera[];
  feedState: FeedState;
  /** When the driver first got moving on this ride - the stand-in for
   * "started navigating" (nav apps don't tell other apps when Start is
   * pressed). null = not moving yet: no strip. */
  journeyStartedAtMs: number | null;
  nowMs: number;
}

/** How long the strip greets the driver before switching to alerts. */
export const GREETING_MS = 15_000;
export const GREETING = "Shotgun's riding with you";

export function buildRideOverlay(input: RideOverlayInput): RideOverlayState | null {
  const { ride, driver, feedState } = input;
  if (ride.status !== 'riding' || !ride.destination || !ride.route || ride.route.polyline.length < 2) return null;
  if (input.journeyStartedAtMs === null) return null;
  const greeting = input.nowMs - input.journeyStartedAtMs < GREETING_MS;
  const polyline = ride.route.polyline;
  const driverAlong = driver ? projectAlong(driver, polyline) : null;

  const ahead: { category: AlertFilterCategory; meters: number; street: string | null }[] = [];
  const consider = (point: GeoPoint, category: AlertFilterCategory, corridor: number, street: string | null) => {
    const p = projectAlong(point, polyline);
    if (p.offRouteMeters > corridor) return;
    const meters = driverAlong ? p.alongMeters - driverAlong.alongMeters : p.alongMeters;
    if (meters < -PASSED_TOLERANCE_M) return;
    ahead.push({ category, meters: Math.max(0, meters), street });
  };
  for (const alert of input.alerts) {
    const category = wazeTypeToAlertFilter(alert.type);
    if (category === 'roadkill' && !ROADKILL_ALERTS_ENABLED) continue;
    if (category) consider({ latitude: alert.latitude, longitude: alert.longitude }, category, ON_ROUTE_CORRIDOR_M, alert.street?.trim() || null);
  }
  for (const camera of input.fixedCameras) consider(camera.position, 'fixed_camera', FIXED_CAMERA_CORRIDOR_M, camera.label.split(',')[0]?.trim() || null);
  ahead.sort((a, b) => a.meters - b.meters);

  const onRoute = ahead.length === 1 ? '1 on route' : `${ahead.length} on route`;
  // Degraded confidence rides on every page, so rotation never hides it.
  const feed =
    feedState === 'offline'
      ? ' · Offline, alerts may be out of date'
      : feedState === 'stale'
        ? ' · Alerts not updating'
        : '';
  const summary = `${ride.destination.label} · ${onRoute}${feed}`;

  let pages: RideOverlayPage[];
  if (greeting) {
    pages = [{ title: GREETING, subtitle: `On this journey to ${summary}`, accentColor: colors.accent, effect: 'none' }];
  } else if (ahead.length === 0) {
    // Never reads as "all clear": a quiet route says it's only what's known.
    pages = [{ title: 'Nothing reported on your route so far', subtitle: summary, accentColor: colors.accent, effect: 'none' }];
  } else {
    pages = ahead.slice(0, MAX_ALERT_PAGES).map((item, i) => ({
      title: `${i === 0 ? '' : 'Then '}${LABEL[item.category]} · ${formatMeters(item.meters)}`,
      subtitle: `${item.street ?? 'On your route'}${feed}`,
      accentColor: COLOR[item.category],
      effect: EFFECT[item.category],
    }));
    pages.push({ title: `${onRoute} to ${ride.destination.label}`, subtitle: `Shotgun's watching the road${feed}`, accentColor: colors.accent, effect: 'none' });
  }
  return { pages, dotColor: FEED_DOT[feedState] };
}

export function formatMeters(meters: number): string {
  if (meters < 1000) return `${Math.max(50, Math.round(meters / 50) * 50)} m`;
  return meters < 10_000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters / 1000)} km`;
}

/**
 * Where a point sits along the polyline: metres from the start to its
 * closest projection, and how far off the line it is. Local equirectangular
 * maths - fine at route scale.
 */
export function projectAlong(point: GeoPoint, polyline: readonly GeoPoint[]): { alongMeters: number; offRouteMeters: number } {
  const R = 6_371_000;
  const lat0 = (point.latitude * Math.PI) / 180;
  const toXY = (p: GeoPoint) => ({
    x: ((p.longitude * Math.PI) / 180) * Math.cos(lat0) * R,
    y: ((p.latitude * Math.PI) / 180) * R,
  });
  const q = toXY(point);
  let best = { alongMeters: 0, offRouteMeters: Number.POSITIVE_INFINITY };
  let walked = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = toXY(polyline[i]);
    const b = toXY(polyline[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2));
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const off = Math.hypot(q.x - px, q.y - py);
    const segLen = Math.sqrt(len2);
    if (off < best.offRouteMeters) best = { alongMeters: walked + t * segLen, offRouteMeters: off };
    walked += segLen;
  }
  return best;
}
