import type { RouteHazard } from '../engine/routeHazardScore';
import type { FixedSpeedCamera } from '../data/fixedSpeedCameras';
import { distanceToPolyline } from '../geo/routePolyline';
import type { GeoPoint } from '../geo/types';
import type { MapboxRoute } from '../api/mapbox/types';
import { wazeTypeToAlertFilter } from '../store/settingsDefaults';
import type { OnRouteCounts } from '../store/useHandoffStore';

/** Reports this close to the route line count as "on your route" - the
 * same 300 m corridor Navigate's hazard scoring uses. */
export const ON_ROUTE_CORRIDOR_M = 300;
/** Fixed camera sites sit on the carriageway; a tight match keeps a camera
 * on a parallel street from counting. */
export const FIXED_CAMERA_CORRIDOR_M = 60;

/**
 * Counts what Shotgun already knows about along the route. Only covers
 * what's been fetched so far (the area around the driver plus the fixed
 * camera list), so the sheet labels it "so far" - degraded coverage is
 * disclosed, never implied complete.
 */
export function countOnRoute(
  polyline: readonly GeoPoint[],
  alerts: readonly RouteHazard[],
  fixedCameras: readonly FixedSpeedCamera[]
): OnRouteCounts {
  const counts: OnRouteCounts = { cameras: 0, police: 0, hazards: 0 };
  if (polyline.length < 2) return counts;
  for (const alert of alerts) {
    const category = wazeTypeToAlertFilter(alert.type);
    if (!category) continue;
    if (distanceToPolyline({ latitude: alert.latitude, longitude: alert.longitude }, polyline) > ON_ROUTE_CORRIDOR_M) {
      continue;
    }
    if (category === 'mobile_camera' || category === 'fixed_camera') counts.cameras += 1;
    else if (category === 'police') counts.police += 1;
    else counts.hazards += 1;
  }
  for (const camera of fixedCameras) {
    if (distanceToPolyline(camera.position, polyline) <= FIXED_CAMERA_CORRIDOR_M) counts.cameras += 1;
  }
  return counts;
}

/** The named road the route covers the most distance on ("Main North Rd"). */
export function mainRoad(route: MapboxRoute): string | null {
  const byName = new Map<string, number>();
  for (const step of route.legs.flatMap((leg) => leg.steps)) {
    const name = step.name.trim();
    if (!name) continue;
    byName.set(name, (byName.get(name) ?? 0) + step.distance);
  }
  let best: string | null = null;
  let bestDistance = 0;
  for (const [name, distance] of byName) {
    if (distance > bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

/** True when the point is on the route the driver handed off to their nav
 * app (same corridor the handoff sheet counts with). False when not riding. */
export function isOnRiddenRoute(
  point: GeoPoint,
  ride: { status: string; route: { polyline: GeoPoint[] } | null }
): boolean {
  return (
    ride.status === 'riding' &&
    ride.route !== null &&
    distanceToPolyline(point, ride.route.polyline) <= ON_ROUTE_CORRIDOR_M
  );
}
