import type { WazeAlert } from '../../api/waze/types';
import type { MapboxDirectionsResponse, MapboxRouteStep } from '../../api/mapbox/types';
import type { GeoPoint } from '../../geo/types';
import { navAppUrl, supportsVia, type NavAppId } from '../../handoff/navApps';
import { buildRideOverlay } from '../../overlay/rideOverlayContent';
import { useHandoffStore } from '../../store/useHandoffStore';
import { useRerouteStore } from '../../store/useRerouteStore';
import {
  DETOUR_CLEARANCE_M,
  detourClears,
  excludedPoints,
  excludeParam,
  pickViaPoint,
  planDetour,
  type DetourResult,
} from '../planDetour';
import { NEVER_OFFERED, rerouteReasonFor } from '../rerouteRules';
import { buildCoachPlan, pickRejoin } from '../detourCoach';
import {
  acceptReroute,
  declineReroute,
  manualReroute,
  stopCoaching,
  MISSING_FIXES_TO_WITHDRAW,
  OFF_DETOUR_FIXES,
  handleStripAction,
  rerouteStripState,
  resetReroute,
  setRerouteHost,
  setReroutePlanner,
  takeRerouteSpeech,
  updateReroute,
  type RerouteHost,
} from '../rerouteRuntime';
import { addedLabel, backOnRouteSpoken, noOtherWaySpoken, offerSpoken } from '../rerouteText';

/** Straight road north from (-35.0, 138.6), ~11 km. */
const LNG = 138.6;
const M_PER_DEG_LAT = 111_195;
const north = (meters: number, eastMeters = 0): GeoPoint => ({
  latitude: -35 + meters / M_PER_DEG_LAT,
  longitude: LNG + eastMeters / (M_PER_DEG_LAT * Math.cos((35 * Math.PI) / 180)),
});
const ROUTE: GeoPoint[] = Array.from({ length: 23 }, (_, i) => north(i * 500));
const DESTINATION = north(11_000);
/** Leaves the road at 1 km, runs 400 m east past the crash, rejoins at 3 km. */
const DETOUR: GeoPoint[] = [
  north(0),
  north(1000),
  north(1200, 400),
  north(2000, 400),
  north(2800, 400),
  north(3000),
  north(11_000),
];

function alert(overrides: Partial<WazeAlert> & { at: GeoPoint }): WazeAlert {
  const { at, ...rest } = overrides;
  return {
    alert_id: 'a1',
    type: 'ACCIDENT',
    subtype: null,
    reported_by: null,
    description: null,
    image: null,
    publish_datetime_utc: '2026-11-30T00:00:00.000Z',
    country: 'AU',
    city: 'Adelaide',
    street: 'Port Rd',
    latitude: at.latitude,
    longitude: at.longitude,
    ...rest,
  } as WazeAlert;
}

/** For the runtime tests (crash at 3 km): right onto Side Street at 1 km,
 * 400 m east, left onto Main North Road at 3.5 km, back on the route. */
const COACH_DETOUR: GeoPoint[] = [north(0), north(1000), north(1000, 400), north(3500, 400), north(3500), north(11_000)];
const line = (...points: GeoPoint[]) => ({ type: 'LineString' as const, coordinates: points.map((p) => [p.longitude, p.latitude] as [number, number]) });
const step = (instruction: string, type: string, at: GeoPoint, distance: number, ...path: GeoPoint[]): MapboxRouteStep => ({
  maneuver: { instruction, type, location: [at.longitude, at.latitude] },
  distance,
  duration: distance / 15,
  name: '',
  geometry: line(...path),
});
const COACH_STEPS: MapboxRouteStep[] = [
  step('Drive north', 'depart', north(0), 1000, north(0), north(1000)),
  step('Turn right onto Side Street', 'turn', north(1000), 2900, north(1000), north(1000, 400), north(3500, 400)),
  step('Turn left onto Main North Road', 'turn', north(3500, 400), 7900, north(3500, 400), north(3500), north(11_000)),
  step('You have arrived', 'arrive', north(11_000), 0, north(11_000), north(11_000)),
];
const COACH_REJOIN = pickRejoin(COACH_DETOUR, ROUTE, north(3000), 150);
if (!COACH_REJOIN) throw new Error('test fixture: the coach detour must rejoin');
const OK_DETOUR: DetourResult = {
  kind: 'ok',
  detour: {
    via: north(2000, 400),
    polyline: COACH_DETOUR,
    coach: buildCoachPlan(COACH_DETOUR, COACH_STEPS, COACH_REJOIN),
    durationSeconds: 900,
    distanceMeters: 11_800,
    addedSeconds: 180,
  },
};

