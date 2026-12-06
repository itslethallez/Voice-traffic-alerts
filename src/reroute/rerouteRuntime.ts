import type { WazeAlert } from '../api/waze/types';
import { haversineDistance } from '../geo/distance';
import { pointAlong, projectAlong } from '../geo/alongRoute';
import { formatMeters, type RideOverlayReroute } from '../overlay/rideOverlayContent';
import { colors } from '../theme/tokens';
import { LOG_ROUTES_FOR_SIM } from '../config/featureFlags';
import { encodePolyline } from '../dev/rideSimulation';
import type { GeoPoint } from '../geo/types';
import { useHandoffStore, type HandoffDestination } from '../store/useHandoffStore';
import { useRerouteStore, type RerouteOffer } from '../store/useRerouteStore';
import { planDetour, type Detour, type DetourResult, type PlanDetourInput } from './planDetour';
import { OFFER_CORRIDOR_M, OFFER_MAX_AHEAD_M, OFFER_MIN_AHEAD_M, rerouteReasonFor, type RerouteReason } from './rerouteRules';
import { coachStart, coachUpdate, newCoachProgress, type CoachProgress } from './detourCoach';
import {
  addedLabel,
  backOnRouteSpoken,
  coachStartSpoken,
  coachTitle,
  noOtherWaySpoken,
  offDetourSpoken,
  offerSpoken,
  offerTitle,
  rerouteNoun,
  rerouteTitle,
} from './rerouteText';

/**
 * Stage 5 reroute ([reroute] log tag). Runs on every driver fix while a
 * handed-off ride is under way - screen on or off - from tripRuntime.
 *
 * - Offer: the nearest crash / closure / flood / fire / animal on the ride's
 *   route, 0.8-5 km ahead, once per alert, only if a detour that really
 *   misses it exists. Never police or cameras (rerouteRules.NEVER_OFFERED).
 * - Accept: Shotgun talks the driver around it, turn by turn, by voice and
 *   on the strip (detourCoach.ts), until they are back on their route past
 *   it. Nothing is sent to the nav app, which stays in front and reroutes
 *   itself (owner decision 6 Dec 2026: a new route always made Google Maps
 *   ask "Exit navigation?", and drivers keep their own nav app).
 * - The driver's own Reroute button (manualReroute) is always there while
 *   riding and never looks at what is ahead: it coaches a different way
 *   past the stretch of road just ahead.
 *
 * Plain TypeScript: actionable notifications come through RerouteHost,
 * installed by nativeReroute.ts at startup.
 */
export type RerouteSource = 'card' | 'notification' | 'strip';

export interface RerouteNotice {
  title: string;
  body: string | null;
}

export interface RerouteHost {
  /** Actionable "Reroute / Keep going" notification (skipped on screen). */
  showOffer(notice: RerouteNotice): void;
  /** Plain banner - a disclosure, no buttons. */
  showNotice(notice: RerouteNotice): void;
  clear(): void;
  /** Speak the pending line now and redraw the strip, instead of waiting
   * for the next GPS fix (a button press must answer straight away). */
  flush(): void;
}

const NO_HOST: RerouteHost = {
  showOffer: () => undefined,
  showNotice: () => undefined,
  clear: () => undefined,
  flush: () => undefined,
};

type Planner = (input: PlanDetourInput) => Promise<DetourResult>;

let host: RerouteHost = NO_HOST;
let planner: Planner = (input) => planDetour(input);

export function setRerouteHost(next: RerouteHost | null): void {
  host = next ?? NO_HOST;
}

/** Tests only. */
export function setReroutePlanner(next: Planner | null): void {
  planner = next ?? ((input) => planDetour(input));
}

/** Further than this from the detour for OFF_DETOUR_FIXES fixes in a row = left it. */
export const OFF_DETOUR_M = 150;
export const OFF_DETOUR_FIXES = 4;
/** An offer this close to the alert is too late to act on - withdrawn. */
export const OFFER_WITHDRAW_M = OFFER_MIN_AHEAD_M / 2;
/** The feed's alert list shifts between polls (ids can change, an alert
 * can drop out for one poll) - an offer is only withdrawn as "no longer
 * reported" after this many fixes in a row without it. */
