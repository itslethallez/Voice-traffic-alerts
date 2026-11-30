import type { WazeAlert } from '../api/waze/types';
import type { FixedSpeedCamera } from '../data/fixedSpeedCameras';
import type { GeoPoint } from '../geo/types';
import { FIXED_CAMERA_CORRIDOR_M, ON_ROUTE_CORRIDOR_M } from '../handoff/onRouteCounts';
import type { FeedState } from '../screens/cruise/feedState';
import { wazeTypeToAlertFilter, type AlertFilterCategory } from '../store/settingsDefaults';
import { colors } from '../theme/tokens';
import { ROADKILL_ALERTS_ENABLED } from '../config/featureFlags';
import { projectAlong } from '../geo/alongRoute';

export { projectAlong };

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
  /** Stage 5 strip buttons (native, Android); both '' = none. */
  primaryLabel: string;
  secondaryLabel: string;
  /** The driver's own Reroute under the bubble ('' = hidden). Always the
   * same label and look, whatever is ahead - a control, never a prompt
   * (CLAUDE.md: never suggest a reroute for police or cameras). */
  manualLabel: string;
}

export const MANUAL_REROUTE_LABEL = 'Reroute';

/** Stage 5: a reroute offer or "carry on" takes the strip until it's
 * answered - the buttons are the point. Built by rerouteRuntime. */
export interface RideOverlayReroute {
  title: string;
  subtitle: string;
  accentColor: string;
  effect: OverlayEffect;
  flashKey: string | null;
  primaryLabel: string;
  secondaryLabel: string;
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
  nowMs: number;
  /** Stage 5: reroute offer / carry-on in play, or null. */
  reroute?: RideOverlayReroute | null;
}

/** How long the strip greets the driver before switching to alerts. */
export const GREETING_MS = 15_000;
export const GREETING = "Shotgun's riding with you";

export function buildRideOverlay(input: RideOverlayInput): RideOverlayState | null {
  const base = buildRideOverlayBase(input);
  if (!base) return null;
  const state = { ...base, manualLabel: MANUAL_REROUTE_LABEL };
  const reroute = input.reroute;
  if (!reroute) return state;
  // Degraded confidence is still said under the offer.
  const feed =
    input.feedState === 'offline' ? ' · Offline, alerts may be out of date' : input.feedState === 'stale' ? ' · Alerts not updating' : '';
  return {
    ...state,
    ...reroute,
    subtitle: `${reroute.subtitle}${feed}`,
    compact: false,
    // An offer's own Reroute / Keep going replace the plain button.
    manualLabel: reroute.primaryLabel ? '' : MANUAL_REROUTE_LABEL,
  };
}

function buildRideOverlayBase(input: RideOverlayInput): RideOverlayState | null {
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
  const base = { accentColor: colors.accent, effect: 'none' as const, flashKey: null, dotColor, primaryLabel: '', secondaryLabel: '', manualLabel: '' };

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
    primaryLabel: '',
    secondaryLabel: '',
    manualLabel: '',
  };
}

export function formatMeters(meters: number): string {
  if (meters < 1000) return `${Math.max(50, Math.round(meters / 50) * 50)} m`;
  return meters < 10_000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters / 1000)} km`;
}
