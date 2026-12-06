import type { MapboxRouteStep } from '../api/mapbox/types';
import { projectAlong } from '../geo/alongRoute';
import { haversineDistance } from '../geo/distance';
import type { GeoPoint } from '../geo/types';
import { computeStepProgress } from '../navigation/stepProgress';
import {
  MANEUVER_CHECKPOINTS_M,
  selectManeuverAnnouncement,
  type ManeuverCheckpoint,
} from '../navigation/selectManeuverAnnouncement';
import { formatManeuverInstruction } from '../speech/formatManeuverInstruction';

/**
 * Stage 5 detour coaching (owner decision 6 Dec 2026): Shotgun never sends
 * a route to the driver's nav app - every way of doing that made Google
 * Maps ask "Exit navigation?". Instead Shotgun talks the driver around the
 * alert, turn by turn, by voice (and on the strip), while their own nav app
 * stays in front. Once they are back on their original route past the
 * alert, coaching ends and the nav app carries on by itself (it reroutes
 * from wherever the driver is; it may say "turn around" on the way).
 *
 * Plain TypeScript, no state of its own: rerouteRuntime holds the plan and
 * the progress and calls coachUpdate on every fix.
 */

/** A detour point this close to the original route counts as back on it. */
export const REJOIN_ON_ROUTE_M = 30;
/** Within this of the rejoin point = back on the route; coaching ends. */
export const BACK_ON_ROUTE_M = 60;

export interface CoachPlan {
  /** The detour's own steps up to the rejoin point, then a final "arrive"
   * step at the rejoin point. */
  steps: MapboxRouteStep[];
  /** Where the detour meets the original route again, past the alert. */
  rejoin: GeoPoint;
  /** The detour's geometry from its start to the rejoin point. */
  polyline: GeoPoint[];
}

export interface CoachProgress {
  stepIndex: number;
  fired: Map<number, Set<ManeuverCheckpoint>>;
}

export interface CoachUpdate {
  /** Say this now (null = nothing new). */
  speech: string | null;
  /** Back on the original route: coaching is over. */
  done: boolean;
  /** For the strip / card: the next turn and how far it is. */
  next: { instruction: string; meters: number } | null;
}

export function newCoachProgress(): CoachProgress {
  return { stepIndex: 0, fired: new Map() };
}

/**
 * The first point on the detour, past the alert, where it is back on the
 * original route. null when it never comes back before the end (then there
 * is no "back on your route" moment to coach to).
 */
export function pickRejoin(
  detour: readonly GeoPoint[],
  normal: readonly GeoPoint[],
  alert: GeoPoint,
  pastAlertM: number
): { point: GeoPoint; index: number } | null {
  if (detour.length < 2 || normal.length < 2) return null;
  const alertAlong = projectAlong(alert, normal).alongMeters;
  let leftRoute = false;
  for (let index = 0; index < detour.length; index++) {
    const p = projectAlong(detour[index], normal);
    if (p.offRouteMeters > REJOIN_ON_ROUTE_M) {
      leftRoute = true;
      continue;
    }
    if (leftRoute && p.alongMeters >= alertAlong + pastAlertM) return { point: detour[index], index };
  }
  return null;
}

function arriveStep(rejoin: GeoPoint): MapboxRouteStep {
  const location: [number, number] = [rejoin.longitude, rejoin.latitude];
  return {
    maneuver: { instruction: "You're back on your route", type: 'arrive', location },
    distance: 0,
    duration: 0,
    name: '',
    geometry: { type: 'LineString', coordinates: [location, location] },
  };
}

/** The detour's steps that start before the rejoin point, plus an
 * "arrive" step there. A detour with no steps (Mapbox sent none) still
 * gets a start and an end, so the driver hears when they're back. */
