import { bearingBetween, bearingDifference } from '../geo/bearing';
import { haversineDistance } from '../geo/distance';
import type { GeoPoint } from '../geo/types';
import type { DriverState } from '../engine/types';

const METERS_PER_SECOND_TO_KMH = 3.6;
/** GPS course sanity check: only judged on a clear move at speed. */
const COURSE_CHECK_MIN_SPEED_KMH = 15;
const COURSE_CHECK_MIN_MOVE_M = 25;
const COURSE_CHECK_MAX_DIFF_DEG = 90;

export interface RawLocationSample {
  latitude: number;
  longitude: number;
  /** Degrees, 0-360, or null when the device can't determine heading (expo-location's own shape). */
  heading: number | null;
  /** Metres per second, or null when unavailable. */
  speed: number | null;
}

/**
 * GPS heading is unreliable or absent at low speed (there's no direction
 * of travel to sense), which is common in stop-and-go traffic - not just
 * a rare edge case. expo-location types `heading` as `number | null`,
 * but some platform location APIs it wraps report -1 for "unknown"
 * rather than null, so both are treated as missing here. When the
 * device doesn't give us one, fall back to the bearing between the last
 * position and this one; if there's no previous position either, fall
 * back to the previous heading rather than snapping to due north.
 *
 * A heading of exactly 0 while the car has moved is treated the same way:
 * some location sources (the Android emulator's `geo fix`, and devices
 * that stamp a bearing they don't have) send 0 as a placeholder, which
 * would turn a southbound car north and make everything ahead read as
 * behind it (silent). Working it out from the movement costs nothing when
 * the car really is heading due north - the movement says north too.
 */
export function toDriverState(sample: RawLocationSample, previous: DriverState | null): DriverState {
  const position: GeoPoint = { latitude: sample.latitude, longitude: sample.longitude };
  const speedKmh = Math.max(0, (sample.speed ?? 0) * METERS_PER_SECOND_TO_KMH);

  let headingDeg = sample.heading;
  let headingReliable = true;
  const movedSincePrevious =
    previous !== null &&
    (position.latitude !== previous.position.latitude || position.longitude !== previous.position.longitude);
  // A GPS course that contradicts where the car actually went (more than
  // 90 degrees off a clear move at speed) is a glitch - the emulator sends
  // ~north whatever the direction, and real receivers spike occasionally.
  // Trusting it turns everything ahead into "behind" (silent).
  const movedClearly =
    previous !== null &&
    speedKmh >= COURSE_CHECK_MIN_SPEED_KMH &&
    haversineDistance(previous.position, position) >= COURSE_CHECK_MIN_MOVE_M;
  const contradictsMovement =
    headingDeg !== null &&
    headingDeg >= 0 &&
    movedClearly &&
    bearingDifference(headingDeg, bearingBetween(previous.position, position)) > COURSE_CHECK_MAX_DIFF_DEG;
  if (contradictsMovement) {
    headingDeg = bearingBetween(previous!.position, position);
  } else if (headingDeg === null || headingDeg < 0 || (headingDeg === 0 && movedSincePrevious)) {
    if (previous) {
      const moved = position.latitude !== previous.position.latitude ||
        position.longitude !== previous.position.longitude;
      headingDeg = moved ? bearingBetween(previous.position, position) : previous.headingDeg;
      headingReliable = moved || previous.headingReliable !== false;
    } else {
      // No course and nothing to derive one from: 0 is a placeholder, not
      // "north". Flagged so road matching never calls anything "ahead" off
      // it (case E in road/__tests__/aheadCases.test.ts).
      headingDeg = 0;
      headingReliable = false;
    }
  }

  return { position, headingDeg, speedKmh, headingReliable };
}
