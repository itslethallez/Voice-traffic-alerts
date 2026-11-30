import { buildRideOverlay, formatMeters, GREETING, projectAlong, type RideOverlayInput } from '../rideOverlayContent';
import { presentOverlay, setOverlayPresenter } from '../overlayPresenter';
import { colors } from '../../theme/tokens';
import type { WazeAlert } from '../../api/waze/types';

// A straight route north along longitude 138.6, ~2.2 km long.
const polyline = [
  { latitude: -34.9, longitude: 138.6 },
  { latitude: -34.89, longitude: 138.6 },
  { latitude: -34.88, longitude: 138.6 },
];
const ride = { status: 'riding', destination: { label: 'Adelaide Oval' }, route: { polyline } };

function alert(type: string, latitude: number, longitude = 138.6, street: string | null = null): WazeAlert {
  return { alert_id: `${type}-${latitude}`, type, latitude, longitude, street } as unknown as WazeAlert;
}

function input(over: Partial<RideOverlayInput>): RideOverlayInput {
  return {
    ride,
    driver: { latitude: -34.9, longitude: 138.6 },
    alerts: [],
    fixedCameras: [],
    feedState: 'live',
    journeyStartedAtMs: 0,
    nowMs: 60_000,
    ...over,
  };
}

describe('buildRideOverlay', () => {
  it('is null unless riding', () => {
    expect(buildRideOverlay(input({ ride: { ...ride, status: 'ready' } }))).toBeNull();
  });

  it('expands for the nearest thing within 2 km, in its colour, with no rotation', () => {
    const state = buildRideOverlay(
      input({ alerts: [alert('POLICE', -34.885, 138.6, 'Prospect Rd'), alert('ACCIDENT', -34.895)] })
    );
    expect(state?.compact).toBe(false);
    expect(state?.title).toMatch(/^Crash · 5\d\d m$/);
    expect(state?.subtitle).toBe('On your route');
    expect(state?.accentColor).toBe(colors.critical);
    expect(state?.effect).toBe('hazard');
  });

  it('flashes on a new lead and again inside 500 m, not on every fix', () => {
    const far = buildRideOverlay(input({ alerts: [alert('POLICE', -34.893)] }));
    const farAgain = buildRideOverlay(input({ driver: { latitude: -34.8995, longitude: 138.6 }, alerts: [alert('POLICE', -34.893)] }));
    const near = buildRideOverlay(input({ driver: { latitude: -34.8965, longitude: 138.6 }, alerts: [alert('POLICE', -34.893)] }));
    expect(far?.effect).toBe('police');
    expect(far?.flashKey).toBe('POLICE--34.893:ahead');
    expect(farAgain?.flashKey).toBe(far?.flashKey);
    expect(near?.flashKey).toBe('POLICE--34.893:near');
  });

  it('stays a small pill while nothing is within 2 km', () => {
    const longRoute = [{ latitude: -34.9, longitude: 138.6 }, { latitude: -34.85, longitude: 138.6 }];
    const state = buildRideOverlay(
      input({ ride: { ...ride, route: { polyline: longRoute } }, alerts: [alert('POLICE', -34.87), alert('ACCIDENT', -34.86)] })
    );
    expect(state).toMatchObject({ compact: true, title: 'Riding shotgun · 2 on route', subtitle: '', flashKey: null, effect: 'none' });
  });

  it('gives cameras the camera effect, named by the site', () => {
    const state = buildRideOverlay(
      input({ fixedCameras: [{ id: 'c', label: 'Main North Road/Regency Road, PROSPECT', position: { latitude: -34.895, longitude: 138.6 } }] })
    );
    expect(state?.effect).toBe('camera');
    expect(state?.subtitle).toBe('Main North Road/Regency Road');
  });

  it('skips alerts already passed and ones off the route', () => {
    const state = buildRideOverlay(
      input({
        driver: { latitude: -34.89, longitude: 138.6 },
        alerts: [alert('POLICE', -34.897), alert('POLICE', -34.885, 138.63)],
        fixedCameras: [{ id: 'c', label: 'cam', position: { latitude: -34.882, longitude: 138.6 } }],
      })
    );
    expect(state?.title).toMatch(/^Speed camera · /);
  });

  it('never reads as all clear, and always says when the feed is in trouble', () => {
    expect(buildRideOverlay(input({}))?.title).toBe('Riding shotgun · nothing reported so far');
    const offline = buildRideOverlay(input({ feedState: 'offline' }));
    expect(offline?.title).toBe('Riding shotgun · offline, alerts may be out of date');
    expect(offline?.dotColor).toBe(colors.critical);
    const staleNear = buildRideOverlay(input({ feedState: 'stale', alerts: [alert('POLICE', -34.895)] }));
    expect(staleNear?.subtitle).toMatch(/Alerts not updating$/);
  });
});

