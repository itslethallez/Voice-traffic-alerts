import { fetchDirections } from '../api/mapbox/client';
import type { GeoPoint } from '../geo/types';
import { projectAlong } from '../overlay/rideOverlayContent';
import { useHandoffStore, type HandoffDestination } from '../store/useHandoffStore';

/**
 * Stage 5 (owner decision 6 Dec 2026): Shotgun tells the driver everything
 * ahead and never reroutes them - the driver decides, and their own nav app
 * reroutes them. Nav apps don't share their route, so Shotgun keeps its own
 * copy (planned at handoff). When the driver has been off it for a while,
 * this re-plans it from where they are to the destination, so the strip's
 * "on your route" and the sheet's tags follow where they really are.
 * Nothing is spoken and nothing is sent to the nav app. [handoff] log tag.
 */

/** Further than this from Shotgun's route... */
export const LEFT_ROUTE_M = 100;
/** ...for this long = the driver has left it. */
export const LEFT_ROUTE_MS = 20_000;
/** At most one re-plan this often (Mapbox Directions cost). */
export const REPLAN_MIN_GAP_MS = 60_000;

export interface ReplannedRoute {
  polyline: GeoPoint[];
  durationSeconds: number;
  distanceMeters: number;
}

type Planner = (from: GeoPoint, to: GeoPoint) => Promise<ReplannedRoute | null>;

async function mapboxPlanner(from: GeoPoint, to: GeoPoint): Promise<ReplannedRoute | null> {
  const response = await fetchDirections([from, to], { alternatives: false });
  const route = response.routes[0];
  if (!route) return null;
  return {
    // Same as routeSelection.toPolyline, inlined so this module doesn't pull
    // in the trip store (and its native device-id import).
    polyline: route.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })),
    durationSeconds: route.duration,
    distanceMeters: route.distance,
  };
}

let planner: Planner = mapboxPlanner;
let offSinceMs: number | null = null;
let lastReplanMs: number | null = null;
let inFlight = false;
let rideKey: HandoffDestination | null = null;

/** Tests only. */
export function setFollowRoutePlanner(next: Planner | null): void {
  planner = next ?? mapboxPlanner;
}

export function resetFollowRoute(): void {
  offSinceMs = null;
  lastReplanMs = null;
  inFlight = false;
  rideKey = null;
}

/** Called on every fix (tripRuntime.handleDriverUpdate), screen on or off. */
export function followRoute(position: GeoPoint, nowMs: number): void {
  const ride = useHandoffStore.getState();
  if (ride.status !== 'riding' || !ride.destination || !ride.route || ride.route.polyline.length < 2) {
    if (rideKey !== null) resetFollowRoute();
    return;
  }
  if (ride.destination !== rideKey) {
    resetFollowRoute();
    rideKey = ride.destination;
  }
  const off = projectAlong(position, ride.route.polyline).offRouteMeters;
  if (off <= LEFT_ROUTE_M) {
    offSinceMs = null;
    return;
  }
  offSinceMs ??= nowMs;
  if (nowMs - offSinceMs < LEFT_ROUTE_MS || inFlight) return;
  if (lastReplanMs !== null && nowMs - lastReplanMs < REPLAN_MIN_GAP_MS) return;

  inFlight = true;
  lastReplanMs = nowMs;
  const destination = ride.destination;
  console.log(`[handoff] left Shotgun's route (${Math.round(off)}m off for ${Math.round((nowMs - offSinceMs) / 1000)}s) - re-planning`);
  void planner(position, destination.point)
    .then((route) => {
      const now = useHandoffStore.getState();
      // The ride ended or changed while Directions was out.
      if (now.status !== 'riding' || now.destination !== destination) return;
      if (!route || route.polyline.length < 2) {
        console.warn('[handoff] re-plan found no route - keeping the old one');
        return;
      }
      now.setRoutePolyline(route.polyline, route.durationSeconds, route.distanceMeters);
      offSinceMs = null;
      console.log(`[handoff] replanned: ${(route.distanceMeters / 1000).toFixed(1)} km to ${destination.label}`);
    })
    .catch((error: unknown) => console.warn('[handoff] re-plan failed - keeping the old route', error))
    .finally(() => {
      inFlight = false;
    });
}
