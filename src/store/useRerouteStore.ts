import { create } from 'zustand';
import type { GeoPoint } from '../geo/types';
import type { Detour } from '../reroute/planDetour';
import type { CoachPlan } from '../reroute/detourCoach';
import type { RerouteReason } from '../reroute/rerouteRules';

/** Stage 5: Shotgun offering to talk the driver around one alert. */
export interface RerouteOffer {
  alertId: string;
  reason: RerouteReason;
  street: string | null;
  alertPoint: GeoPoint;
  detour: Detour;
  offeredAtMs: number;
}

/**
 * Shotgun is coaching the driver around a detour by voice (detourCoach.ts)
 * while their own nav app stays in front. `reason` is null for the driver's
 * own Reroute (a different way past the stretch ahead, no alert involved).
 */
export interface RerouteLeg {
  reason: RerouteReason | null;
  coach: CoachPlan;
  /** The next turn, for the strip and the card. */
  next: { instruction: string; meters: number } | null;
}

interface RerouteState {
  offer: RerouteOffer | null;
  leg: RerouteLeg | null;
  setOffer: (offer: RerouteOffer | null) => void;
  setLeg: (leg: RerouteLeg | null) => void;
  reset: () => void;
}

export const useRerouteStore = create<RerouteState>((set) => ({
  offer: null,
  leg: null,
  setOffer: (offer) => set({ offer }),
  setLeg: (leg) => set({ leg }),
  reset: () => set({ offer: null, leg: null }),
}));
