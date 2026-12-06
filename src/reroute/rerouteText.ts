import type { RerouteReason } from './rerouteRules';

/**
 * Stage 5 wording. "Tap", not "Say": voice control comes later (owner
 * decision 30 Nov 2026) - the mockup's "Say 'reroute'" would promise
 * something that doesn't work yet.
 */
const NOUN: Record<RerouteReason, string> = {
  crash: 'crash',
  closure: 'road closure',
  flood: 'flooding',
  fire: 'fire',
  animal: 'animal on the road',
};

const TITLE: Record<RerouteReason, string> = {
  crash: 'Crash',
  closure: 'Road closed',
  flood: 'Flooding',
  fire: 'Fire',
  animal: 'Animal on road',
};

export function rerouteNoun(reason: RerouteReason): string {
  return NOUN[reason];
}

export function rerouteTitle(reason: RerouteReason): string {
  return TITLE[reason];
}

function minutes(addedSeconds: number): number {
  return Math.max(1, Math.round(addedSeconds / 60));
}

/** "Adds about 3 min" (card, banner). */
export function addedLabel(addedSeconds: number): string {
  if (addedSeconds < 30) return 'About the same time';
  const m = minutes(addedSeconds);
  return `Adds about ${m} min`;
}

function addedSpoken(addedSeconds: number): string {
  if (addedSeconds < 30) return "It's about the same time.";
  const m = minutes(addedSeconds);
  return m === 1 ? 'Adds about a minute.' : `Adds about ${m} minutes.`;
}

function article(reason: RerouteReason): string {
  return reason === 'flood' ? '' : reason === 'animal' ? 'an ' : 'a ';
}

/** The offer, spoken once. Says "on your route", not "ahead on [road]":
 * the route is the nav app's, and the road wording rules belong to the
 * alert's own announcement. */
export function offerSpoken(reason: RerouteReason, street: string | null, addedSeconds: number): string {
  const what = `${article(reason)}${NOUN[reason]}`;
  const lead = `There's ${what} on your route${street ? `, on ${street}` : ''}.`;
  return `${lead} Tap reroute and I'll talk you around it. ${addedSpoken(addedSeconds)}`;
}

/** "Crash · 2.1 km on your route". */
export function offerTitle(reason: RerouteReason, distanceLabel: string | null): string {
  return distanceLabel ? `${TITLE[reason]} ${distanceLabel} on your route` : `${TITLE[reason]} on your route`;
}

/** The driver left the detour - the alert may still be ahead. Silence
 * must never read as "all clear". */
export function offDetourSpoken(reason: RerouteReason | null): string {
  return reason
    ? `You've left the detour. Follow your nav app. The ${NOUN[reason]} may still be on your route.`
    : "You've left the detour. Follow your nav app.";
}

/** Coaching (detourCoach.ts) starts: what it's for, that the nav app will
 * argue, and the first turn. */
export function coachStartSpoken(reason: RerouteReason | null, firstTurn: string | null): string {
  const lead = reason ? `OK, I'll talk you around the ${NOUN[reason]}.` : "OK, I'll talk you a different way.";
  const warn = 'Your nav app may say to turn around. Follow me until I say you are back on your route.';
  return [lead, warn, firstTurn].filter(Boolean).join(' ');
}

export function backOnRouteSpoken(reason: RerouteReason | null): string {
  return reason
    ? `You're back on your route, past the ${NOUN[reason]}. Your nav app takes it from here.`
    : "You're back on your route. Your nav app takes it from here.";
}

/** Strip / card line while coaching: "Going around the crash". */
export function coachTitle(reason: RerouteReason | null): string {
  return reason ? `Going around the ${NOUN[reason]}` : 'Going a different way';
}

/** The driver's own Reroute found nothing better. */
export function noOtherWaySpoken(): string {
  return "I couldn't find another way from here. Stay with your nav app.";
}
