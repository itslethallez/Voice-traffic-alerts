import { NAV_APP_LABELS, type NavAppId } from '../handoff/navApps';
import type { RerouteKind } from './rerouteRules';

/**
 * Stage 5 copy. A mate in the passenger seat (design spec): short, plain,
 * and honest about what the nav app will and won't do.
 */
const NOUN: Record<RerouteKind, string> = {
  crash: 'crash',
  closure: 'closure',
  flood: 'flooding',
  fire: 'fire',
  animal: 'animal on the road',
};

/** Within this of the normal route's time it's "about the same". */
const SAME_TIME_S = 90;

function minutes(seconds: number): number {
  return Math.max(1, Math.round(Math.abs(seconds) / 60));
}

/** Spoken: "it adds about 3 minutes" / "it's about the same time". */
export function spokenTimeCost(extraSeconds: number): string {
  if (Math.abs(extraSeconds) < SAME_TIME_S) return "it's about the same time";
  const n = minutes(extraSeconds);
  const amount = n === 1 ? 'a minute' : `${n} minutes`;
  return extraSeconds > 0 ? `it adds about ${amount}` : `it's about ${amount} quicker`;
}

/** Written: "adds about 3 min" / "about the same time" / "2 min quicker". */
export function shortTimeCost(extraSeconds: number): string {
  if (Math.abs(extraSeconds) < SAME_TIME_S) return 'about the same time';
  const n = minutes(extraSeconds);
  return extraSeconds > 0 ? `adds about ${n} min` : `about ${n} min quicker`;
}

export function offerSpeech(kind: RerouteKind, street: string | null, extraSeconds: number): string {
  const where = street ? ` on ${street}` : ' ahead';
  return `There's a way around the ${NOUN[kind]}${where}. Tap Reroute on Shotgun's banner - ${spokenTimeCost(extraSeconds)}.`;
}

/** After Reroute: Google Maps takes Shotgun's detour; Waze and Apple Maps
 * only reopen to the destination, and the driver is told so. */
export function acceptedSpeech(app: NavAppId, viaSent: boolean): string {
  if (viaSent) return 'Okay, sending you around it.';
  return `Okay, I've reopened ${NAV_APP_LABELS[app]}. It picks its own way, so check it goes around - I'll keep watching the road.`;
}

export function rerouteFailedSpeech(app: NavAppId): string {
  return `I couldn't open ${NAV_APP_LABELS[app]}. Keep going on your route for now.`;
}

/** The in-app card's hint line, honest about nav apps that take no stop. */
export function cardHint(app: NavAppId | null, viaSupported: boolean, extraSeconds: number): string {
  const cost = shortTimeCost(extraSeconds);
  const line = `Go around it - ${cost}.`;
  return app && !viaSupported ? `${line} ${NAV_APP_LABELS[app]} picks its own way.` : line;
}
