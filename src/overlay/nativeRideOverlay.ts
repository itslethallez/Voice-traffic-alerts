import { AppState, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { useHandoffStore } from '../store/useHandoffStore';
import { refreshRideOverlay } from '../trip/tripRuntime';
import { presentOverlay, setOverlayPresenter } from './overlayPresenter';
import { GREETING, GREETING_MS, type RideOverlayState } from './rideOverlayContent';
import { nativeDelay } from '../speech/nativeDelay';

interface NativeRideOverlay {
  canDrawOverlaysAsync(): Promise<boolean>;
  openOverlaySettings(): void;
  /** pagesJson: RideOverlayPage[] as JSON - the native side rotates them. */
  show(pagesJson: string, dotColor: string): void;
  hide(): void;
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
    native.show(JSON.stringify(current.pages), current.dotColor);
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

if (native) {
  setOverlayPresenter((state) => {
    if ((current === null) !== (state === null)) console.log(`[overlay] ${state ? 'riding - strip on' : 'ride over - strip off'}`);
    current = state;
    sync();
    // The greeting hands over to the next alert after GREETING_MS even if
    // no new fix arrives (stopped at lights). Native timer: JS timers stall
    // with the screen off.
    if (state?.pages[0]?.title === GREETING) void nativeDelay(GREETING_MS + 500).then(refreshRideOverlay);
  });
  AppState.addEventListener('change', sync);
  // End / cancel / arrival: drop the strip at once, not on the next fix.
  useHandoffStore.subscribe((state, previous) => {
    if (state.status !== 'riding') presentOverlay(null);
    else if (previous.status !== 'riding') refreshRideOverlay();
  });
}
