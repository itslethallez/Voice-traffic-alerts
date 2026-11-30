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
 *
 * Calm by design (30 Nov 2026): the nav app needs the driver's glances, so
 * the strip stays a small pill until something on the route is within
 * EXPAND_WITHIN_M, then shows that one thing - no timed rotation. It only
 * flashes briefly when that thing first appears and again when it gets
 * within URGENT_WITHIN_M (native side, keyed by `flashKey`).
 */
/** Fill style: police deep blue (flashing blue/red briefly), cameras amber
 * (white camera-flash briefly), hazards coral, animals green; 'none' is the
 * navy pill / greeting. */
export type OverlayEffect = 'police' | 'camera' | 'hazard' | 'animal' | 'none';

export interface RideOverlayState {
  title: string;
  /** Second line; empty in the compact pill. */
  subtitle: string;
  /** Outline colour (navy pill / greeting) - the alert colour otherwise. */
  accentColor: string;
  effect: OverlayEffect;
  /** Small "Riding shotgun · 3 on route" pill: nothing close enough yet. */
  compact: boolean;
  /** A new value makes the native side flash for a few seconds; null = no
   * flash. Changes when a new alert leads and when it crosses 500 m. */
  flashKey: string | null;
  /** Ping centre: teal live, amber stale, coral offline. */
  dotColor: string;
  /** Stage 5: show Reroute / Keep going buttons (a reroute offer is live). */
  actions: boolean;
}

/** A live Stage 5 reroute offer, as the strip shows it. */
export interface RideOverlayOffer {
  alertId: string;
  point: GeoPoint;
  /** "Crash", "Road closed"... */
  label: string;
  /** "adds about 3 min" */
  cost: string;
  animal: boolean;
}

/** Expand from the pill when the nearest thing on the route is this close. */
export const EXPAND_WITHIN_M = 2_000;
/** Second brief flash when it gets this close. */
export const URGENT_WITHIN_M = 500;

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
  /** Stage 5 reroute offer in play, or null. */
  offer?: RideOverlayOffer | null;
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

  const ahead: { id: string; category: AlertFilterCategory; meters: number; street: string | null }[] = [];
  const consider = (id: string, point: GeoPoint, category: AlertFilterCategory, corridor: number, street: string | null) => {
    const p = projectAlong(point, polyline);
    if (p.offRouteMeters > corridor) return;
    const meters = driverAlong ? p.alongMeters - driverAlong.alongMeters : p.alongMeters;
    if (meters < -PASSED_TOLERANCE_M) return;
    ahead.push({ id, category, meters: Math.max(0, meters), street });
  };
  for (const alert of input.alerts) {
    const category = wazeTypeToAlertFilter(alert.type);
    if (category === 'roadkill' && !ROADKILL_ALERTS_ENABLED) continue;
    if (category) consider(alert.alert_id, { latitude: alert.latitude, longitude: alert.longitude }, category, ON_ROUTE_CORRIDOR_M, alert.street?.trim() || null);
  }
  for (const camera of input.fixedCameras) consider(camera.id, camera.position, 'fixed_camera', FIXED_CAMERA_CORRIDOR_M, camera.label.split(',')[0]?.trim() || null);
  ahead.sort((a, b) => a.meters - b.meters);

  const onRoute = ahead.length === 1 ? '1 on route' : `${ahead.length} on route`;
  // Degraded confidence is always said, pill or not.
  const feed =
    feedState === 'offline'
      ? ' · Offline, alerts may be out of date'
      : feedState === 'stale'
        ? ' · Alerts not updating'
        : '';
  const dotColor = FEED_DOT[feedState];
  const base = { accentColor: colors.accent, effect: 'none' as const, flashKey: null, dotColor, actions: false };

  // A reroute offer takes the strip until it's answered or withdrawn: the
  // buttons are the point.
  if (input.offer) {
    const offer = input.offer;
    const along = projectAlong(offer.point, polyline).alongMeters - (driverAlong?.alongMeters ?? 0);
    return {
      title: `${offer.label} · ${formatMeters(Math.max(0, along))}`,
      subtitle: `Go around it? ${offer.cost[0].toUpperCase()}${offer.cost.slice(1)}${feed}`,
      accentColor: offer.animal ? colors.roadkill : colors.critical,
      effect: offer.animal ? 'animal' : 'hazard',
      compact: false,
      flashKey: `${offer.alertId}:offer`,
      dotColor,
      actions: true,
    };
  }

  if (greeting) {
    return { ...base, title: GREETING, subtitle: `On this journey to ${ride.destination.label} · ${onRoute}${feed}`, compact: false };
  }

  const next = ahead[0];
  if (!next || next.meters > EXPAND_WITHIN_M) {
    // The pill. A quiet route never reads as "all clear".
    const pillState =
      feedState === 'offline'
        ? 'offline, alerts may be out of date'
        : feedState === 'stale'
          ? 'alerts not updating'
          : ahead.length === 0
            ? 'nothing reported so far'
            : onRoute;
    return { ...base, title: `Riding shotgun · ${pillState}`, subtitle: '', compact: true };
  }

  const urgent = next.meters <= URGENT_WITHIN_M;
  return {
    title: `${LABEL[next.category]} · ${formatMeters(next.meters)}`,
    subtitle: `${next.street ?? 'On your route'}${feed}`,
    accentColor: COLOR[next.category],
    effect: EFFECT[next.category],
    compact: false,
    flashKey: `${next.id}:${urgent ? 'near' : 'ahead'}`,
    dotColor,
    actions: false,
  };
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
