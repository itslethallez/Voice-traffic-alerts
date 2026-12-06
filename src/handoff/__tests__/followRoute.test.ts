import type { GeoPoint } from '../../geo/types';
import { useHandoffStore } from '../../store/useHandoffStore';
import {
  LEFT_ROUTE_MS,
  REPLAN_MIN_GAP_MS,
  followRoute,
  resetFollowRoute,
  setFollowRoutePlanner,
  type ReplannedRoute,
} from '../followRoute';

const M_PER_DEG_LAT = 111_195;
const north = (meters: number, eastMeters = 0): GeoPoint => ({
  latitude: -35 + meters / M_PER_DEG_LAT,
  longitude: 138.6 + eastMeters / (M_PER_DEG_LAT * Math.cos((35 * Math.PI) / 180)),
});
const ROUTE: GeoPoint[] = Array.from({ length: 21 }, (_, i) => north(i * 500));
const DESTINATION = north(10_000);
const NEW_ROUTE: ReplannedRoute = { polyline: [north(2000, 600), north(10_000)], durationSeconds: 600, distanceMeters: 8_100 };

const flush = () => new Promise((resolve) => setImmediate(resolve));

function startRide() {
  useHandoffStore.getState().startPlanning({ label: 'Adelaide Oval', point: DESTINATION });
  useHandoffStore.getState().setReady({ polyline: ROUTE, distanceMeters: 10_000, durationSeconds: 720, via: null }, { cameras: 0, police: 0, hazards: 0 });
  useHandoffStore.getState().startRiding('google');
}

describe('followRoute', () => {
  let planner: jest.Mock<Promise<ReplannedRoute | null>, [GeoPoint, GeoPoint]>;

  beforeEach(() => {
    planner = jest.fn(async (_from: GeoPoint, _to: GeoPoint): Promise<ReplannedRoute | null> => NEW_ROUTE);
    setFollowRoutePlanner(planner);
    resetFollowRoute();
    useHandoffStore.getState().end();
    startRide();
  });
  afterAll(() => setFollowRoutePlanner(null));

  it('does nothing while the driver is on the route', async () => {
    for (let t = 0; t <= 60_000; t += 5_000) followRoute(north(t / 10), t);
    await flush();
    expect(planner).not.toHaveBeenCalled();
  });

  it('re-plans from where the driver is once they have been off it for 20 s, and uses the new route', async () => {
    followRoute(north(2000, 300), 0);
    followRoute(north(2000, 400), LEFT_ROUTE_MS - 1);
    expect(planner).not.toHaveBeenCalled();
    followRoute(north(2000, 500), LEFT_ROUTE_MS);
    await flush();
    expect(planner).toHaveBeenCalledWith(north(2000, 500), DESTINATION);
    expect(useHandoffStore.getState().route?.polyline).toBe(NEW_ROUTE.polyline);
    expect(useHandoffStore.getState().route?.distanceMeters).toBe(8_100);
  });

  it('a brief wobble off the route does not count', async () => {
    followRoute(north(2000, 300), 0);
    followRoute(north(2050), 10_000);
    followRoute(north(2100, 300), 15_000);
    followRoute(north(2150, 300), 15_000 + LEFT_ROUTE_MS - 1);
    await flush();
    expect(planner).not.toHaveBeenCalled();
  });

  it('re-plans at most once a minute, and keeps the old route if Directions fails', async () => {
    planner.mockResolvedValueOnce(null);
    followRoute(north(2000, 300), 0);
    followRoute(north(2000, 300), LEFT_ROUTE_MS);
    await flush();
    expect(planner).toHaveBeenCalledTimes(1);
    expect(useHandoffStore.getState().route?.polyline).toBe(ROUTE);
    followRoute(north(2000, 300), LEFT_ROUTE_MS + 30_000);
    await flush();
    expect(planner).toHaveBeenCalledTimes(1);
    followRoute(north(2000, 300), LEFT_ROUTE_MS + REPLAN_MIN_GAP_MS);
    await flush();
    expect(planner).toHaveBeenCalledTimes(2);
  });

  it('ignores a re-plan that comes back after the ride ended', async () => {
    followRoute(north(2000, 300), 0);
    followRoute(north(2000, 300), LEFT_ROUTE_MS);
    useHandoffStore.getState().end();
    await flush();
    expect(useHandoffStore.getState().route).toBeNull();
  });
});
