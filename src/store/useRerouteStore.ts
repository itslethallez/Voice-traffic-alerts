import { create } from 'zustand';
import type { GeoPoint } from '../geo/types';
import type { NavAppId } from '../handoff/navApps';
import type { Detour } from '../reroute/planDetour';
import type { RerouteReason } from '../reroute/rerouteRules';

/** Stage 5: Shotgun offering to send the driver around one alert. */
export interface RerouteOffer {
  alertId: string;
  reason: RerouteReason;
  street: string | null;
  alertPoint: GeoPoint;
  detour: Detour;
  offeredAtMs: number;
}

/**
 * The driver took a detour. Google Maps carries the via point itself;
 * Waze and Apple Maps were sent to the via point, so at 'past-via' the
 * driver taps "Carry on" to send them on to the real destination.
 */
export interface RerouteLeg {
  app: NavAppId;
  reason: RerouteReason;
  via: GeoPoint;
  polyline: GeoPoint[];
  phase: 'to-via' | 'past-via';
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