describe('journey start', () => {
  const alerts = [alert('POLICE', -34.895)];

  it('shows nothing until the driver is under way', () => {
    expect(buildRideOverlay(input({ alerts, journeyStartedAtMs: null, nowMs: 5_000 }))).toBeNull();
  });

  it('greets first, then shows the route', () => {
    const greeting = buildRideOverlay(input({ alerts, journeyStartedAtMs: 1_000, nowMs: 5_000 }));
    expect(greeting).toMatchObject({ title: GREETING, subtitle: 'On this journey to Adelaide Oval · 1 on route', compact: false });
    expect(buildRideOverlay(input({ alerts, journeyStartedAtMs: 1_000, nowMs: 20_000 }))?.title).toMatch(/^Police · /);
  });
});

describe('helpers', () => {
  it('formats distances for a glance', () => {
    expect(formatMeters(10)).toBe('50 m');
    expect(formatMeters(612)).toBe('600 m');
    expect(formatMeters(1420)).toBe('1.4 km');
    expect(formatMeters(23_400)).toBe('23 km');
  });

  it('projects along the route', () => {
    const p = projectAlong({ latitude: -34.89, longitude: 138.601 }, polyline);
    expect(p.alongMeters).toBeGreaterThan(1100);
    expect(p.alongMeters).toBeLessThan(1120);
    expect(p.offRouteMeters).toBeGreaterThan(80);
    expect(p.offRouteMeters).toBeLessThan(100);
  });
});

describe('reroute offer on the strip (Stage 5)', () => {
  const offer = { alertId: 'crash-1', point: { latitude: -34.89, longitude: 138.6 }, label: 'Crash', cost: 'adds about 3 min', animal: false };

  it('takes the strip with buttons until answered', () => {
    const state = buildRideOverlay(input({ offer }));
    expect(state?.title).toMatch(/^Crash · 1\.1 km$/);
    expect(state?.subtitle).toBe('Go around it? Adds about 3 min');
    expect(state?.actions).toBe(true);
    expect(state?.effect).toBe('hazard');
    expect(state?.flashKey).toBe('crash-1:offer');
  });

  it('even over the greeting', () => {
    const state = buildRideOverlay(input({ offer, journeyStartedAtMs: 55_000 }));
    expect(state?.actions).toBe(true);
  });

  it('still discloses a stale feed', () => {
    const state = buildRideOverlay(input({ offer, feedState: 'stale' }));
    expect(state?.subtitle).toBe('Go around it? Adds about 3 min · Alerts not updating');
  });

  it('no buttons without an offer', () => {
    expect(buildRideOverlay(input({}))?.actions).toBe(false);
  });
});

describe('presentOverlay', () => {
  afterEach(() => setOverlayPresenter(null));

  it('only passes changes on', () => {
    const seen: unknown[] = [];
    setOverlayPresenter((s) => seen.push(s));
    const s = { title: 'a', subtitle: 'b', accentColor: '#000000', effect: 'none' as const, compact: false, flashKey: null, dotColor: '#000000', actions: false };
    presentOverlay(s);
    presentOverlay({ ...s });
    presentOverlay(null);
    presentOverlay(null);
    expect(seen).toEqual([s, null]);
  });
});

describe('ride simulation (dev demo)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { simulatedRideAlerts, pointAlong } = require('../../dev/rideSimulation');

  it('places the samples ahead on the route, police first, none past its end', () => {
    // The 2.2 km test route fits the police (800 m) and camera (1.6 km)
    // samples; the crash and closure would fall past the destination.
    const sim = simulatedRideAlerts({ latitude: -34.9, longitude: 138.6 }, polyline);
    expect(sim.map((a: { type: string }) => a.type)).toEqual(['POLICE', 'MOBILE_CAMERA']);
    const state = buildRideOverlay(input({ alerts: sim }));
    expect(state?.effect).toBe('police');
    expect(state?.title).toBe('Police · 800 m');
  });

  it('walks the polyline', () => {
    expect(pointAlong(polyline, 0)).toEqual(polyline[0]);
    expect(pointAlong(polyline, 99_999)).toBeNull();
  });
});

describe('encodePolyline (dev route log)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { encodePolyline } = require('../../dev/rideSimulation');
  it("matches Google's reference example", () => {
    expect(
      encodePolyline([
        { latitude: 38.5, longitude: -120.2 },
        { latitude: 40.7, longitude: -120.95 },
        { latitude: 43.252, longitude: -126.453 },
      ])
    ).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  });
});
