import type { WazeAlert } from '../api/waze/types';
import { dismissBanner, presentBanner } from '../banner/bannerPresenter';
import type { GeoPoint } from '../geo/types';
import { reopenNavApp } from '../handoff/navAppOpener';
import { navAppTakesVia, placeQueryFor } from '../handoff/navApps';
import { projectAlong } from '../overlay/rideOverlayContent';
import { spokenStreet } from '../speech/formatAnnouncement';
import { useHandoffStore } from '../store/useHandoffStore';
import { useRerouteStore } from '../store/useRerouteStore';
import { planDetour } from './planDetour';
import { findRerouteCandidate, KIND_LABEL, rerouteAllowedFor } from './rerouteRules';
import { acceptedSpeech, offerSpeech, rerouteFailedSpeech, shortTimeCost } from './rerouteText';

/**
 * Stage 5 reroute, [reroute] log tag. Runs on every fix of a handed-off
 * ride (tripRuntime.handleDriverUpdate): finds the next crash / closure /
 * flood / fire on the route, plans a way around it, and offers it - voice,
 * banner, strip buttons, in-app card. Tap to accept (owner, 30 Nov 2026:
 * tap first, saying "reroute" later). Never for police or cameras.
 */

/** An unanswered offer is withdrawn after this... */
export const OFFER_TTL_MS = 60_000;
/** ...or once the driver is this close - the turn-off is likely behind. */
export const OFFER_CLOSE_M = 400;

let planGeneration = 0;

export function rerouteOfferBannerTitle(kindLabel: string, aheadMeters: number): string {
  const km = aheadMeters >= 1000 ? `${(aheadMeters / 1000).toFixed(1)} km` : `${Math.round(aheadMeters / 50) * 50} m`;
  return `${kindLabel} ${km} ahead · reroute?`;
}

export function checkReroute(input: {
  driver: GeoPoint | null;
  alerts: readonly WazeAlert[];
  /** Offers only on a live feed: stale data may describe a crash that has
   * already been cleared, and a detour around nothing costs the driver. */
  feedLive: boolean;
  nowMs: number;
}): void {
  const ride = useHandoffStore.getState();
  const store = useRerouteStore.getState();
  if (ride.status !== 'riding' || !ride.route || !ride.destination || !input.driver) {
    if (store.offer || store.planning || store.considered.size > 0) {
      planGeneration++;
      store.reset();
      dismissBanner('reroute');
    }
    return;
  }

  if (store.offer) {
    const offer = store.offer;
    const driverAlong = projectAlong(input.driver, ride.route.polyline).alongMeters;
    const alertAlong = projectAlong(offer.alert, ride.route.polyline).alongMeters;
    const ahead = alertAlong - driverAlong;
    if (input.nowMs - offer.offeredAtMs > OFFER_TTL_MS || ahead < OFFER_CLOSE_M) {
      console.log(`[reroute] offer withdrawn (${ahead < OFFER_CLOSE_M ? 'too close now' : 'no answer'}) ${offer.alert.alert_id}`);
      store.clearOffer();
      dismissBanner('reroute');
    }
    return;
  }
  if (store.planning) return;

  const candidate = findRerouteCandidate({
    driver: input.driver,
    polyline: ride.route.polyline,
    alerts: input.alerts,
    alreadyOffered: store.considered,
  });
  if (!candidate) return;
  if (!input.feedLive) {
    // Asked again once the feed is back (not marked considered).
    return;
  }
  if (!rerouteAllowedFor(candidate.alert)) return; // belt and braces: never police/cameras

  const { alert, kind, aheadMeters } = candidate;
  store.startPlanning(alert.alert_id);
  const generation = ++planGeneration;
  const destination = ride.destination;
  console.log(`[reroute] ${kind} ${Math.round(aheadMeters)}m ahead (${alert.alert_id}) - planning a way around`);
  void planDetour(input.driver, destination.point, alert).then((result) => {
    // Ride ended or changed while Directions was out.
    if (generation !== planGeneration || useHandoffStore.getState().destination !== destination) return;
    if (!result.ok) {
      console.log(`[reroute] no offer for ${alert.alert_id}: ${result.reason}`);
      useRerouteStore.getState().planningFailed();
      return;
    }
    const street = spokenStreet(alert.street);
    const { detour } = result;
    useRerouteStore
      .getState()
      .setOffer({ alert, kind, street, detour, offeredAtMs: Date.now() }, offerSpeech(kind, street, detour.extraSeconds));
    console.log(
      `[reroute] offered ${alert.alert_id}: detour ${Math.round(detour.distanceMeters)}m, ` +
        `${Math.round(detour.extraSeconds)}s vs normal route`
    );
    presentBanner({
      kind: 'reroute',
      title: rerouteOfferBannerTitle(KIND_LABEL[kind], aheadMeters),
      body: `${street ?? 'On your route'} · going around ${shortTimeCost(detour.extraSeconds)}`,
    });
  });
}

export type RerouteAnswerSource = 'strip' | 'banner' | 'app';

/** Reroute tapped: reopen the nav app on the detour (a stop for Google
 * Maps; Waze / Apple Maps reopen to the destination) and follow it. */
export async function acceptReroute(source: RerouteAnswerSource): Promise<boolean> {
  const store = useRerouteStore.getState();
  const ride = useHandoffStore.getState();
  const offer = store.offer;
  if (!offer || ride.status !== 'riding' || !ride.destination || !ride.app || !ride.route) {
    console.log(`[reroute] accept ignored (${source}) - no offer in play`);
    return false;
  }
  const app = ride.app;
  const via = navAppTakesVia(app) ? offer.detour.via : null;
  console.log(`[reroute] accepted from ${source} - reopening ${app}${via ? ' with a detour stop' : ''}`);
  dismissBanner('reroute');
  const opened = await reopenNavApp(app, ride.destination.point, placeQueryFor(ride.destination), via);
  if (!opened) {
    store.clearOffer(rerouteFailedSpeech(app));
    return false;
  }
  // Follow the detour from here: on-route counts, the strip and the next
  // offer all read the ride's route. (Waze / Apple Maps may choose another
  // way; nothing is offered for an alert they route past anyway.)
  useHandoffStore.getState().setRideRoute({
    ...ride.route,
    polyline: offer.detour.polyline,
    distanceMeters: offer.detour.distanceMeters,
    durationSeconds: offer.detour.durationSeconds,
  });
  store.clearOffer(acceptedSpeech(app, via !== null));
  return true;
}

export function declineReroute(source: RerouteAnswerSource): void {
  const store = useRerouteStore.getState();
  if (!store.offer) return;
  console.log(`[reroute] keep going (${source}) ${store.offer.alert.alert_id}`);
  dismissBanner('reroute');
  store.clearOffer();
}
