import type { WazeAlert } from '../../api/waze/types';
import { chooseViaPoint, evaluateDetour, MAX_EXTRA_SECONDS } from '../planDetour';
import { findRerouteCandidate, rerouteAllowedFor, rerouteKind } from '../rerouteRules';
import { acceptedSpeech, cardHint, offerSpeech, shortTimeCost, spokenTimeCost } from '../rerouteText';

// A straight route north along longitude 138.6, ~11 km long.
const route = [
  { latitude: -34.95, longitude: 138.6 },
  { latitude: -34.9, longitude: 138.6 },
  { latitude: -34.85, longitude: 138.6 },
];
const driver = { latitude: -34.95, longitude: 138.6 };

function alert(type: string, latitude: number, subtype: string | null = null, longitude = 138.6): WazeAlert {
  return { alert_id: `${type}-${subtype}-${latitude}`, type, subtype, latitude, longitude, street: 'Port Rd' } as unknown as WazeAlert;
}

describe('reroute rules', () => {
  it('never offers a reroute for police or cameras', () => {
    for (const type of ['POLICE', 'MOBILE_CAMERA', 'FIXED_CAMERA']) {
      expect(rerouteKind(alert(type, -34.93))).toBeNull();
      expect(rerouteAllowedFor(alert(type, -34.93))).toBe(false);
    }
    expect(rerouteKind(alert('POLICE', -34.93, 'POLICE_VISIBLE'))).toBeNull();
  });

  it('offers for crashes, closures, floods and fires, not minor hazards or traffic', () => {
    expect(rerouteKind(alert('ACCIDENT', -34.93))).toBe('crash');
    expect(rerouteKind(alert('ROAD_CLOSED', -34.93))).toBe('closure');
    expect(rerouteKind(alert('HAZARD', -34.93, 'HAZARD_WEATHER_FLOOD'))).toBe('flood');
    expect(rerouteKind(alert('HAZARD', -34.93, 'HAZARD_FIRE'))).toBe('fire');
    expect(rerouteKind(alert('HAZARD', -34.93, 'HAZARD_ON_ROAD_POT_HOLE'))).toBeNull();
    expect(rerouteKind(alert('HAZARD', -34.93))).toBeNull();
    expect(rerouteKind(alert('JAM', -34.93))).toBeNull();
  });

  it('animals are off while roadkill alerts are off', () => {
    expect(rerouteKind(alert('HAZARD', -34.93, 'HAZARD_ON_SHOULDER_ANIMALS'))).toBeNull();
    expect(rerouteKind(alert('ROADKILL', -34.93))).toBeNull();
  });

  it('picks the nearest eligible alert on the route, between 800 m and 6 km ahead', () => {
    const tooClose = alert('ACCIDENT', -34.946); // ~450 m
    const police = alert('POLICE', -34.94); // ~1.1 km, never
    const crash = alert('ACCIDENT', -34.93); // ~2.2 km
    const closure = alert('ROAD_CLOSED', -34.92); // ~3.3 km
    const offRoute = alert('ACCIDENT', -34.935, null, 138.62); // ~1.8 km off the line
    const tooFar = alert('ACCIDENT', -34.88); // ~7.8 km
    const found = findRerouteCandidate({
      driver,
      polyline: route,
      alerts: [tooFar, closure, police, offRoute, tooClose, crash],
      alreadyOffered: new Set(),
    });
    expect(found?.alert).toBe(crash);
    expect(found?.kind).toBe('crash');
    expect(found?.aheadMeters).toBeGreaterThan(2_000);
  });

  it('asks only once per alert', () => {
    const crash = alert('ACCIDENT', -34.93);
    const closure = alert('ROAD_CLOSED', -34.92);
    const found = findRerouteCandidate({
      driver,
      polyline: route,
      alerts: [crash, closure],
      alreadyOffered: new Set([crash.alert_id]),
    });
    expect(found?.alert).toBe(closure);
  });

  it('ignores alerts behind the driver', () => {
    const found = findRerouteCandidate({
      driver: { latitude: -34.9, longitude: 138.6 },
      polyline: route,
      alerts: [alert('ACCIDENT', -34.93)],
      alreadyOffered: new Set(),
    });
    expect(found).toBeNull();
  });
});

describe('evaluateDetour', () => {
  const hazard = { latitude: -34.93, longitude: 138.6 };
  // Detour: jogs ~1.8 km east around the hazard and back.
  const detourLine = [
    { latitude: -34.95, longitude: 138.6 },
    { latitude: -34.94, longitude: 138.62 },
    { latitude: -34.92, longitude: 138.62 },
    { latitude: -34.85, longitude: 138.6 },
  ];
  const normal = { polyline: route, durationSeconds: 600 };

  it('accepts a detour that clears the alert, with a via point off the normal route', () => {
    const result = evaluateDetour({ hazard, normal, detour: { polyline: detourLine, distanceMeters: 12_000, durationSeconds: 780 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.detour.extraSeconds).toBe(180);
    expect(result.detour.via.longitude).toBeCloseTo(138.62, 3);
  });

  it('rejects a "detour" that still passes the alert', () => {
    const result = evaluateDetour({ hazard, normal, detour: { polyline: route, distanceMeters: 11_000, durationSeconds: 600 } });
    expect(result.ok).toBe(false);
  });

  it('rejects one that adds too much time', () => {
    const result = evaluateDetour({
      hazard,
      normal,
      detour: { polyline: detourLine, distanceMeters: 40_000, durationSeconds: 600 + MAX_EXTRA_SECONDS + 60 },
    });
    expect(result.ok).toBe(false);
  });

  it('finds no via point when the detour hugs the normal route', () => {
    expect(chooseViaPoint(route, route)).toBeNull();
  });
});

describe('reroute copy', () => {
  it('states the time cost plainly', () => {
    expect(spokenTimeCost(180)).toBe('it adds about 3 minutes');
    expect(spokenTimeCost(70)).toBe("it's about the same time");
    expect(spokenTimeCost(-150)).toBe("it's about 3 minutes quicker");
    expect(spokenTimeCost(100)).toBe('it adds about 2 minutes');
    expect(shortTimeCost(180)).toBe('adds about 3 min');
  });

  it('offers by tap, naming what and where', () => {
    expect(offerSpeech('crash', 'Port Road', 180)).toBe(
      "There's a way around the crash on Port Road. Tap Reroute on Shotgun's banner - it adds about 3 minutes."
    );
    expect(offerSpeech('closure', null, 30)).toBe(
      "There's a way around the closure ahead. Tap Reroute on Shotgun's banner - it's about the same time."
    );
  });

  it('is honest that Waze and Apple Maps pick their own way', () => {
    expect(acceptedSpeech('google', true)).toBe('Okay, sending you around it.');
    expect(acceptedSpeech('waze', false)).toMatch(/reopened Waze\. It picks its own way/);
    expect(cardHint('waze', false, 180)).toBe('Go around it - adds about 3 min. Waze picks its own way.');
    expect(cardHint('google', true, 180)).toBe('Go around it - adds about 3 min.');
  });
});