export function buildCoachPlan(
  detour: readonly GeoPoint[],
  steps: readonly MapboxRouteStep[],
  rejoin: { point: GeoPoint; index: number }
): CoachPlan {
  const polyline = detour.slice(0, rejoin.index + 1);
  const rejoinAlong = projectAlong(rejoin.point, polyline).alongMeters;
  const kept = steps.filter((step) => {
    const at = { latitude: step.maneuver.location[1], longitude: step.maneuver.location[0] };
    const p = projectAlong(at, polyline);
    return p.offRouteMeters <= REJOIN_ON_ROUTE_M && p.alongMeters < rejoinAlong - REJOIN_ON_ROUTE_M;
  });
  if (kept.length === 0) {
    const start = polyline[0];
    kept.push({
      maneuver: { instruction: 'Follow the detour', type: 'depart', location: [start.longitude, start.latitude] },
      distance: rejoinAlong,
      duration: 0,
      name: '',
      geometry: { type: 'LineString', coordinates: polyline.map((p) => [p.longitude, p.latitude]) },
    });
  }
  return { steps: [...kept, arriveStep(rejoin.point)], rejoin: rejoin.point, polyline };
}

function nextOf(plan: CoachPlan, stepIndex: number, meters: number): CoachUpdate['next'] {
  const step = plan.steps[stepIndex + 1];
  return step ? { instruction: step.maneuver.instruction, meters } : null;
}

/** Marks every checkpoint the driver is already inside, so the first
 * instruction (spoken when coaching starts) isn't repeated straight away. */
function markReached(progress: CoachProgress, stepIndex: number, meters: number): void {
  const fired = progress.fired.get(stepIndex) ?? new Set<ManeuverCheckpoint>();
  for (const checkpoint of MANEUVER_CHECKPOINTS_M) if (meters <= checkpoint) fired.add(checkpoint);
  progress.fired.set(stepIndex, fired);
}

/** Call on every fix while coaching. Mutates `progress`. */
export function coachUpdate(plan: CoachPlan, progress: CoachProgress, position: GeoPoint): CoachUpdate {
  if (haversineDistance(position, plan.rejoin) <= BACK_ON_ROUTE_M) return { speech: null, done: true, next: null };
  const p = computeStepProgress(position, plan.steps, progress.stepIndex, null);
  progress.stepIndex = p.currentStepIndex;
  if (p.hasArrived) return { speech: null, done: true, next: null };
  const lastTurn = progress.stepIndex + 1 >= plan.steps.length - 1;
  if (lastTurn) {
    // Only "back on your route" is left - said by the caller when done.
    return { speech: null, done: false, next: nextOf(plan, progress.stepIndex, p.distanceToNextManeuverM) };
  }
  const due = selectManeuverAnnouncement({
    distanceToNextManeuverM: p.distanceToNextManeuverM,
    stepIndex: progress.stepIndex,
    firedCheckpoints: progress.fired,
  });
  let speech: string | null = null;
  if (due) {
    markReached(progress, progress.stepIndex, p.distanceToNextManeuverM);
    speech = formatManeuverInstruction(plan.steps[progress.stepIndex + 1].maneuver, p.distanceToNextManeuverM);
  }
  return { speech, done: false, next: nextOf(plan, progress.stepIndex, p.distanceToNextManeuverM) };
}

/** The first thing said when coaching starts: the next turn, whatever its
 * distance, and the checkpoints already inside are marked as said. */
export function coachStart(plan: CoachPlan, progress: CoachProgress, position: GeoPoint): { firstTurn: string | null; next: CoachUpdate['next'] } {
  const p = computeStepProgress(position, plan.steps, 0, null);
  progress.stepIndex = p.currentStepIndex;
  const step = plan.steps[progress.stepIndex + 1];
  if (!step || progress.stepIndex + 1 >= plan.steps.length - 1) {
    return { firstTurn: null, next: nextOf(plan, progress.stepIndex, p.distanceToNextManeuverM) };
  }
  markReached(progress, progress.stepIndex, p.distanceToNextManeuverM);
  return {
    firstTurn: formatManeuverInstruction(step.maneuver, p.distanceToNextManeuverM),
    next: nextOf(plan, progress.stepIndex, p.distanceToNextManeuverM),
  };
}
