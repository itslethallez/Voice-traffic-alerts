import { create } from 'zustand';
import type { WazeAlert } from '../api/waze/types';
import type { Detour } from '../reroute/planDetour';
import type { RerouteKind } from '../reroute/rerouteRules';

/**
 * Stage 5: the one reroute offer in play during a handed-off ride.
 * idle -> planning (Directions calls out) -> offered (voice, banner, strip
 * buttons, in-app card) -> accepted / declined / expired -> idle.
 * One offer per alert per ride: `considered` remembers every alert that
 * was looked at, offered or not, so nothing is asked twice.
 */
export interface RerouteOffer {
  alert: WazeAlert;
  kind: RerouteKind;
  /** Spoken / shown street, already cleaned up; null if unnamed. */
  street: string | null;
  detour: Detour;
  offeredAtMs: number;
}

interface RerouteState {
  planning: boolean;
  offer: RerouteOffer | null;
  considered: ReadonlySet<string>;
  /** One line for the voice to say on the next pass (offer or reply). */
  pendingSpeech: string | null;
  startPlanning: (alertId: string) => void;
  planningFailed: () => void;
  setOffer: (offer: RerouteOffer, speech: string) => void;
  clearOffer: (speech?: string | null) => void;
  takeSpeech: () => string | null;
  reset: () => void;
}

const EMPTY = { planning: false, offer: null, considered: new Set<string>(), pendingSpeech: null };

export const useRerouteStore = create<RerouteState>((set, get) => ({
  ...EMPTY,
  startPlanning: (alertId) => set({ planning: true, considered: new Set([...get().considered, alertId]) }),
  planningFailed: () => set({ planning: false }),
  setOffer: (offer, speech) => set({ planning: false, offer, pendingSpeech: speech }),
  clearOffer: (speech = null) => set({ offer: null, pendingSpeech: speech }),
  takeSpeech: () => {
    const speech = get().pendingSpeech;
    if (speech !== null) set({ pendingSpeech: null });
    return speech;
  },
  reset: () => set({ ...EMPTY, considered: new Set<string>() }),
}));
