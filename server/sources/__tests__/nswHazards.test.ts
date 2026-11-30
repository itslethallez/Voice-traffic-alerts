import { NormalizedAlertSchema } from '../../../shared/alert-schema';
import {
  fetchNswHazards,
  mapNswFeature,
  NSW_AUTHORITY,
  OFFICIAL_HAZARD_CONFIDENCE,
  periodClosedNow,
  ROLLING_EXPIRY_MS,
  sydneyClock,
  type NswFeature,
} from '../nswHazards';

// Cut from the real Transport for NSW Live Traffic feed, 30 Nov 2026.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fixture = require('./fixtures/nsw-live-traffic-30nov2026.json') as Record<string, NswFeature> & { publishedAt: number };
const NOW = fixture.publishedAt;

describe('mapNswFeature (real NSW records)', () => {
  it('maps a crash to an official accident on its road, valid against the shared schema', () => {
    const alert = mapNswFeature(fixture.crash, 'incident-open', NOW);
    expect(alert).not.toBeNull();
    expect(alert).toMatchObject({
      type: 'accident',
      source: 'official',
      authority: NSW_AUTHORITY,
      confidence: OFFICIAL_HAZARD_CONFIDENCE,
    });
    expect(alert?.street).toBe(fixture.crash.properties.roads?.[0]?.mainStreet);
    expect(NormalizedAlertSchema.safeParse(alert).success).toBe(true);
  });

  it('calls water over the road flooding, and the flood layer too', () => {
    expect(mapNswFeature(fixture.flood, 'incident-open', NOW)).toMatchObject({ type: 'hazard', subtype: 'FLOOD' });
    expect(mapNswFeature(fixture.floodLayer, 'flood-open', NOW)?.subtype).toBe('FLOOD');
  });

  it('keeps road damage as a hazard with its kind', () => {
    expect(mapNswFeature(fixture.damage, 'incident-open', NOW)).toMatchObject({ type: 'hazard', subtype: 'ROAD_DAMAGE' });
  });

  it('turns a planned item into a closure only while the road is closed', () => {
    const closure = mapNswFeature(fixture.plannedClosure, 'incident-open', NOW);
    expect(closure?.type).toBe('closure');
    const before = { ...fixture.plannedClosure, properties: { ...fixture.plannedClosure.properties, start: NOW + 3_600_000 } };
    expect(mapNswFeature(before, 'incident-open', NOW)).toBeNull();
  });

  it('skips changed conditions and open roadworks - not worth a call-out', () => {
    expect(mapNswFeature(fixture.changed, 'incident-open', NOW)).toBeNull();
    expect(mapNswFeature(fixture.roadworkOpen, 'roadwork-open', NOW)).toBeNull();
  });

  it('gives every item the same id on every run, and a rolling expiry', () => {
    const a = mapNswFeature(fixture.crash, 'incident-open', NOW);
    const b = mapNswFeature(fixture.crash, 'incident-open', NOW + 60_000);
    expect(a?.id).toBe(b?.id);
    expect(Date.parse(a!.expires_at)).toBe(NOW + ROLLING_EXPIRY_MS);
    // An end date sooner than the rolling window wins.
    const ending = { ...fixture.crash, properties: { ...fixture.crash.properties, end: NOW + 60_000 } };
    expect(Date.parse(mapNswFeature(ending, 'incident-open', NOW)!.expires_at)).toBe(NOW + 60_000);
  });

  it('drops ended items and coordinates outside Australia', () => {
    expect(mapNswFeature({ ...fixture.crash, properties: { ...fixture.crash.properties, ended: true } }, 'incident-open', NOW)).toBeNull();
    expect(mapNswFeature({ ...fixture.crash, geometry: { type: 'Point', coordinates: [0, 0] } }, 'incident-open', NOW)).toBeNull();
  });

  it('never carries anything but facts: type, place, time, road, publisher', () => {
    const alert = mapNswFeature(fixture.crash, 'incident-open', NOW)!;
    expect(Object.keys(alert).sort()).toEqual(
      ['authority', 'confidence', 'corroboration_count', 'expires_at', 'first_seen', 'id', 'lat', 'lng', 'radius_m', 'source', 'street', 'subtype', 'type'].sort()
    );
  });
});

