import { create } from 'zustand';
import type { GeoPoint } from '../geo/types';
import type { NavAppId } from '../handoff/navApps';

export interface HandoffDestination {
  label: string;
  point: GeoPoint;
  /** "Adelaide 5006, Australia" - lets a nav app resolve the named place
   * rather than whatever business sits nearest the coordinates. */
  address?: string | null;
}

export interface HandoffRoute {
  polyline: GeoPoint[];
  distanceMeters: number;
  durationSeconds: number;
  /** The road the route spends longest on ("via Main North Rd"), if named. */
  via: string | null;
}

/** What Shotgun already knows about along the route. Informational only -
 * never a reason to offer another route (CLAUDE.md road-awareness rule). */
export interface OnRouteCounts {
  cameras: number;
  police: number;
  hazards: number;
}

/**
 * Stage 4 destination handoff.
 * idle -> planning -> ready (sheet shows "Drive with") -> riding (the nav
 * app has the turn-by-turn; Shotgun keeps alerting) -> idle on End or
 * arrival. `error` keeps the destination so the driver can still hand off
 * without the route summary.
 */
export type HandoffStatus = 'idle' | 'planning' | 'ready' | 'error' | 'riding';

interface HandoffState {
  status: HandoffStatus;
  destination: HandoffDestination | null;
  route: HandoffRoute | null;
  onRoute: OnRouteCounts | null;
  error: string | null;
  /** The app the driver handed off to while riding. */
  app: NavAppId | null;
  startPlanning: (destination: HandoffDestination) => void;
  setReady: (route: HandoffRoute, onRoute: OnRouteCounts) => void;
  setError: (message: string) => void;
  startRiding: (app: NavAppId) => void;
  /** Stage 5: the driver left Shotgun's route and it was re-planned from
   * where they are - "on your route" tags and the strip use it from here. */
  setRoutePolyline: (polyline: GeoPoint[], durationSeconds: number, distanceMeters: number) => void;
  end: () => void;
}

const IDLE = {
  status: 'idle' as const,
  destination: null,
  route: null,
  onRoute: null,
  error: null,
  app: null,
};

export const useHandoffStore = create<HandoffState>((set) => ({
  ...IDLE,
  startPlanning: (destination) => set({ ...IDLE, status: 'planning', destination }),
  setReady: (route, onRoute) => set({ status: 'ready', route, onRoute, error: null }),
  setError: (message) => set({ status: 'error', error: message }),
  startRiding: (app) => set({ status: 'riding', app }),
  setRoutePolyline: (polyline, durationSeconds, distanceMeters) =>
    set((state) => ({
      route: state.route
        ? { ...state.route, polyline, durationSeconds, distanceMeters }
        : { polyline, durationSeconds, distanceMeters, via: null },
    })),
  end: () => set(IDLE),
}));