function fakeHost() {
  const offers: string[] = [];
  const notices: string[] = [];
  let clears = 0;
  const host: RerouteHost = {
    showOffer: (n) => offers.push(n.title),
    showNotice: (n) => notices.push(n.title),
    clear: () => {
      clears += 1;
    },
    flush: () => undefined,
  };
  return { host, offers, notices, clears: () => clears };
}

function startRide(app: NavAppId) {
  useHandoffStore.getState().startPlanning({ label: 'Adelaide Oval', point: DESTINATION });
  useHandoffStore.getState().setReady(
    { polyline: ROUTE, distanceMeters: 11_000, durationSeconds: 720, via: null },
    { cameras: 0, police: 0, hazards: 0 }
  );
  useHandoffStore.getState().startRiding(app);
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('rerouteReasonFor', () => {
  it('never offers for police or cameras', () => {
    for (const type of ['POLICE', 'MOBILE_CAMERA', 'FIXED_CAMERA']) {
      expect(rerouteReasonFor({ type, subtype: null })).toBeNull();
      expect(rerouteReasonFor({ type, subtype: 'HAZARD_WEATHER_FLOOD' })).toBeNull();
    }
    expect([...NEVER_OFFERED].sort()).toEqual(['fixed_camera', 'mobile_camera', 'police']);
  });

  it('offers for crashes, closures, floods and fires - not jams or potholes', () => {
    expect(rerouteReasonFor({ type: 'ACCIDENT', subtype: null })).toBe('crash');
    expect(rerouteReasonFor({ type: 'ROAD_CLOSED', subtype: null })).toBe('closure');
    expect(rerouteReasonFor({ type: 'HAZARD', subtype: 'HAZARD_WEATHER_FLOOD' })).toBe('flood');
    expect(rerouteReasonFor({ type: 'HAZARD', subtype: 'HAZARD_WEATHER_FIRE' })).toBe('fire');
    expect(rerouteReasonFor({ type: 'HAZARD', subtype: 'HAZARD_ON_ROAD_POT_HOLE' })).toBeNull();
    expect(rerouteReasonFor({ type: 'JAM', subtype: null })).toBeNull();
  });
});

describe('planDetour', () => {
  const crash = north(2000);

  it('excludes the crash and the road either side of it, in Mapbox WKT', () => {
    const points = excludedPoints(crash, ROUTE);
    expect(points).toHaveLength(3);
    expect(Math.round((points[1].latitude - -35) * M_PER_DEG_LAT)).toBe(1850);
    expect(Math.round((points[2].latitude - -35) * M_PER_DEG_LAT)).toBe(2150);
    expect(excludeParam([north(0)])).toBe('point(138.600000 -35.000000)');
  });

  it('only trusts a detour that really stays clear of the alert', () => {
    expect(detourClears(DETOUR, crash)).toBe(true);
    expect(detourClears(ROUTE, crash)).toBe(false);
    expect(DETOUR_CLEARANCE_M).toBeGreaterThan(100);
  });

  it('picks a via point on the detour, level with the alert', () => {
    const via = pickViaPoint(DETOUR, ROUTE, crash);
    expect(via).toEqual(north(2000, 400));
    expect(pickViaPoint(ROUTE, ROUTE, crash)).toBeNull();
  });

  it('coaches only up to where the detour is back on the route, past the alert', () => {
    expect(pickRejoin(DETOUR, ROUTE, crash, 150)?.point).toEqual(north(3000));
    expect(pickRejoin(ROUTE, ROUTE, crash, 150)).toBeNull();
  });

  const response = (polyline: GeoPoint[], duration: number): MapboxDirectionsResponse =>
    ({
      code: 'Ok',
      waypoints: [],
      routes: [
        {
          geometry: { type: 'LineString', coordinates: polyline.map((p) => [p.longitude, p.latitude]) },
          legs: [],
          distance: 11_000,
          duration,
          weight: 0,
          weight_name: 'auto',
        },
      ],
    }) as unknown as MapboxDirectionsResponse;

  it('asks for the normal route and the excluded one, and reports the extra time', async () => {
    const calls: (string | undefined)[] = [];
    const result = await planDetour({ origin: north(0), destination: DESTINATION, alert: crash, route: ROUTE }, async (_w, options) => {
      calls.push(options.exclude);
      return options.exclude ? response(DETOUR, 900) : response(ROUTE, 720);
    });
    expect(calls).toHaveLength(2);
    expect(calls.filter(Boolean)[0]).toMatch(/^point\(.+\),point\(.+\),point\(.+\)$/);
    expect(result.kind).toBe('ok');
    if (result.kind === 'ok') expect(result.detour.addedSeconds).toBe(180);
  });

  it('gives up when Mapbox could not avoid it, or the detour is too long', async () => {
    const through = await planDetour({ origin: north(0), destination: DESTINATION, alert: crash, route: ROUTE }, async () => response(ROUTE, 720));
    expect(through).toEqual({ kind: 'none', reason: 'not-clear' });
    const long = await planDetour({ origin: north(0), destination: DESTINATION, alert: crash, route: ROUTE }, async (_w, o) =>
      o.exclude ? response(DETOUR, 720 + 25 * 60) : response(ROUTE, 720)
    );
    expect(long).toEqual({ kind: 'none', reason: 'too-long' });
  });
});

describe('reroute runtime', () => {
  let fake: ReturnType<typeof fakeHost>;
  const crash = alert({ at: north(3000) });

  beforeEach(() => {
    fake = fakeHost();
    setRerouteHost(fake.host);
    setReroutePlanner(async () => OK_DETOUR);
    resetReroute();
    useHandoffStore.getState().end();
  });
  afterAll(() => {
    setRerouteHost(null);
    setReroutePlanner(null);
  });

  it('offers once for a crash on the route, with a spoken line and a notification', async () => {
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    const { offer } = useRerouteStore.getState();
    expect(offer?.reason).toBe('crash');
    expect(fake.offers).toHaveLength(1);
    expect(takeRerouteSpeech(1_000)).toBe(offerSpoken('crash', 'Port Rd', 180));
    expect(takeRerouteSpeech(1_000)).toBeNull();

    declineReroute('card');
    updateReroute(north(100), 2_000, [crash]);
    await flush();
    expect(useRerouteStore.getState().offer).toBeNull();
    expect(fake.offers).toHaveLength(1);
  });

  it('never offers for police or cameras on the route', async () => {
    startRide('google');
    const planner = jest.fn(async () => OK_DETOUR);
    setReroutePlanner(planner);
    updateReroute(north(0), 1_000, [
      alert({ alert_id: 'p', type: 'POLICE', at: north(2000) }),
      alert({ alert_id: 'c', type: 'MOBILE_CAMERA', at: north(2500) }),
      alert({ alert_id: 'f', type: 'FIXED_CAMERA', at: north(2600) }),
    ]);
    await flush();
    expect(planner).not.toHaveBeenCalled();
    expect(useRerouteStore.getState().offer).toBeNull();
  });

  it('skips alerts too close to act on, too far, or off the route', async () => {
    startRide('google');
    const planner = jest.fn(async () => OK_DETOUR);
    setReroutePlanner(planner);
    updateReroute(north(0), 1_000, [
      alert({ alert_id: 'near', at: north(500) }),
      alert({ alert_id: 'far', at: north(8000) }),
      alert({ alert_id: 'side', at: north(2000, 300) }),
    ]);
    await flush();
    expect(planner).not.toHaveBeenCalled();
  });

  it('Reroute coaches the driver around it by voice, turn by turn, and hands back once on the route', async () => {
    startRide('google');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    takeRerouteSpeech(1_000);
    expect(acceptReroute('card')).toBe(true);
    expect(useHandoffStore.getState().route?.polyline).toBe(COACH_DETOUR);
    const start = takeRerouteSpeech(Date.now());
    expect(start).toMatch(/talk you around the crash/);
    expect(start).toMatch(/may say to turn around/);
    expect(start).toMatch(/In 1 kilometre, turn right onto Side Street\.$/);

    updateReroute(north(520), 2_000, [crash]);
    expect(takeRerouteSpeech(Date.now())).toBe('In 500 metres, turn right onto Side Street.');
    updateReroute(north(530), 2_100, [crash]);
    expect(takeRerouteSpeech(Date.now())).toBeNull();

    updateReroute(north(1000, 200), 3_000, [crash]);
    expect(rerouteStripState(north(1000, 200))?.title).toMatch(/^Turn left onto Main North Road · /);
    expect(rerouteStripState(north(1000, 200))?.subtitle).toBe('Going around the crash · Follow me, not your nav app');

    updateReroute(north(3400, 400), 4_000, [crash]);
    expect(takeRerouteSpeech(Date.now())).toMatch(/turn left onto Main North Road/);

    updateReroute(north(3500, 20), 5_000, [crash]);
    expect(useRerouteStore.getState().leg).toBeNull();
    expect(takeRerouteSpeech(Date.now())).toBe(backOnRouteSpoken('crash'));
    expect(rerouteStripState(north(3500))?.title).toBe("You're back on your route");
  });

  it('says so when the driver leaves the detour - never silent', async () => {
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    acceptReroute('card');
    takeRerouteSpeech(Date.now());
    for (let i = 0; i < OFF_DETOUR_FIXES; i++) updateReroute(north(1500, -800), 2_000 + i, [crash]);
    expect(useRerouteStore.getState().leg).toBeNull();
    expect(fake.notices).toHaveLength(1);
    expect(takeRerouteSpeech(Date.now())).toMatch(/left the detour/);
    // The strip says it too - the banner is skipped while the strip shows.
    expect(rerouteStripState(north(1500, -800))).toMatchObject({
      title: 'Left the detour',
      subtitle: 'The crash may still be on your route',
      primaryLabel: '',
    });
  });

  it('Stop ends the coaching', async () => {
    startRide('google');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    acceptReroute('notification');
    stopCoaching('card');
    expect(useRerouteStore.getState().leg).toBeNull();
  });

  it('withdraws an offer once the alert is gone from the feed', async () => {
    startRide('google');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    expect(rerouteStripState(north(0))).toMatchObject({
      title: 'Crash · 3.0 km',
      subtitle: 'Go around it? Adds about 3 min',
      primaryLabel: 'Reroute',
      secondaryLabel: 'Keep going',
    });
    // One poll without it (ids shift between polls) is not enough...
    updateReroute(north(100), 2_000, []);
    expect(useRerouteStore.getState().offer).not.toBeNull();
    // ...nor is the same crash under a new id...
    for (let i = 0; i < MISSING_FIXES_TO_WITHDRAW; i++) updateReroute(north(110 + i), 3_000 + i, [{ ...crash, alert_id: 'a1-new' }]);
    expect(useRerouteStore.getState().offer).not.toBeNull();
    // ...but gone for several fixes in a row, it is withdrawn.
    for (let i = 0; i < MISSING_FIXES_TO_WITHDRAW; i++) updateReroute(north(120 + i), 4_000 + i, []);
    expect(useRerouteStore.getState().offer).toBeNull();
  });

  it('makes no new offer while the feed is stale or offline', async () => {
    startRide('google');
    const planner = jest.fn(async () => OK_DETOUR);
    setReroutePlanner(planner);
    updateReroute(north(0), 1_000, [crash], false);
    await flush();
    expect(planner).not.toHaveBeenCalled();
    updateReroute(north(10), 2_000, [crash], true);
    await flush();
    expect(planner).toHaveBeenCalledTimes(1);
  });

  it('strip buttons: Reroute starts coaching, Keep going declines', async () => {
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    handleStripAction('primary');
    expect(useRerouteStore.getState().leg?.reason).toBe('crash');
    resetReroute();
    useHandoffStore.getState().end();
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    handleStripAction('secondary');
    expect(useRerouteStore.getState().offer).toBeNull();
    expect(useRerouteStore.getState().leg).toBeNull();
  });

  it("the driver's own Reroute coaches a different way past the road ahead, whatever is there", async () => {
    startRide('apple');
    const planner = jest.fn(async () => OK_DETOUR);
    setReroutePlanner(planner);
    updateReroute(north(0), 1_000, [alert({ alert_id: 'p', type: 'POLICE', at: north(2000) })]);
    await flush();
    expect(planner).not.toHaveBeenCalled();
    expect(await manualReroute()).toBe(true);
    const avoided = (planner.mock.calls[0] as unknown as [{ alert: GeoPoint }])[0].alert;
    expect(Math.round((avoided.latitude - -35) * M_PER_DEG_LAT)).toBe(1000);
    expect(useRerouteStore.getState().leg?.reason).toBeNull();
    expect(takeRerouteSpeech(Date.now())).toMatch(/talk you a different way/);
  });

  it("the driver's own Reroute always answers: no location yet, already coaching", async () => {
    startRide('google');
    expect(await manualReroute()).toBe(false);
    expect(takeRerouteSpeech(Date.now())).toMatch(/don't have your location yet/);
    updateReroute(north(0), 1_000, []);
    expect(await manualReroute()).toBe(true);
    takeRerouteSpeech(Date.now());
    expect(await manualReroute()).toBe(false);
    expect(takeRerouteSpeech(Date.now())).toMatch(/already talking you around/);
  });

  it("the driver's own Reroute says so when there is no other way", async () => {
    startRide('google');
    setReroutePlanner(async () => ({ kind: 'none', reason: 'not-clear' }));
    updateReroute(north(0), 1_000, []);
    expect(await manualReroute()).toBe(false);
    expect(takeRerouteSpeech(Date.now())).toBe(noOtherWaySpoken());
    expect(rerouteStripState(north(0))?.title).toBe('No other way from here');
  });

  it('a ride ending clears everything', async () => {
    startRide('google');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    useHandoffStore.getState().end();
    updateReroute(north(100), 2_000, [crash]);
    expect(useRerouteStore.getState().offer).toBeNull();
  });
});

describe('reroute links, wording and strip', () => {
  it('only Google Maps links carry a via point', () => {
    const via = { latitude: -34.9, longitude: 138.55 };
    expect(supportsVia('google')).toBe(true);
    expect(supportsVia('waze')).toBe(false);
    expect(supportsVia('apple')).toBe(false);
    expect(navAppUrl('google', DESTINATION, null, via)).toContain('&waypoints=-34.900000%2C138.550000&travelmode=driving');
  });

  it('says "tap", never "say", and how long it adds', () => {
    expect(offerSpoken('crash', 'Port Rd', 170)).toBe(
      "There's a crash on your route, on Port Rd. Tap reroute and I'll talk you around it. Adds about 3 minutes."
    );
    expect(offerSpoken('flood', null, 60)).toBe("There's flooding on your route. Tap reroute and I'll talk you around it. Adds about a minute.");
    expect(addedLabel(10)).toBe('About the same time');
  });

  it('never puts a reroute under a police or camera headline', () => {
    // Emulator 30 Nov: an early version showed "Police · 600 m" with
    // "Reroute?" beneath it - reads as a reroute for police. The offer
    // must replace the whole strip, title included.
    const state = buildRideOverlay({
      ride: { status: 'riding', destination: { label: 'Adelaide Oval' }, route: { polyline: ROUTE } },
      driver: north(0),
      alerts: [alert({ alert_id: 'p', type: 'POLICE', at: north(600) })],
      fixedCameras: [],
      journeyStartedAtMs: 0,
      nowMs: 60_000,
      feedState: 'live',
      reroute: {
        title: 'Crash · 2.4 km',
        subtitle: 'Go around it? Adds about 1 min',
        accentColor: '#FF5A5F',
        effect: 'hazard',
        flashKey: 'c:offer',
        primaryLabel: 'Reroute',
        secondaryLabel: 'Keep going',
      },
    });
    expect(state?.title).toBe('Crash · 2.4 km');
    expect(state?.effect).toBe('hazard');
    expect(`${state?.title} ${state?.subtitle}`).not.toMatch(/police|camera/i);
  });

  it("keeps the driver's own Reroute under the bubble, the same whatever is ahead", () => {
    const strip = (alerts: WazeAlert[]) =>
      buildRideOverlay({
        ride: { status: 'riding', destination: { label: 'Adelaide Oval' }, route: { polyline: ROUTE } },
        driver: north(0),
        alerts,
        fixedCameras: [],
        journeyStartedAtMs: 0,
        nowMs: 60_000,
        feedState: 'live',
      });
    const quiet = strip([]);
    const police = strip([alert({ alert_id: 'p', type: 'POLICE', at: north(600) })]);
    const camera = strip([alert({ alert_id: 'c', type: 'MOBILE_CAMERA', at: north(600) })]);
    for (const state of [quiet, police, camera]) {
      expect(state?.manualLabel).toBe('Reroute');
      // A control, never a prompt: no offer buttons, no question.
      expect(state?.primaryLabel).toBe('');
      expect(`${state?.title} ${state?.subtitle}`).not.toMatch(/reroute|go around/i);
    }
  });

  it('a strip "manual" tap starts coaching a different way', async () => {
    const fake = fakeHost();
    setRerouteHost(fake.host);
    setReroutePlanner(async () => OK_DETOUR);
    resetReroute();
    useHandoffStore.getState().end();
    startRide('google');
    updateReroute(north(0), 1_000, []);
    handleStripAction('manual');
    await flush();
    expect(useRerouteStore.getState().leg?.reason).toBeNull();
    setRerouteHost(null);
    setReroutePlanner(null);
  });

  it('lets an offer take the strip, with its buttons', () => {
    const state = buildRideOverlay({
      ride: { status: 'riding', destination: { label: 'Adelaide Oval' }, route: { polyline: ROUTE } },
      driver: north(0),
      alerts: [],
      fixedCameras: [],
      journeyStartedAtMs: 0,
      nowMs: 60_000,
      feedState: 'stale',
      reroute: {
        title: 'Crash · 2.1 km',
        subtitle: 'Go around it? Adds about 3 min',
        accentColor: '#FF5A5F',
        effect: 'hazard',
        flashKey: 'a1:offer',
        primaryLabel: 'Reroute',
        secondaryLabel: 'Keep going',
      },
    });
    expect(state).toMatchObject({ title: 'Crash · 2.1 km', compact: false, primaryLabel: 'Reroute', secondaryLabel: 'Keep going', manualLabel: '' });
    // A stale feed is still disclosed under the offer.
    expect(state?.subtitle).toBe('Go around it? Adds about 3 min · Alerts not updating');
  });
});
