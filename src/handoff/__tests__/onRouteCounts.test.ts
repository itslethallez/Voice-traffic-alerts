import type { WazeAlert } from '../../api/waze/types';
import { countOnRoute, mainRoad } from '../onRouteCounts';
import type { MapboxRoute } from '../../api/mapbox/types';

// A straight north-south line along longitude 138.6.
const ROUTE = [
  { latitude: -34.95, longitude: 138.6 },
  { latitude: -34.9, longitude: 138.6 },
];

function alert(type: string, longitude: number): WazeAlert {
  return {
    alert_id: `${type}-${longitude}`,
    type,
    subtype: null,
    reported_by: null,
    description: null,
    image: null,
    publish_datetime_utc: '2026-11-29T00:00:00Z',
    country: 'AU',
    city: '',
    street: null,
    latitude: -34.925,
    longitude,
    num_thumbs_up: 0,
    alert_reliability: 5,
    alert_confidence: 5,
    near_by: null,
    comments: [],
    num_comments: 0,
  };
}

describe('countOnRoute', () => {
  it('buckets alerts within the corridor into cameras / police / hazards', () => {
    const counts = countOnRoute(
      ROUTE,
      [
        alert('POLICE', 138.6),
        alert('MOBILE_CAMERA', 138.601), // ~90 m off - inside 300 m
        alert('ACCIDENT', 138.6),
        alert('HAZARD', 138.62), // ~1.8 km off - outside
      ],
      [
        { id: 'on', label: 'on', position: { latitude: -34.92, longitude: 138.6002 } }, // ~18 m
        { id: 'off', label: 'off', position: { latitude: -34.92, longitude: 138.602 } }, // ~180 m: parallel street
      ]
    );
    expect(counts).toEqual({ cameras: 2, police: 1, hazards: 1 });
  });

  it('counts nothing without a usable line', () => {
    expect(countOnRoute([ROUTE[0]], [alert('POLICE', 138.6)], [])).toEqual({ cameras: 0, police: 0, hazards: 0 });
  });
});

describe('mainRoad', () => {
  it('names the road the route covers the most distance on', () => {
    const step = (name: string, distance: number) => ({ name, distance }) as MapboxRoute['legs'][number]['steps'][number];
    const route = {
      legs: [{ steps: [step('Churchill Rd', 800), step('Main North Rd', 4200), step('', 9000), step('Churchill Rd', 900)] }],
    } as unknown as MapboxRoute;
    expect(mainRoad(route)).toBe('Main North Rd');
  });
});
