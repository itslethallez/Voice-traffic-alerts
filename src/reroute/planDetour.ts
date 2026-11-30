import { fetchDirections } from '../api/mapbox/client';
import type { MapboxRoute } from '../api/mapbox/types';
import { distanceToPolyline } from '../geo/routePolyline';
import type { GeoPoint } from '../geo/types';

/**
 * Stage 5: a way around one thing on the route. Two Directions calls in
 * parallel from where the driver is now to the destination - the normal
 * route (for the time comparison) and one told to avoid the alert's spot
 * (Mapbox `exclude=point(lon lat)`, beta, best-effort) - then checks the
 * detour really does go around it before anything is offered.
 */

/** The detour must pass at least this far from the alert to count. */
export const AVOID_CLEARANCE_M = 200;
/** A via point must sit this far off the normal route, or the nav app
 * would happily snap back to the road with the crash on it. */
export const VIA_MIN_OFF_ROUTE_M = 150;
/** Longer than this and "go around it" stops being a sensible offer. */
export const MAX_EXTRA_SECONDS = 20 * 60;

export interface Detour {
  polyline: GeoPoint[];
  distanceMeters: number;
  durationSeconds: number;
  /** Detour minus normal route, seconds (negative = quicker). */
  extraSeconds: number;
  /** A point on the detour, well off the normal route, for nav apps that
   * take a stop (Google Maps). */
  via: GeoPoint;
}

export type DetourResult = { ok: true; detour: Detour } | { ok: false; reason: string };

/** Pure: judge a candidate detour against the normal route. */
export function evaluateDetour(input: {
  hazard: GeoPoint;
  normal: { polyline: readonly GeoPoint[]; durationSeconds: number };
  detour: { polyline: GeoPoint[]; distanceMeters: number; durationSeconds: number };
}): DetourResult {
  const { hazard, normal, detour } = input;
  if (detour.polyline.length < 2) return { ok: false, reason: 'no detour geometry' };
  const clearance = distanceToPolyline(hazard, detour.polyline);
  if (clearance < AVOID_CLEARANCE_M) {
    return { ok: false, reason: `detour still passes ${Math.round(clearance)}m from it` };
  }
  const extraSeconds = detour.durationSeconds - normal.durationSeconds;
  if (extraSeconds > MAX_EXTRA_SECONDS) {
    return { ok: false, reason: `detour adds ${Math.round(extraSeconds / 60)} min` };
  }
  const via = chooseViaPoint(detour.polyline, normal.polyline);
  if (!via) return { ok: false, reason: 'detour never leaves the normal route' };
  return {
    ok: true,
    detour: {
      polyline: detour.polyline,
      distanceMeters: detour.distanceMeters,
      durationSeconds: detour.durationSeconds,
      extraSeconds,
      via,
    },
  };
}

/** The detour point furthest from the normal route; null if it never gets
 * VIA_MIN_OFF_ROUTE_M away. Sampled (every few vertices) - a route can have
 * thousands of points and this runs on the phone. */
export function chooseViaPoint(detour: readonly GeoPoint[], normal: readonly GeoPoint[]): GeoPoint | null {
  const step = Math.max(1, Math.floor(detour.length / 200));
  let best: GeoPoint | null = null;
  let bestOff = VIA_MIN_OFF_ROUTE_M;
  for (let i = 0; i < detour.length; i += step) {
    const off = distanceToPolyline(detour[i], normal);
    if (off > bestOff) {
      bestOff = off;
      best = detour[i];
    }
  }
  return best;
}

function summary(route: MapboxRoute) {
  const polyline = route.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
  return { polyline, distanceMeters: route.distance, durationSeconds: route.duration };
}

export async function planDetour(origin: GeoPoint, destination: GeoPoint, hazard: GeoPoint): Promise<DetourResult> {
  const exclude = `point(${hazard.longitude.toFixed(6)} ${hazard.latitude.toFixed(6)})`;
  try {
    const [normalResponse, detourResponse] = await Promise.all([
      fetchDirections([origin, destination], { alternatives: false }),
      fetchDirections([origin, destination], { alternatives: false, exclude }),
    ]);
    const normal = normalResponse.routes[0];
    const detour = detourResponse.routes[0];
    if (!normal || !detour) return { ok: false, reason: 'no route' };
    return evaluateDetour({ hazard, normal: summary(normal), detour: summary(detour) });
  } catch (error) {
    return { ok: false, reason: `directions failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
