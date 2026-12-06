import type { WazeAlert } from '../../api/waze/types';
import type { MapboxDirectionsResponse } from '../../api/mapbox/types';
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
import {
  acceptReroute,
  carryOn,
  declineReroute,
  manualReroute,
  GOOGLE_CONFIRM_SPOKEN,
  stripActionOpensGoogle,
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
import { addedLabel, offerSpoken } from '../rerouteText';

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

const OK_DETOUR: DetourResult = {
  kind: 'ok',
  detour: { via: north(2000, 400), polyline: DETOUR, durationSeconds: 900, distanceMeters: 11_800, addedSeconds: 180 },
};

function fakeHost() {
  const opened: { app: NavAppId; destination: GeoPoint; via: GeoPoint | null }[] = [];
  const offers: string[] = [];
  const carryOns: string[] = [];
  const notices: string[] = [];
  let clears = 0;
  const host: RerouteHost = {
    openNavApp: async (app, destination, _query, via) => {
      opened.push({ app, destination, via });
      return true;
    },
    showOffer: (n) => offers.push(n.title),
    showCarryOn: (n) => carryOns.push(n.title),
    showNotice: (n) => notices.push(n.title),
    clear: () => {
      clears += 1;
    },
  };
  return { host, opened, offers, carryOns, notices, clears: () => clears };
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

  it('Google Maps: Reroute opens it with the via point and follows the detour', async () => {
    startRide('google');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    expect(await acceptReroute('card')).toBe(true);
    expect(fake.opened).toEqual([{ app: 'google', destination: DESTINATION, via: north(2000, 400) }]);
    expect(useHandoffStore.getState().route?.polyline).toBe(DETOUR);
    expect(useRerouteStore.getState().leg?.phase).toBe('to-via');
    updateReroute(north(2000, 400), 2_000, [crash]);
    expect(useRerouteStore.getState().leg).toBeNull();
  });

  it('Google Maps: after Reroute, the strip and voice say to tap Yes on its "Exit navigation?"', async () => {
    startRide('google');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    takeRerouteSpeech(1_000);
    expect(await acceptReroute('strip')).toBe(true);
    expect(takeRerouteSpeech(Date.now())).toBe(GOOGLE_CONFIRM_SPOKEN);
    expect(rerouteStripState(north(0))).toMatchObject({ title: 'If Google Maps asks, tap Yes', primaryLabel: '', secondaryLabel: '' });
  });

  it('Waze: sent to the via point first, then Carry on sends it to the destination', async () => {
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    takeRerouteSpeech(1_000);
    await acceptReroute('notification');
    expect(fake.opened[0]).toEqual({ app: 'waze', destination: north(2000, 400), via: null });
    updateReroute(north(1900, 400), 2_000, [crash]);
    expect(useRerouteStore.getState().leg?.phase).toBe('past-via');
    expect(fake.carryOns).toEqual(['Carry on to Adelaide Oval']);
    expect(takeRerouteSpeech(Date.now())).toMatch(/Tap carry on and I'll set Waze back to Adelaide Oval/);
    expect(rerouteStripState(north(1900, 400))).toMatchObject({ title: 'Carry on to Adelaide Oval', primaryLabel: 'Carry on', secondaryLabel: 'Done' });
    expect(await carryOn('card')).toBe(true);
    expect(fake.opened[1]).toEqual({ app: 'waze', destination: DESTINATION, via: null });
    expect(useRerouteStore.getState().leg).toBeNull();
  });

  it('says so when the driver leaves the detour - never silent', async () => {
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    takeRerouteSpeech(1_000);
    await acceptReroute('card');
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

  it('strip buttons: Reroute / Keep going, then Carry on / Done', async () => {
    startRide('waze');
    updateReroute(north(0), 1_000, [crash]);
    await flush();
    handleStripAction('primary');
    await flush();
    expect(fake.opened[0]).toEqual({ app: 'waze', destination: north(2000, 400), via: null });
    updateReroute(north(2000, 400), 2_000, [crash]);
    handleStripAction('secondary');
    expect(useRerouteStore.getState().leg).toBeNull();
    expect(fake.opened).toHaveLength(1);
  });

  it("the driver's own Reroute replans to the destination whatever is ahead", async () => {
    startRide('apple');
    updateReroute(north(0), 1_000, [alert({ alert_id: 'p', type: 'POLICE', at: north(2000) })]);
    expect(await manualReroute()).toBe(true);
    expect(fake.opened).toEqual([{ app: 'apple', destination: DESTINATION, via: null }]);
  });

  it("the driver's own Reroute: Google gets the tap-Yes prompt, other apps don't", async () => {
    startRide('google');
    expect(await manualReroute()).toBe(true);
    expect(takeRerouteSpeech(Date.now())).toBe(GOOGLE_CONFIRM_SPOKEN);
    expect(rerouteStripState(north(0))?.title).toBe('If Google Maps asks, tap Yes');
    expect(stripActionOpensGoogle('manual')).toBe(true);
    expect(stripActionOpensGoogle('secondary')).toBe(false);
    resetReroute();
    useHandoffStore.getState().end();
    startRide('waze');
    expect(await manualReroute()).toBe(true);
    expect(takeRerouteSpeech(Date.now())).toBeNull();
    expect(rerouteStripState(north(0))).toBeNull();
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
      "There's a crash on your route, on Port Rd. Tap reroute and I'll send you around it. Adds about 3 minutes."
    );
    expect(offerSpoken('flood', null, 60)).toBe("There's flooding on your route. Tap reroute and I'll send you around it. Adds about a minute.");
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

  it('a strip "manual" tap replans to the destination', async () => {
    const fake = fakeHost();
    setRerouteHost(fake.host);
    resetReroute();
    useHandoffStore.getState().end();
    startRide('google');
    handleStripAction('manual');
    await flush();
    expect(fake.opened).toEqual([{ app: 'google', destination: DESTINATION, via: null }]);
    setRerouteHost(null);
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
