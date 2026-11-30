import type { GeoPoint } from './types';

/**
 * Where a point sits along the polyline: metres from the start to its
 * closest projection, and how far off the line it is. Local equirectangular
 * maths - fine at route scale.
 */
export function projectAlong(point: GeoPoint, polyline: readonly GeoPoint[]): { alongMeters: number; offRouteMeters: number } {
  const R = 6_371_000;
  const lat0 = (point.latitude * Math.PI) / 180;
  const toXY = (p: GeoPoint) => ({
    x: ((p.longitude * Math.PI) / 180) * Math.cos(lat0) * R,
    y: ((p.latitude * Math.PI) / 180) * R,
  });
  const q = toXY(point);
  let best = { alongMeters: 0, offRouteMeters: Number.POSITIVE_INFINITY };
  let walked = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = toXY(polyline[i]);
    const b = toXY(polyline[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2));
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const off = Math.hypot(q.x - px, q.y - py);
    const segLen = Math.sqrt(len2);
    if (off < best.offRouteMeters) best = { alongMeters: walked + t * segLen, offRouteMeters: off };
    walked += segLen;
  }
  return best;
}

/** The point `meters` along the polyline (clamped to its ends). */
export function pointAlong(polyline: readonly GeoPoint[], meters: number): GeoPoint {
  if (polyline.length === 0) throw new Error('pointAlong: empty polyline');
  if (meters <= 0) return polyline[0];
  let walked = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const seg = metersBetween(a, b);
    if (walked + seg >= meters) {
      const t = seg === 0 ? 0 : (meters - walked) / seg;
      return { latitude: a.latitude + t * (b.latitude - a.latitude), longitude: a.longitude + t * (b.longitude - a.longitude) };
    }
    walked += seg;
  }
  return polyline[polyline.length - 1];
}

function metersBetween(a: GeoPoint, b: GeoPoint): number {
  const R = 6_371_000;
  const lat0 = (((a.latitude + b.latitude) / 2) * Math.PI) / 180;
  const dx = (((b.longitude - a.longitude) * Math.PI) / 180) * Math.cos(lat0) * R;
  const dy = (((b.latitude - a.latitude) * Math.PI) / 180) * R;
  return Math.hypot(dx, dy);
}