export const MISSING_FIXES_TO_WITHDRAW = 5;
/** The same kind of alert this close counts as the same one. */
const SAME_ALERT_M = 150;
/** Speech queued this long ago (muted, or a busy pass) is dropped, not said late. */
const SPEECH_MAX_AGE_MS = 60_000;

const handled = new Set<string>();
let planning = false;
let rideDestination: HandoffDestination | null = null;
let lastPosition: GeoPoint | null = null;
let offDetourFixes = 0;
let offerMissingFixes = 0;
let pendingSpeech: { text: string; atMs: number } | null = null;
/** "Left the detour" on the strip: the banner is skipped while the strip
 * shows, so the strip must say it, or it would be voice-only. */
export const NOTICE_ON_STRIP_MS = 60_000;
let stripNotice: { title: string; subtitle: string; accentColor: string; untilMs: number } | null = null;
let coachProgress: CoachProgress = newCoachProgress();
const LOOKING_SPOKEN = 'Looking for another way.';
const NO_LOCATION_SPOKEN = "I don't have your location yet. Try again in a moment.";
const ALREADY_COACHING_SPOKEN = "I'm already talking you around. Tap stop in Shotgun to cancel.";
/** The driver's own Reroute: avoid the road from here to this far ahead. */
export const MANUAL_AVOID_AHEAD_M = 1_000;

export function resetReroute(): void {
  handled.clear();
  planning = false;
  rideDestination = null;
  lastPosition = null;
  offDetourFixes = 0;
  offerMissingFixes = 0;
  pendingSpeech = null;
  stripNotice = null;
  coachProgress = newCoachProgress();
  const store = useRerouteStore.getState();
  if (store.offer || store.leg) host.clear();
  store.reset();
}

/** Called on every fix (tripRuntime.handleDriverUpdate). */
/** `feedLive`: no new offer on a stale or offline feed - the alert may
 * already be gone, and a detour for nothing costs the driver time. */
export function updateReroute(position: GeoPoint, nowMs: number, alerts: readonly WazeAlert[], feedLive = true): void {
  const ride = useHandoffStore.getState();
  if (ride.status !== 'riding' || !ride.destination || !ride.route || ride.route.polyline.length < 2) {
    if (rideDestination !== null || useRerouteStore.getState().offer || useRerouteStore.getState().leg) resetReroute();
    return;
  }
  if (ride.destination !== rideDestination) {
    resetReroute();
    rideDestination = ride.destination;
  }
  lastPosition = position;
  trackLeg(position);
  withdrawStaleOffer(position, alerts);
  if (feedLive) maybeOffer(position, nowMs, alerts);
}

/** What the voice should say next, if anything (spoken by tripRuntime in
 * its serialized pass, so it never talks over an alert). */
export function takeRerouteSpeech(nowMs: number): string | null {
  const pending = pendingSpeech;
  pendingSpeech = null;
  if (!pending || nowMs - pending.atMs > SPEECH_MAX_AGE_MS) return null;
  return pending.text;
}

function say(text: string, nowMs: number): void {
  pendingSpeech = { text, atMs: nowMs };
  host.flush();
}

function aheadOnRoute(point: GeoPoint, position: GeoPoint, route: readonly GeoPoint[]): { ahead: number; off: number } {
  const p = projectAlong(point, route);
  return { ahead: p.alongMeters - projectAlong(position, route).alongMeters, off: p.offRouteMeters };
}

