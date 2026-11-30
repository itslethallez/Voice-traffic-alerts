import type { WazeAlert } from '../api/waze/types';
import { wazeTypeToAlertFilter, type AlertFilterCategory } from '../store/settingsDefaults';
import { ROADKILL_ALERTS_ENABLED } from '../config/featureFlags';

/**
 * Stage 5: which alerts Shotgun may offer to send the driver around
 * (design spec board 5: "Reroute is offered for crashes, closures, floods,
 * fires and animals. Never for police or cameras.").
 *
 * The police / camera exclusion is the CLAUDE.md road-awareness rule:
 * Shotgun never *suggests* a reroute because of police or cameras. It is
 * checked first and unconditionally, so no other rule can let one through.
 * The driver's own Reroute button (rerouteRuntime.manualReroute) is
 * separate and never looks at what is ahead.
 */
export const NEVER_OFFERED: ReadonlySet<AlertFilterCategory> = new Set(['police', 'mobile_camera', 'fixed_camera']);

/** What a reroute offer is about - picks the wording. */
export type RerouteReason = 'crash' | 'closure' | 'flood' | 'fire' | 'animal';

const HAZARD_REASON: { pattern: RegExp; reason: RerouteReason }[] = [
  { pattern: /FLOOD/i, reason: 'flood' },
  { pattern: /FIRE/i, reason: 'fire' },
  { pattern: /ANIMAL|ROADKILL|KANGAROO|LIVESTOCK/i, reason: 'animal' },
];

/** null = not something Shotgun offers to go around. */
export function rerouteReasonFor(alert: Pick<WazeAlert, 'type' | 'subtype'>): RerouteReason | null {
  const category = wazeTypeToAlertFilter(alert.type);
  if (category === null || NEVER_OFFERED.has(category)) return null;
  switch (category) {
    case 'accident':
      return 'crash';
    case 'closure':
      return 'closure';
    case 'roadkill':
      return ROADKILL_ALERTS_ENABLED ? 'animal' : null;
    case 'hazard': {
      // Only the hazards the spec names - a pothole or an object on the
      // road is not worth a detour.
      const subtype = alert.subtype ?? '';
      const match = HAZARD_REASON.find(({ pattern }) => pattern.test(subtype));
      if (match?.reason === 'animal' && !ROADKILL_ALERTS_ENABLED) return null;
      return match?.reason ?? null;
    }
    default:
      // Traffic jams: the nav app already routes on traffic.
      return null;
  }
}

/** Offer only while there is still room to turn off before it... */
export const OFFER_MIN_AHEAD_M = 800;
/** ...and not so far out that it may have cleared by the time you get there. */
export const OFFER_MAX_AHEAD_M = 5_000;
/** Stricter than the 300 m "on your route" tag: a detour is only worth
 * offering for something on the road you'll actually drive. */
export const OFFER_CORRIDOR_M = 75;
/** A detour that adds more than this is not offered. */
export const MAX_ADDED_SECONDS = 20 * 60;
