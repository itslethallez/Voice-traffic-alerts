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

  it('rotates through the next alerts, nearest first, then a summary', () => {
    const state = buildRideOverlay(
      input({ alerts: [alert('POLICE', -34.885, 138.6, 'Prospect Rd'), alert('ACCIDENT', -34.895)] })
    );
    const titles = state?.pages.map((p) => p.title) ?? [];
    expect(titles[0]).toMatch(/^Crash · 5\d\d m$/);
    expect(titles[1]).toMatch(/^Then Police · 1\.\d km$/);
    expect(titles[2]).toBe('2 on route to Adelaide Oval');
    expect(state?.pages[1].subtitle).toBe('Prospect Rd');
    expect(state?.pages[0].accentColor).toBe(colors.critical);
    expect(state?.dotColor).toBe(colors.accent);
  });

  it('flashes police blue/red and gives cameras the camera effect', () => {
    const state = buildRideOverlay(
      input({
        alerts: [alert('POLICE', -34.895)],
        fixedCameras: [{ id: 'c', label: 'Main North Road/Regency Road, PROSPECT', position: { latitude: -34.885, longitude: 138.6 } }],
      })
    );
    expect(state?.pages.map((p) => p.effect)).toEqual(['police', 'camera', 'none']);
    expect(state?.pages[1].subtitle).toBe('Main North Road/Regency Road');
  });

  it('skips alerts already passed and ones off the route', () => {
    const state = buildRideOverlay(
      input({
        driver: { latitude: -34.89, longitude: 138.6 },
        alerts: [alert('POLICE', -34.897), alert('POLICE', -34.885, 138.63)],
        fixedCameras: [{ id: 'c', label: 'cam', position: { latitude: -34.882, longitude: 138.6 } }],
      })
    );
    expect(state?.pages[0].title).toMatch(/^Speed camera · /);
    expect(state?.pages).toHaveLength(2);
  });

  it('never reads as all clear, and every page says when the feed is in trouble', () => {
    const quiet = buildRideOverlay(input({ feedState: 'offline' }));
    expect(quiet?.pages[0].title).toBe('Nothing reported on your route so far');
    expect(quiet?.pages[0].subtitle).toBe('Adelaide Oval · 0 on route · Offline, alerts may be out of date');
    expect(quiet?.dotColor).toBe(colors.critical);

    const busy = buildRideOverlay(input({ feedState: 'stale', alerts: [alert('POLICE', -34.885)] }));
    for (const page of busy?.pages ?? []) expect(page.subtitle).toMatch(/Alerts not updating$/);
  });
});

describe('journey start', () => {
  const alerts = [alert('POLICE', -34.885)];

  it('shows nothing until the driver is under way', () => {
    expect(buildRideOverlay(input({ alerts, journeyStartedAtMs: null, nowMs: 5_000 }))).toBeNull();
  });

  it('greets first, then switches to the alerts', () => {
    const greeting = buildRideOverlay(input({ alerts, journeyStartedAtMs: 1_000, nowMs: 5_000 }));
    expect(greeting?.pages).toEqual([
      { title: GREETING, subtitle: 'On this journey to Adelaide Oval · 1 on route', accentColor: colors.accent, effect: 'none' },
    ]);
    expect(buildRideOverlay(input({ alerts, journeyStartedAtMs: 1_000, nowMs: 20_000 }))?.pages[0].title).toMatch(/^Police · /);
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

describe('presentOverlay', () => {
  afterEach(() => setOverlayPresenter(null));

  it('only passes changes on', () => {
    const seen: unknown[] = [];
    setOverlayPresenter((s) => seen.push(s));
    const s = { pages: [{ title: 'a', subtitle: 'b', accentColor: '#000000', effect: 'none' as const }], dotColor: '#000000' };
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
    // samples; the crash and animal would fall past the destination.
    const sim = simulatedRideAlerts({ latitude: -34.9, longitude: 138.6 }, polyline);
    expect(sim.map((a: { type: string }) => a.type)).toEqual(['POLICE', 'MOBILE_CAMERA']);
    const state = buildRideOverlay(input({ alerts: sim }));
    expect(state?.pages.map((p) => p.effect)).toEqual(['police', 'camera', 'none']);
    expect(state?.pages[0].title).toBe('Police · 800 m');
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