function maybeOffer(position: GeoPoint, nowMs: number, alerts: readonly WazeAlert[]): void {
  const store = useRerouteStore.getState();
  if (store.offer || store.leg || planning) return;
  const ride = useHandoffStore.getState();
  const route = ride.route?.polyline;
  const destination = ride.destination;
  if (!route || !destination) return;

  let best: { alert: WazeAlert; ahead: number } | null = null;
  for (const alert of alerts) {
    if (handled.has(alert.alert_id)) continue;
    if (rerouteReasonFor(alert) === null) continue;
    const at = aheadOnRoute({ latitude: alert.latitude, longitude: alert.longitude }, position, route);
    if (at.off > OFFER_CORRIDOR_M || at.ahead < OFFER_MIN_AHEAD_M || at.ahead > OFFER_MAX_AHEAD_M) continue;
    if (!best || at.ahead < best.ahead) best = { alert, ahead: at.ahead };
  }
  if (!best) return;

  const { alert } = best;
  const reason = rerouteReasonFor(alert);
  if (!reason) return;
  handled.add(alert.alert_id);
  planning = true;
  const alertPoint = { latitude: alert.latitude, longitude: alert.longitude };
  console.log(`[reroute] ${reason} ${Math.round(best.ahead)}m ahead on the route (id=${alert.alert_id}) - looking for a way around`);

  void planner({ origin: position, destination: destination.point, alert: alertPoint, route })
    .catch((): DetourResult => ({ kind: 'none', reason: 'failed' }))
    .then((result) => {
      planning = false;
      // The ride ended or changed while Directions was out.
      if (useHandoffStore.getState().destination !== destination || useHandoffStore.getState().status !== 'riding') return;
      if (result.kind === 'none') {
        console.log(`[reroute] no offer for ${alert.alert_id}: ${result.reason}`);
        return;
      }
      const from = lastPosition ?? position;
      const currentRoute = useHandoffStore.getState().route?.polyline ?? route;
      if (aheadOnRoute(alertPoint, from, currentRoute).ahead < OFFER_WITHDRAW_M) {
        console.log(`[reroute] no offer for ${alert.alert_id}: too close by the time the detour came back`);
        return;
      }
      const street = alert.street?.trim() || null;
      const offer: RerouteOffer = { alertId: alert.alert_id, reason, street, alertPoint, detour: result.detour, offeredAtMs: Date.now() };
      offerMissingFixes = 0;
      useRerouteStore.getState().setOffer(offer);
      say(offerSpoken(reason, street, result.detour.addedSeconds), nowMs);
      host.showOffer({
        title: offerTitle(reason, null),
        body: [street, `${addedLabel(result.detour.addedSeconds)} · Tap Reroute to go around it`].filter(Boolean).join(' · '),
      });
      console.log(
        `[reroute] offered ${reason} id=${alert.alert_id} adds=${Math.round(result.detour.addedSeconds)}s ` +
          `via=${result.detour.via.latitude.toFixed(5)},${result.detour.via.longitude.toFixed(5)}`
      );
    });
}

function withdrawStaleOffer(position: GeoPoint, alerts: readonly WazeAlert[]): void {
  const { offer } = useRerouteStore.getState();
  if (!offer) return;
  const route = useHandoffStore.getState().route?.polyline;
  const stillReported = alerts.some(
    (alert) =>
      alert.alert_id === offer.alertId ||
      (rerouteReasonFor(alert) === offer.reason &&
        haversineDistance({ latitude: alert.latitude, longitude: alert.longitude }, offer.alertPoint) <= SAME_ALERT_M)
  );
  offerMissingFixes = stillReported ? 0 : offerMissingFixes + 1;
  const gone = offerMissingFixes >= MISSING_FIXES_TO_WITHDRAW;
  const tooClose = route ? aheadOnRoute(offer.alertPoint, position, route).ahead < OFFER_WITHDRAW_M : false;
  if (gone || tooClose) {
    offerMissingFixes = 0;
    console.log(`[reroute] offer withdrawn (${gone ? 'no longer reported' : 'too close to act on'})`);
    useRerouteStore.getState().setOffer(null);
    host.clear();
  }
}

function noticeOnStrip(title: string, subtitle: string, accentColor: string): void {
  stripNotice = { title, subtitle, accentColor, untilMs: Date.now() + NOTICE_ON_STRIP_MS };
}

