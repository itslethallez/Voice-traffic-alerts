import type { WazeAlert } from '../api/waze/types';
import type { GeoPoint } from '../geo/types';
import { projectAlong } from '../overlay/rideOverlayContent';

/**
 * Drive-test aid, dev builds (EXPO_PUBLIC_BANNER_DEMO=1) or emulator drive-sim
 * builds (EXPO_PUBLIC_DRIVE_SIM=1): sample alerts
 * placed on the handed-off route a set distance ahead of the driver, so the
 * strip over the nav app can be checked on the emulator - police flashing
 * blue/red, the camera flash, a crash, a road closure. Plain TS (the trip runtime
 * imports it); never reaches a real build because the caller gates it.
 */
const SCENARIO: { type: string; aheadMeters: number }[] = [
  { type: 'POLICE', aheadMeters: 800 },
  { type: 'MOBILE_CAMERA', aheadMeters: 1_600 },
  { type: 'ACCIDENT', aheadMeters: 2_400 },
  { type: 'ROAD_CLOSED', aheadMeters: 3_200 },
];

/** Same driver spot = same alerts; they stay put as the driver moves on. */
let anchor: { routeKey: string; alerts: WazeAlert[] } | null = null;

export function simulatedRideAlerts(driver: GeoPoint | null, polyline: readonly GeoPoint[] | null): WazeAlert[] {
  if (!polyline || polyline.length < 2) {
    anchor = null;
    return [];
  }
  // Keyed by the destination, not the whole route: a re-plan after the
  // driver leaves the route swaps the polyline, and the samples stay put.
  const end = polyline[polyline.length - 1];
  const routeKey = `${end.latitude},${end.longitude}`;
  if (anchor?.routeKey === routeKey) return anchor.alerts;

  const start = driver ? projectAlong(driver, polyline).alongMeters : 0;
  const alerts = SCENARIO.flatMap((item, i) => {
    const point = pointAlong(polyline, start + item.aheadMeters);
    if (!point) return [];
    return [
      {
        alert_id: `sim-${i}`,
        type: item.type as WazeAlert['type'],
        subtype: null,
        reported_by: null,
        description: null,
        image: null,
        // A real timestamp: the voice skips alerts it can't age.
        publish_datetime_utc: new Date().toISOString(),
        country: 'AU',
        city: '',
        // No street: the voice would read a made-up name aloud.
        street: null,
        latitude: point.latitude,
        longitude: point.longitude,
        num_thumbs_up: 3,
        alert_reliability: 8,
        alert_confidence: 3,
        near_by: null,
        comments: [],
        num_comments: 0,
      } satisfies WazeAlert,
    ];
  });
  console.log(`[overlay] simulation: ${alerts.length} sample alerts placed on the route`);
  anchor = { routeKey, alerts };
  return alerts;
}

/** The point `meters` along the polyline from its start (null past the end). */
export function pointAlong(polyline: readonly GeoPoint[], meters: number): GeoPoint | null {
  const R = 6_371_000;
  let walked = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const lat0 = (a.latitude * Math.PI) / 180;
    const dx = (((b.longitude - a.longitude) * Math.PI) / 180) * Math.cos(lat0) * R;
    const dy = (((b.latitude - a.latitude) * Math.PI) / 180) * R;
    const seg = Math.hypot(dx, dy);
    if (walked + seg >= meters && seg > 0) {
      const t = (meters - walked) / seg;
      return { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t };
    }
    walked += seg;
  }
  return null;
}

/**
 * Google encoded-polyline (precision 5) of a route - logged in dev builds
 * so scripts/dev/sim_drive.py drives exactly the route Shotgun planned
 * (and placed the sample alerts on), not a parallel road.
 */
export function encodePolyline(points: readonly GeoPoint[]): string {
  let out = '';
  let lastLat = 0;
  let lastLng = 0;
  const enc = (value: number) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    let chunk = '';
    while (v >= 0x20) {
      chunk += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    return chunk + String.fromCharCode(v + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.latitude * 1e5);
    const lng = Math.round(p.longitude * 1e5);
    out += enc(lat - lastLat) + enc(lng - lastLng);
    lastLat = lat;
    lastLng = lng;
  }
  return out;
}