describe('roadwork hours (Sydney time)', () => {
  // Mon 30 Nov 2026 10:00 AEDT, Tue 1 Dec 23:00, Wed 2 Dec 02:00, Sat 5 Dec 10:00.
  const MON_10AM = Date.parse('2026-11-29T23:00:00Z');
  const TUE_11PM = Date.parse('2026-12-01T12:00:00Z');
  const WED_2AM = Date.parse('2026-12-01T15:00:00Z');
  const SAT_10AM = Date.parse('2026-12-04T23:00:00Z');

  it('reads the Sydney clock', () => {
    expect(sydneyClock(MON_10AM)).toEqual({ day: 1, minutes: 600 });
  });

  it('is only a closure when the road is fully Closed, never just Affected', () => {
    const base = { closureType: 'ROAD_CLOSURE', fromDay: 'Weekdays', startTime: '7:00am', finishTime: '6:00pm' };
    expect(periodClosedNow({ ...base, roadextent: 'Closed' }, MON_10AM)).toBe(true);
    expect(periodClosedNow({ ...base, roadextent: 'Affected' }, MON_10AM)).toBe(false);
    expect(periodClosedNow({ ...base, roadextent: 'Closed' }, SAT_10AM)).toBe(false);
  });

  it('handles overnight windows that run past midnight', () => {
    const night = { roadextent: 'Closed', fromDay: 'Tuesday', startTime: '9:30pm', finishTime: '4:30am' };
    expect(periodClosedNow(night, TUE_11PM)).toBe(true);
    expect(periodClosedNow(night, WED_2AM)).toBe(true); // still Tuesday night's closure
    expect(periodClosedNow(night, MON_10AM)).toBe(false);
  });

  it('a roadwork that only narrows lanes is never called a closure', () => {
    const roadwork: NswFeature = {
      id: 1,
      geometry: { type: 'Point', coordinates: [151.2, -33.8] },
      properties: {
        mainCategory: 'SCHEDULED ROADWORK',
        displayName: 'SCHEDULED ROADWORK Maintenance',
        adviceA: 'Reduced speed limit',
        start: MON_10AM - 86_400_000,
        end: MON_10AM + 86_400_000,
        roads: [{ mainStreet: 'Pacific Highway' }],
        periods: [{ closureType: 'ROAD_CLOSURE', roadextent: 'Affected', fromDay: 'Every Day', startTime: '7:00am', finishTime: '6:00pm' }],
      },
    };
    expect(mapNswFeature(roadwork, 'roadwork-open', MON_10AM)).toBeNull();
    const closedNow = { ...roadwork, properties: { ...roadwork.properties, periods: [{ ...roadwork.properties.periods![0], roadextent: 'Closed' }] } };
    expect(mapNswFeature(closedNow, 'roadwork-open', MON_10AM)?.type).toBe('closure');
    expect(mapNswFeature(closedNow, 'roadwork-open', SAT_10AM - 9 * 3_600_000)).toBeNull(); // Sat 1am, outside hours
  });
});

describe('fetchNswHazards', () => {
  const ok = (features: unknown[]) => ({ ok: true, status: 200, json: async () => ({ features }) });

  it('reads every layer and reports the ones that failed', async () => {
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('fire-open.json')) return { ok: false, status: 503, json: async () => ({}) };
      if (url.endsWith('incident-open.json')) return ok([fixture.crash, fixture.changed]);
      return ok([]);
    });
    const run = await fetchNswHazards(NOW, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(run.alerts).toHaveLength(1);
    expect(run.failedLayers).toEqual(['fire-open']);
  });
});
