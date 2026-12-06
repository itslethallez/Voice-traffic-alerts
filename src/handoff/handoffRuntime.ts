import { fetchDirections, MapboxApiError } from '../api/mapbox/client';
import type { GeoPoint } from '../geo/types';
import { getHazardsForRouteScoring, toPolyline } from '../navigation/routeSelection';
import { useHandoffStore, type HandoffDestination } from '../store/useHandoffStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useTripStore } from '../store/useTripStore';
import type { NavAppId } from './navApps';
import { openNavApp } from './openNavApp';
export { checkHandoffArrival, endHandoff } from './handoffArrival';
import { countOnRoute, mainRoad } from './onRouteCounts';
import { encodePolyline } from '../dev/rideSimulation';
import { LOG_ROUTES_FOR_SIM } from '../config/featureFlags';


/**
 * Stage 4: one Directions call (no alternatives - Shotgun offers no route
 * choice) for the summary line and the "on your route so far" counts.
 * A failure still leaves the destination set, so the driver can hand off
 * without the summary.
 */
export async function planHandoff(origin: GeoPoint, destination: HandoffDestination): Promise<void> {
  useHandoffStore.getState().startPlanning(destination);
  // A slow Directions reply must not land on a newer pick or a cancelled
  // one: the store's destination object identity is the guard.
  const isCurrent = () => useHandoffStore.getState().destination === destination;
  console.log(`[handoff] planning to "${destination.label}"`);
  try {
    const response = await fetchDirections([origin, destination.point], { alternatives: false });
    if (!isCurrent()) return;
    const route = response.routes[0];
    if (!route) throw new MapboxApiError('Mapbox Directions API returned no routes', null);
    const polyline = toPolyline(route);
    // Dev / drive-sim builds: the planned route, so scripts/dev/sim_drive.py can drive it.
    if (LOG_ROUTES_FOR_SIM) console.log(`[handoff] route polyline ${encodePolyline(polyline)}`);
    const trip = useTripStore.getState();
    const onRoute = countOnRoute(polyline, getHazardsForRouteScoring(origin, Date.now()), trip.fixedCameras);
    useHandoffStore.getState().setReady(
      {
        polyline,
        distanceMeters: route.distance,
        durationSeconds: route.duration,
        via: mainRoad(route),
      },
      onRoute
    );
    console.log(
      `[handoff] ready ${Math.round(route.distance)}m ${Math.round(route.duration)}s ` +
        `cameras=${onRoute.cameras} police=${onRoute.police} hazards=${onRoute.hazards}`
    );
  } catch (error) {
    if (!isCurrent()) return;
    console.warn('[handoff] route summary failed', error);
    useHandoffStore.getState().setError("Couldn't get the route summary - you can still drive there.");
  }
}

/** Opens the chosen app and switches Shotgun into riding mode. */
export async function driveWith(app: NavAppId): Promise<boolean> {
  const { destination } = useHandoffStore.getState();
  if (!destination) return false;
  const placeQuery = destination.address ? `${destination.label}, ${destination.address}` : destination.label;
  const opened = await openNavApp(app, destination.point, placeQuery);
  if (!opened) return false;
  useSettingsStore.getState().setPreferredNavApp(app);
  useHandoffStore.getState().startRiding(app);
  return true;
}
