import { fetchDirections } from '../api/mapbox/client';
import type { MapboxDirectionsResponse, MapboxRoute } from '../api/mapbox/types';
import { pointAlong, projectAlong } from '../geo/alongRoute';
import type { GeoPoint } from '../geo/types';
import { MAX_ADDED_SECONDS } from './rerouteRules';
import { buildCoachPlan, pickRejoin, type CoachPlan } from './detourCoach';

/**
 * Stage 5: works out a way around one alert on the handed-off route.
 *
 * Two Mapbox Directions calls in parallel, driver -> destination: the
 * normal route (for "adds about X min") and one with the alert's stretch
 * of road excluded (`exclude=point(lon lat)`, Mapbox's best-effort point
 * exclusion - checked live 30 Nov 2026: the normal route passed 0 m from
 * the point, the excluded one 109 m). Because exclusion is best-effort, the
 * detour is only used if its geometry really stays clear of the alert.
 *
 * The result carries the coaching plan (detourCoach.ts): the detour's turns
 * up to where it meets the original route again past the alert. Nothing is
 * sent to the driver's nav app (owner decision 6 Dec 2026).
 */
export interface Detour {
  /** A detour point well off the original route, level with the alert -
   * proof the detour really leaves the road. */
  via: GeoPoint;
  polyline: GeoPoint[];
  /** Turn-by-turn coaching up to the rejoin point. */
  coach: CoachPlan;
  durationSeconds: number;
  distanceMeters: number;
  /** Extra time over the normal route right now; never negative. */
  addedSeconds: number;
}

export type DetourResult =
  | { kind: 'ok'; detour: Detour }
  | { kind: 'none'; reason: 'no-route' | 'not-clear' | 'too-long' | 'no-via' | 'no-rejoin' | 'failed' };

/** Excluded points either side of the alert along the route: a crash
 * blocks a stretch, not a single node - one point only gets a sidestep
 * around the block back onto the same road. */
export const EXCLUDE_SPREAD_M = 150;
/** The detour must stay at least this far from the alert. */
export const DETOUR_CLEARANCE_M = 120;
/** The via point must be at least this far off the original route, or the
 * nav app could treat it as "on the way" and drive through the alert. */
export const VIA_MIN_OFF_ROUTE_M = 150;

export interface PlanDetourInput {
  origin: GeoPoint;
  destination: GeoPoint;
  alert: GeoPoint;
  /** The route the driver is on now (the handed-off route). */
  route: readonly GeoPoint[];
}

type DirectionsFetcher = (
  waypoints: readonly GeoPoint[],
  options: { alternatives: boolean; exclude?: string }
) => Promise<MapboxDirectionsResponse>;

export async function planDetour(input: PlanDetourInput, fetcher: DirectionsFetcher = fetchDirections): Promise<DetourResult> {
  const exclude = excludeParam(excludedPoints(input.alert, input.route));
  let normal: MapboxRoute | undefined;
  let around: MapboxRoute | undefined;
  try {
    const [a, b] = await Promise.all([
      fetcher([input.origin, input.destination], { alternatives: false }),
      fetcher([input.origin, input.destination], { alternatives: false, exclude }),
    ]);
    normal = a.routes[0];
    around = b.routes[0];
  } catch (error) {
    console.warn('[reroute] directions failed', error);
    return { kind: 'none', reason: 'failed' };
  }
  if (!normal || !around) return { kind: 'none', reason: 'no-route' };

  const polyline = around.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
  if (!detourClears(polyline, input.alert)) return { kind: 'none', reason: 'not-clear' };

  const addedSeconds = Math.max(0, around.duration - normal.duration);
  if (addedSeconds > MAX_ADDED_SECONDS) return { kind: 'none', reason: 'too-long' };

  const normalPolyline = normal.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
  const via = pickViaPoint(polyline, normalPolyline, input.alert);
  if (!via) return { kind: 'none', reason: 'no-via' };
  const rejoin = pickRejoin(polyline, normalPolyline, input.alert, EXCLUDE_SPREAD_M);
  if (!rejoin) return { kind: 'none', reason: 'no-rejoin' };
  const coach = buildCoachPlan(polyline, around.legs.flatMap((leg) => leg.steps), rejoin);

  return {
    kind: 'ok',
    detour: { via, polyline, coach, durationSeconds: around.duration, distanceMeters: around.distance, addedSeconds },
  };
}

/** The alert itself plus the route either side of it. */
export function excludedPoints(alert: GeoPoint, route: readonly GeoPoint[]): GeoPoint[] {
  if (route.length < 2) return [alert];
  const along = projectAlong(alert, route).alongMeters;
  return [alert, pointAlong(route, along - EXCLUDE_SPREAD_M), pointAlong(route, along + EXCLUDE_SPREAD_M)];
}

/** Mapbox WKT: `point(lon lat),point(lon lat)` (max 50). */
export function excludeParam(points: readonly GeoPoint[]): string {
  return points
    .slice(0, 50)
    .map((p) => `point(${p.longitude.toFixed(6)} ${p.latitude.toFixed(6)})`)
    .join(',');
}

export function detourClears(detour: readonly GeoPoint[], alert: GeoPoint): boolean {
  if (detour.length < 2) return false;
  return projectAlong(alert, detour).offRouteMeters >= DETOUR_CLEARANCE_M;
}

/**
 * A detour point well off the normal route and as level with the alert as
 * possible - from there the quickest way on is forwards, not back through
 * the alert. null when the detour never leaves the normal route far enough.
 */
export function pickViaPoint(detour: readonly GeoPoint[], normal: readonly GeoPoint[], alert: GeoPoint): GeoPoint | null {
  if (normal.length < 2) return null;
  const alertAlong = projectAlong(alert, normal).alongMeters;
  let best: { point: GeoPoint; gap: number } | null = null;
  for (const point of detour) {
    const p = projectAlong(point, normal);
    if (p.offRouteMeters < VIA_MIN_OFF_ROUTE_M) continue;
    const gap = Math.abs(p.alongMeters - alertAlong);
    if (!best || gap < best.gap) best = { point, gap };
  }
  return best?.point ?? null;
}
