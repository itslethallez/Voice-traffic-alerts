import type { WazeAlert } from '../api/waze/types';
import { haversineDistance } from '../geo/distance';
import { projectAlong } from '../geo/alongRoute';
import { formatMeters, type RideOverlayReroute } from '../overlay/rideOverlayContent';
import { colors } from '../theme/tokens';
import type { GeoPoint } from '../geo/types';
import { NAV_APP_LABELS, supportsVia, type NavAppId } from '../handoff/navApps';
import { useHandoffStore, type HandoffDestination } from '../store/useHandoffStore';
import { useRerouteStore, type RerouteOffer } from '../store/useRerouteStore';
import { planDetour, type DetourResult, type PlanDetourInput } from './planDetour';
import { OFFER_CORRIDOR_M, OFFER_MAX_AHEAD_M, OFFER_MIN_AHEAD_M, rerouteReasonFor, type RerouteReason } from './rerouteRules';
import {
  addedLabel,
  carryOnSpoken,
  carryOnTitle,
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
 * - Accept: Google Maps gets the detour's via point as a waypoint; Waze and
 *   Apple Maps are sent to the via point, then "Carry on" sends them on.
 * - The driver's own Reroute button (manualReroute) is always there while
 *   riding and never looks at what is ahead.
 *
 * Plain TypeScript: opening apps and actionable notifications come through
 * RerouteHost, installed by nativeReroute.ts at startup.
 */
export type RerouteSource = 'card' | 'notification' | 'strip';

export interface RerouteNotice {
  title: string;
  body: string | null;
}

export interface RerouteHost {
  openNavApp(app: NavAppId, destination: GeoPoint, placeQuery: string | null, via: GeoPoint | null): Promise<boolean>;
  /** Actionable "Reroute / Keep going" notification (skipped on screen). */
  showOffer(notice: RerouteNotice): void;
  /** Actionable "Carry on" notification for the Waze / Apple second leg. */
  showCarryOn(notice: RerouteNotice): void;
  /** Plain banner - a disclosure, no buttons. */
  showNotice(notice: RerouteNotice): void;
  clear(): void;
}

const NO_HOST: RerouteHost = {
  openNavApp: async () => false,
  showOffer: () => undefined,
  showCarryOn: () => undefined,
  showNotice: () => undefined,
  clear: () => undefined,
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

/** Within this of the via point, the driver is around it. */
export const VIA_REACHED_M = 250;
/** Further than this from the detour for OFF_DETOUR_FIXES fixes in a row = left it. */
/** Lenient: Waze / Apple pick their own way to the via point. */
export const OFF_DETOUR_M = 300;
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
/** Google Maps asks "Exit navigation?" before it takes a new route from
 * another app while it is already navigating, and no link or intent skips
 * that (owner, emulator 6 Dec 2026). So after Shotgun hands Google a new
 * route, the strip and the voice say to tap Yes. */
export const GOOGLE_CONFIRM_MS = 20_000;
export const GOOGLE_CONFIRM_SPOKEN = 'If Google Maps asks, tap Yes to switch route.';
let stripNotice: { title: string; subtitle: string; accentColor: string; untilMs: number } | null = null;

/** After Shotgun opens Google Maps with a new route mid-ride. */
function promptGoogleConfirm(app: NavAppId): void {
  if (app !== 'google') return;
  const now = Date.now();
  stripNotice = {
    title: 'If Google Maps asks, tap Yes',
    subtitle: 'That switches it to the new route',
    accentColor: colors.accent,
    untilMs: now + GOOGLE_CONFIRM_MS,
  };
  say(GOOGLE_CONFIRM_SPOKEN, now);
  console.log('[reroute] Google Maps will ask "Exit navigation?" - told the driver to tap Yes');
}

export function resetReroute(): void {
  handled.clear();
  planning = false;
  rideDestination = null;
  lastPosition = null;
  offDetourFixes = 0;
  offerMissingFixes = 0;
  pendingSpeech = null;
  stripNotice = null;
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

function trackLeg(position: GeoPoint): void {
  const { leg } = useRerouteStore.getState();
  if (!leg || leg.phase !== 'to-via') return;
  const ride = useHandoffStore.getState();
  if (haversineDistance(position, leg.via) <= VIA_REACHED_M) {
    offDetourFixes = 0;
    if (supportsVia(leg.app)) {
      console.log(`[reroute] past the via point - ${leg.app} carries on by itself`);
      useRerouteStore.getState().setLeg(null);
      return;
    }
    const appLabel = NAV_APP_LABELS[leg.app];
    const destinationLabel = ride.destination?.label ?? 'your destination';
    console.log(`[reroute] past the via point - waiting for carry on (${leg.app})`);
    useRerouteStore.getState().setLeg({ ...leg, phase: 'past-via' });
    say(carryOnSpoken(leg.reason, appLabel, destinationLabel), Date.now());
    host.showCarryOn({ title: carryOnTitle(destinationLabel), body: `You're around the ${rerouteNoun(leg.reason)} · Tap to set ${appLabel} going again` });
    return;
  }
  const off = projectAlong(position, leg.polyline).offRouteMeters;
  offDetourFixes = off > OFF_DETOUR_M ? offDetourFixes + 1 : 0;
  if (offDetourFixes >= OFF_DETOUR_FIXES) {
    console.warn(`[reroute] left the detour (${Math.round(off)}m off for ${offDetourFixes} fixes) - disclosing`);
    offDetourFixes = 0;
    useRerouteStore.getState().setLeg(null);
    const text = offDetourSpoken(leg.reason);
    say(text, Date.now());
    host.showNotice({ title: text, body: null });
    stripNotice = {
      title: 'Left the detour',
      subtitle: `The ${rerouteNoun(leg.reason)} may still be on your route`,
      accentColor: colors.caution,
      untilMs: Date.now() + NOTICE_ON_STRIP_MS,
    };
  }
}

function placeQueryFor(destination: HandoffDestination): string {
  return destination.address ? `${destination.label}, ${destination.address}` : destination.label;
}

/** Reroute (card button or notification action). */
export async function acceptReroute(source: RerouteSource): Promise<boolean> {
  const { offer } = useRerouteStore.getState();
  const ride = useHandoffStore.getState();
  if (!offer || !ride.app || !ride.destination || ride.status !== 'riding') return false;
  const app = ride.app;
  const { via, polyline, durationSeconds, distanceMeters } = offer.detour;
  const opened = supportsVia(app)
    ? await host.openNavApp(app, ride.destination.point, placeQueryFor(ride.destination), via)
    : await host.openNavApp(app, via, null, null);
  if (!opened) {
    console.warn(`[reroute] accepted (${source}) but ${app} would not open`);
    return false;
  }
  console.log(`[reroute] accepted (${source}) - ${app} ${supportsVia(app) ? 'with via point' : 'to the via point first'}`);
  useHandoffStore.getState().setRoutePolyline(polyline, durationSeconds, distanceMeters);
  useRerouteStore.getState().setOffer(null);
  useRerouteStore.getState().setLeg({ app, reason: offer.reason, via, polyline, phase: 'to-via' });
  offDetourFixes = 0;
  host.clear();
  promptGoogleConfirm(app);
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

/** Second leg for Waze / Apple Maps: on to the real destination. */
export async function carryOn(source: RerouteSource): Promise<boolean> {
  const { leg } = useRerouteStore.getState();
  const ride = useHandoffStore.getState();
  if (!leg || leg.phase !== 'past-via' || !ride.destination) return false;
  const opened = await host.openNavApp(leg.app, ride.destination.point, placeQueryFor(ride.destination), null);
  if (!opened) {
    console.warn(`[reroute] carry on (${source}) but ${leg.app} would not open`);
    return false;
  }
  console.log(`[reroute] carry on (${source}) - ${leg.app} back to "${ride.destination.label}"`);
  useRerouteStore.getState().setLeg(null);
  host.clear();
  return true;
}

/** "Done" on the carry-on card: the driver sorts the nav app out themselves. */
export function dismissCarryOn(): void {
  const { leg } = useRerouteStore.getState();
  if (!leg || leg.phase !== 'past-via') return;
  console.log('[reroute] carry on dismissed by the driver');
  useRerouteStore.getState().setLeg(null);
  host.clear();
}

/**
 * The driver's own Reroute button: reopens their nav app to the
 * destination so it plans a fresh route from here. Available whatever is
 * ahead or behind (CLAUDE.md) - it never looks at alerts, so it can't be
 * a suggestion about police or cameras.
 */
export async function manualReroute(): Promise<boolean> {
  const ride = useHandoffStore.getState();
  if (ride.status !== 'riding' || !ride.app || !ride.destination) return false;
  const opened = await host.openNavApp(ride.app, ride.destination.point, placeQueryFor(ride.destination), null);
  if (!opened) {
    console.warn(`[reroute] driver reroute - ${ride.app} would not open`);
    return false;
  }
  console.log(`[reroute] driver reroute - ${ride.app} replanning to "${ride.destination.label}"`);
  const store = useRerouteStore.getState();
  if (store.offer || store.leg) host.clear();
  store.reset();
  offDetourFixes = 0;
  promptGoogleConfirm(ride.app);
  return true;
}

/** The Android strip while an offer or carry-on waits: it names the
 * offered alert itself (the strip's own lead may be a different one) and
 * carries the two buttons. */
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
  if (leg?.phase === 'past-via') {
    const destination = useHandoffStore.getState().destination?.label ?? 'your destination';
    return {
      title: carryOnTitle(destination),
      subtitle: `You're around the ${rerouteNoun(leg.reason)}`,
      accentColor: colors.accent,
      effect: 'none',
      flashKey: null,
      primaryLabel: 'Carry on',
      secondaryLabel: 'Done',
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

/** Whether this strip button will hand Google Maps a new route (Shotgun
 * comes to the front first - src/overlay/nativeRideOverlay.ts). */
export function stripActionOpensGoogle(action: 'primary' | 'secondary' | 'manual'): boolean {
  const ride = useHandoffStore.getState();
  if (ride.status !== 'riding' || ride.app !== 'google') return false;
  if (action === 'manual') return true;
  return action === 'primary' && useRerouteStore.getState().offer !== null;
}

/** A strip button: what it means depends on what the strip is showing.
 * 'manual' is the driver's own Reroute under the bubble. */
export function handleStripAction(action: 'primary' | 'secondary' | 'manual'): void {
  if (action === 'manual') {
    void manualReroute();
    return;
  }
  const { offer, leg } = useRerouteStore.getState();
  if (offer) {
    if (action === 'primary') void acceptReroute('strip');
    else declineReroute('strip');
    return;
  }
  if (leg?.phase === 'past-via') {
    if (action === 'primary') void carryOn('strip');
    else dismissCarryOn();
  }
}