function trackLeg(position: GeoPoint): void {
  const { leg } = useRerouteStore.getState();
  if (!leg) return;
  const update = coachUpdate(leg.coach, coachProgress, position);
  if (update.done) {
    console.log('[reroute] back on the route - coaching over, the nav app carries on');
    offDetourFixes = 0;
    useRerouteStore.getState().setLeg(null);
    const text = backOnRouteSpoken(leg.reason);
    say(text, Date.now());
    noticeOnStrip("You're back on your route", leg.reason ? `Past the ${rerouteNoun(leg.reason)}` : 'Your nav app takes it from here', colors.accent);
    return;
  }
  const off = projectAlong(position, leg.coach.polyline).offRouteMeters;
  offDetourFixes = off > OFF_DETOUR_M ? offDetourFixes + 1 : 0;
  if (offDetourFixes >= OFF_DETOUR_FIXES) {
    console.warn(`[reroute] left the detour (${Math.round(off)}m off for ${offDetourFixes} fixes) - coaching stopped, disclosing`);
    offDetourFixes = 0;
    useRerouteStore.getState().setLeg(null);
    const text = offDetourSpoken(leg.reason);
    say(text, Date.now());
    host.showNotice({ title: text, body: null });
    noticeOnStrip(
      'Left the detour',
      leg.reason ? `The ${rerouteNoun(leg.reason)} may still be on your route` : 'Follow your nav app',
      colors.caution
    );
    return;
  }
  if (update.speech) {
    console.log(`[reroute] coaching: ${update.speech}`);
    say(update.speech, Date.now());
  }
  if (update.next?.instruction !== leg.next?.instruction || Math.abs((update.next?.meters ?? 0) - (leg.next?.meters ?? 0)) >= 10) {
    useRerouteStore.getState().setLeg({ ...leg, next: update.next });
  }
}

/** Starts voice coaching around `detour`. The nav app is left alone. */
function startCoaching(reason: RerouteReason | null, detour: Detour, from: GeoPoint): void {
  coachProgress = newCoachProgress();
  offDetourFixes = 0;
  stripNotice = null;
  const { firstTurn, next } = coachStart(detour.coach, coachProgress, from);
  useHandoffStore.getState().setRoutePolyline(detour.polyline, detour.durationSeconds, detour.distanceMeters);
  useRerouteStore.getState().setOffer(null);
  useRerouteStore.getState().setLeg({ reason, coach: detour.coach, next });
  // Drive-sim builds: scripts/dev/sim_drive.py switches to the detour.
  if (LOG_ROUTES_FOR_SIM) console.log(`[reroute] coaching polyline ${encodePolyline(detour.polyline)}`);
  say(coachStartSpoken(reason, firstTurn), Date.now());
  host.clear();
}

/** Reroute (card, strip or notification button): Shotgun talks the driver
 * around it. Nothing is opened - the nav app stays in front. */
export function acceptReroute(source: RerouteSource): boolean {
  const { offer } = useRerouteStore.getState();
  const ride = useHandoffStore.getState();
  if (!offer || ride.status !== 'riding') return false;
  console.log(`[reroute] accepted (${source}) - coaching around the ${offer.reason}`);
  startCoaching(offer.reason, offer.detour, lastPosition ?? offer.detour.polyline[0]);
  return true;
}

/** Keep going. */
export function declineReroute(source: RerouteSource): void {
  const { offer } = useRerouteStore.getState();
  if (!offer) return;
  console.log(`[reroute] declined (${source}) id=${offer.alertId}`);
  useRerouteStore.getState().setOffer(null);
  host.clear();
}

/** "Stop" while coaching: the driver goes back to following the nav app. */
export function stopCoaching(source: RerouteSource): void {
  const { leg } = useRerouteStore.getState();
  if (!leg) return;
  console.log(`[reroute] coaching stopped by the driver (${source})`);
  useRerouteStore.getState().setLeg(null);
  host.clear();
}

/**
 * The driver's own Reroute button: coaches a different way past the
 * stretch of road just ahead (MANUAL_AVOID_AHEAD_M). Available whatever is
 * ahead or behind (CLAUDE.md) - it never looks at alerts, so it can't be a
 * suggestion about police or cameras.
 */
