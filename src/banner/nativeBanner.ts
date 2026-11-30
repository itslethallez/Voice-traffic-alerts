import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { nativeDelay } from '../speech/nativeDelay';
import { useHandoffStore } from '../store/useHandoffStore';
import { colors } from '../theme/tokens';
import { isRideStripShowing } from '../overlay/nativeRideOverlay';
import { setBannerPresenter, type Banner } from './bannerPresenter';

/**
 * Real banner presenter: a local notification on a high-importance channel,
 * which Android shows as a heads-up banner over whatever app is in front
 * and iOS shows as a normal banner. Imported once from index.ts.
 */
export const CHANNEL_ID = 'shotgun-alerts';
/** Each kind replaces its own previous banner instead of stacking. */
const IDENTIFIER: Record<Banner['kind'], string> = {
  alert: 'shotgun-banner-alert',
  notice: 'shotgun-banner-notice',
};
/** Pulled from the notification shade after this long, so an old
 * "camera ahead" isn't sitting there later reading as current. */
const BANNER_LIFETIME_MS = 2 * 60_000;

let channelReady: Promise<void> | null = null;
const shownAt: Record<Banner['kind'], number> = { alert: 0, notice: 0 };

export function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  channelReady ??= Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: 'Alerts while another app is open',
    description: 'What Shotgun just called out, shown over your navigation app.',
    // HIGH is what makes Android drop it down as a heads-up banner.
    importance: Notifications.AndroidImportance.HIGH,
    // The voice already speaks it - no chime on top, no buzz.
    sound: null,
    enableVibrate: false,
    lightColor: colors.accent,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  })
    .then(() => undefined)
    .catch((error: unknown) => {
      channelReady = null;
      console.warn('[banner] channel setup failed', error);
    });
  return channelReady;
}

export async function bannerPermissionGranted(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const { granted } = await Notifications.getPermissionsAsync();
    return granted;
  } catch {
    return false;
  }
}

/** Asked when the driver sets a destination - the moment the banner starts
 * to matter. Returns whether banners can show. */
export async function requestBannerPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    if (await bannerPermissionGranted()) return true;
    await ensureChannel(); // Android 13+ only prompts once a channel exists.
    const { granted } = await Notifications.requestPermissionsAsync();
    console.log(`[banner] permission ${granted ? 'granted' : 'denied'}`);
    return granted;
  } catch (error) {
    console.warn('[banner] permission request failed', error);
    return false;
  }
}

async function show(banner: Banner): Promise<void> {
  // On screen, Shotgun's own card already shows it.
  if (AppState.currentState === 'active') return;
  // The Riding shotgun strip over the nav app already shows it - a
  // pop-down on top would be a duplicate (it stays the fallback when the
  // strip is off or "Display over other apps" isn't allowed).
  if (isRideStripShowing()) {
    console.log(`[banner] skipped - the strip is showing it ("${banner.title}")`);
    return;
  }
  if (!(await bannerPermissionGranted())) {
    console.log('[banner] skipped - notifications are off');
    return;
  }
  await ensureChannel();
  const identifier = IDENTIFIER[banner.kind];
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: banner.title,
      body: banner.body ?? null,
      color: colors.accent,
      priority: Notifications.AndroidNotificationPriority.HIGH,
      data: { source: 'shotgun-banner', kind: banner.kind },
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
  });
  const at = Date.now();
  shownAt[banner.kind] = at;
  console.log(`[banner] shown kind=${banner.kind} "${banner.title}"`);

  await nativeDelay(BANNER_LIFETIME_MS);
  // A newer banner of this kind replaced it - leave that one alone.
  if (shownAt[banner.kind] !== at) return;
  await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
  console.log(`[banner] expired kind=${banner.kind}`);
}

setBannerPresenter((banner) => {
  if (Platform.OS === 'web') return;
  void show(banner).catch((error: unknown) => console.warn('[banner] show failed', error));
});

/** Ending the ride clears whatever is still in the shade. */
export function clearBanners(): void {
  if (Platform.OS === 'web') return;
  shownAt.alert = 0;
  shownAt.notice = 0;
  void Notifications.dismissNotificationAsync(IDENTIFIER.alert).catch(() => undefined);
  void Notifications.dismissNotificationAsync(IDENTIFIER.notice).catch(() => undefined);
}

// The ride ending (End, arrival, cancel) clears what's left in the shade.
useHandoffStore.subscribe((state, previous) => {
  if (previous.status === 'riding' && state.status !== 'riding') {
    console.log('[banner] ride ended - clearing banners');
    clearBanners();
  }
});

