import type { RideOverlayState } from './rideOverlayContent';

/**
 * Plain hook between the trip runtime and the native strip (same pattern as
 * banner/bannerPresenter.ts): the runtime and its tests never import React
 * Native; nativeRideOverlay.ts plugs in from index.ts. null = no strip.
 */
export type OverlayPresenter = (state: RideOverlayState | null) => void;

let presenter: OverlayPresenter | null = null;
let last: string | null = null;

export function setOverlayPresenter(next: OverlayPresenter | null): void {
  presenter = next;
  last = null;
}

/** Only passes changes on - called on every fix. */
export function presentOverlay(state: RideOverlayState | null): void {
  const key = state ? JSON.stringify(state) : null;
  if (key === last) return;
  last = key;
  if (!presenter) return;
  try {
    presenter(state);
  } catch (error) {
    console.warn('[overlay] presenter threw', error);
  }
}