export async function manualReroute(): Promise<boolean> {
  const ride = useHandoffStore.getState();
  const route = ride.route?.polyline;
  const position = lastPosition;
  const store = useRerouteStore.getState();
  if (ride.status !== 'riding' || !ride.destination || !route || route.length < 2) {
    console.log('[reroute] driver reroute - not riding with a route');
    return false;
  }
  if (!position) {
    console.log('[reroute] driver reroute - no location yet');
    say(NO_LOCATION_SPOKEN, Date.now());
    return false;
  }
  if (planning) {
    console.log('[reroute] driver reroute - already looking');
    return false;
  }
  if (store.leg) {
    console.log('[reroute] driver reroute - already coaching');
    say(ALREADY_COACHING_SPOKEN, Date.now());
    return false;
  }
  const along = projectAlong(position, route).alongMeters;
  const avoid = pointAlong(route, along + MANUAL_AVOID_AHEAD_M);
  const destination = ride.destination;
  planning = true;
  console.log('[reroute] driver reroute - looking for a different way past the road ahead');
  say(LOOKING_SPOKEN, Date.now());
  const result = await planner({ origin: position, destination: destination.point, alert: avoid, route }).catch(
    (): DetourResult => ({ kind: 'none', reason: 'failed' })
  );
  planning = false;
  if (useHandoffStore.getState().destination !== destination || useHandoffStore.getState().status !== 'riding') return false;
  if (result.kind === 'none') {
    console.log(`[reroute] driver reroute - no other way: ${result.reason}`);
    say(noOtherWaySpoken(), Date.now());
    noticeOnStrip('No other way from here', 'Stay with your nav app', colors.caution);
    return false;
  }
  if (store.offer) host.clear();
  console.log('[reroute] driver reroute - coaching a different way');
  startCoaching(null, result.detour, lastPosition ?? position);
  return true;
}

/** The Android strip while an offer waits or Shotgun is coaching. */
export function rerouteStripState(position: GeoPoint | null): RideOverlayReroute | null {
  const { offer, leg } = useRerouteStore.getState();
  if (offer) {
    const route = useHandoffStore.getState().route?.polyline;
    const ahead = position && route ? Math.max(0, aheadOnRoute(offer.alertPoint, position, route).ahead) : null;
    return {
      title: ahead !== null ? `${rerouteTitle(offer.reason)} · ${formatMeters(ahead)}` : rerouteTitle(offer.reason),
      subtitle: `Go around it? ${addedLabel(offer.detour.addedSeconds)}`,
      accentColor: offer.reason === 'animal' ? colors.roadkill : colors.critical,
      effect: offer.reason === 'animal' ? 'animal' : 'hazard',
      flashKey: `${offer.alertId}:offer`,
      primaryLabel: 'Reroute',
      secondaryLabel: 'Keep going',
    };
  }
  if (leg) {
    return {
      title: leg.next ? `${leg.next.instruction} · ${formatMeters(leg.next.meters)}` : 'Going around',
      subtitle: `${coachTitle(leg.reason)} · Follow me, not your nav app`,
      accentColor: colors.accent,
      effect: 'none',
      flashKey: leg.next ? `coach:${leg.next.instruction}` : null,
      primaryLabel: '',
      secondaryLabel: '',
    };
  }
  if (stripNotice && Date.now() < stripNotice.untilMs) {
    return {
      title: stripNotice.title,
      subtitle: stripNotice.subtitle,
      accentColor: stripNotice.accentColor,
      effect: 'none',
      flashKey: null,
      primaryLabel: '',
      secondaryLabel: '',
    };
  }
  stripNotice = null;
  return null;
}

/** A strip button: what it means depends on what the strip is showing.
 * 'manual' is the driver's own Reroute under the bubble. */
export function handleStripAction(action: 'primary' | 'secondary' | 'manual'): void {
  if (action === 'manual') {
    void manualReroute();
    return;
  }
  const { offer } = useRerouteStore.getState();
  if (!offer) return;
  if (action === 'primary') acceptReroute('strip');
  else declineReroute('strip');
}
