import { AppState, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { useHandoffStore } from '../store/useHandoffStore';
import { refreshRideOverlay } from '../trip/tripRuntime';
import { presentOverlay, setOverlayPresenter } from './overlayPresenter';
import { GREETING, GREETING_MS, type RideOverlayState } from './rideOverlayContent';
import { nativeDelay } from '../speech/nativeDelay';
import { handleStripAction, stripActionOpensGoogle } from '../reroute/rerouteRuntime';

interface NativeRideOverlay {
  canDrawOverlaysAsync(): Promise<boolean>;
  openOverlaySettings(): void;
  /** stateJson: RideOverlayState as JSON. */
  show(stateJson: string): void;
  hide(): void;
  /** Stage 5: start Shotgun's own activity (false = couldn't). */
  bringToFront(): boolean;
  /** Stage 5: a strip button pressed ('primary' / 'secondary'). */
  addListener(event: 'onAction', listener: (payload: { action: string }) => void): { remove(): void };
}

/** Android only - iOS allows no overlays (it gets banners + Live Activity). */
const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeRideOverlay>('RideOverlay') : null;

let current: RideOverlayState | null = null;
/** Whether the strip is actually on screen (permission granted and shown). */
let stripShowing = false;

export function isRideStripShowing(): boolean {
  return stripShowing;
}

/** Over the nav app only: hidden whenever Shotgun itself is on screen. */
function sync(): void {
  if (!native) return;
  if (current && AppState.currentState !== 'active') {
    native.show(JSON.stringify(current));
    void native.canDrawOverlaysAsync().then((granted) => {
      stripShowing = granted && current !== null;
    });
  } else {
    stripShowing = false;
    native.hide();
  }
}

export function overlaySupported(): boolean {
  return native !== null;
}

export async function overlayPermissionGranted(): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.canDrawOverlaysAsync();
  } catch {
    return false;
  }
}

export function openOverlaySettings(): void {
  console.log('[overlay] opening Display over other apps settings');
  native?.openOverlaySettings();
}

/** How long Shotgun stays in front before reopening the nav app. */
export const FRONT_HOLD_MS = 800;
const FRONT_WAIT_MS = 3_000;

/**
 * Google Maps asks "Exit navigation?" when it gets a new route while its
 * navigation is on screen. Owner's idea (6 Dec 2026): come to the front
 * first, then hand the route over from Shotgun. If Shotgun can't come
 * forward in time, the route is sent anyway (the strip says to tap Yes).
 */
async function viaShotgun(run: () => void): Promise<void> {
  if (!native) return run();
  if (AppState.currentState !== 'active' && native.bringToFront()) {
    const active = await new Promise<boolean>((resolve) => {
      const subscription = AppState.addEventListener('change', (state) => {
        if (state !== 'active') return;
        subscription.remove();
        resolve(true);
      });
      void nativeDelay(FRONT_WAIT_MS).then(() => {
        subscription.remove();
        resolve(AppState.currentState === 'active');
      });
    });
    console.log(`[reroute] Shotgun ${active ? 'in front' : 'did not come forward'} before reopening Google Maps`);
    if (active) await nativeDelay(FRONT_HOLD_MS);
  }
  run();
}

if (native) {
  setOverlayPresenter((state) => {
    if ((current === null) !== (state === null)) console.log(`[overlay] ${state ? 'riding - strip on' : 'ride over - strip off'}`);
    current = state;
    sync();
    // The greeting hands over to the next alert after GREETING_MS even if
    // no new fix arrives (stopped at lights). Native timer: JS timers stall
    // with the screen off.
    if (state?.title === GREETING) void nativeDelay(GREETING_MS + 500).then(refreshRideOverlay);
  });
  AppState.addEventListener('change', sync);
  // Stage 5: Reroute / Keep going, Carry on / Done on the strip. "Display
  // over other apps" lets Shotgun open the nav app from the background.
  native.addListener('onAction', ({ action }) => {
    console.log(`[reroute] strip button ${action}`);
    if (action !== 'primary' && action !== 'secondary' && action !== 'manual') return;
    if (stripActionOpensGoogle(action)) void viaShotgun(() => handleStripAction(action));
    else handleStripAction(action);
  });
  // End / cancel / arrival: drop the strip at once, not on the next fix.
  useHandoffStore.subscribe((state, previous) => {
    if (state.status !== 'riding') presentOverlay(null);
    else if (previous.status !== 'riding') refreshRideOverlay();
  });
}
