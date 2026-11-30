import type { WazeAlert } from '../api/waze/types';
import { ROADKILL_ALERTS_ENABLED } from '../config/featureFlags';
import type { GeoPoint } from '../geo/types';
import { ON_ROUTE_CORRIDOR_M } from '../handoff/onRouteCounts';
import { projectAlong } from '../overlay/rideOverlayContent';

/**
 * Stage 5: which alerts may come with a reroute offer, and when.
 *
 * Road awareness, not evasion (CLAUDE.md, BUILD-PLAN.md): a reroute is
 * offered for things that block or endanger the road - crashes, closures,
 * floods, fires and (when enabled) animals - and NEVER for police or
 * cameras. That rule is enforced here, by type, before anything else runs.
 */
const NEVER_REROUTE: ReadonlySet<string> = new Set(['POLICE', 'MOBILE_CAMERA', 'FIXED_CAMERA']);

/** Hazards worth driving around are floods and fires (Waze HAZARD_*
 * subtypes and the official feeds' wording). Potholes, objects on the
 * road, broken-down cars: called out, but not worth a detour. */
const ANIMAL_HAZARD = /ANIMAL|ROAD_KILL|ROADKILL/i;

export type RerouteKind = 'crash' | 'closure' | 'flood' | 'fire' | 'animal';

export function rerouteKind(alert: Pick<WazeAlert, 'type' | 'subtype'>): RerouteKind | null {
  if (NEVER_REROUTE.has(alert.type)) return null;
  const subtype = alert.subtype ?? '';
  switch (alert.type) {
    case 'ACCIDENT':
      return 'crash';
    case 'ROAD_CLOSED':
      return 'closure';
    case 'ROADKILL':
      return ROADKILL_ALERTS_ENABLED ? 'animal' : null;
    case 'HAZARD':
      if (/FLOOD/i.test(subtype)) return 'flood';
      if (/FIRE/i.test(subtype)) return 'fire';
      if (ANIMAL_HAZARD.test(subtype)) return ROADKILL_ALERTS_ENABLED ? 'animal' : null;
      return null;
    default:
      return null;
  }
}

/** Hard guard, used again at the moment an offer is made. */
export function rerouteAllowedFor(alert: Pick<WazeAlert, 'type' | 'subtype'>): boolean {
  return !NEVER_REROUTE.has(alert.type) && rerouteKind(alert) !== null;
}

export const KIND_LABEL: Record<RerouteKind, string> = {
  crash: 'Crash',
  closure: 'Road closed',
  flood: 'Flooding',
  fire: 'Fire',
  animal: 'Animal on road',
};

/** Too close to turn off sensibly: let the nav app and the driver handle it. */
export const MIN_OFFER_AHEAD_M = 800;
/** Further than this, it may well be cleared before the driver gets there. */
export const MAX_OFFER_AHEAD_M = 6_000;

export interface RerouteCandidate {
  alert: WazeAlert;
  kind: RerouteKind;
  /** Along the ridden route from the driver. */
  aheadMeters: number;
}

/**
 * The nearest alert on the ridden route that deserves a reroute offer and
 * hasn't had one this ride. Pure: the runtime passes in everything.
 */
export function findRerouteCandidate(input: {
  driver: GeoPoint;
  polyline: readonly GeoPoint[];
  alerts: readonly WazeAlert[];
  alreadyOffered: ReadonlySet<string>;
}): RerouteCandidate | null {
  const { driver, polyline, alerts, alreadyOffered } = input;
  if (polyline.length < 2) return null;
  const driverAlong = projectAlong(driver, polyline);
  let best: RerouteCandidate | null = null;
  for (const alert of alerts) {
    if (alreadyOffered.has(alert.alert_id)) continue;
    const kind = rerouteKind(alert);
    if (!kind) continue;
    const p = projectAlong({ latitude: alert.latitude, longitude: alert.longitude }, polyline);
    if (p.offRouteMeters > ON_ROUTE_CORRIDOR_M) continue;
    const ahead = p.alongMeters - driverAlong.alongMeters;
    if (ahead < MIN_OFFER_AHEAD_M || ahead > MAX_OFFER_AHEAD_M) continue;
    if (!best || ahead < best.aheadMeters) best = { alert, kind, aheadMeters: ahead };
  }
  return best;
}
