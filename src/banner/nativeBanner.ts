import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { nativeDelay } from '../speech/nativeDelay';
import { useHandoffStore } from '../store/useHandoffStore';
import { colors } from '../theme/tokens';
import { isRideStripShowing } from '../overlay/nativeRideOverlay';
import { acceptReroute, declineReroute } from '../reroute/rerouteRuntime';
import { setBannerPresenter, type Banner } from './bannerPresenter';

/**
 * Real banner presenter: a local notification on a high-importance channel,
 * which Android shows as a heads-up banner over whatever app is in front
 * and iOS shows as a normal banner. Imported once from index.ts.
 */
const CHANNEL_ID = 'shotgun-alerts';
/** Each kind replaces its own previous banner instead of stacking. */
const IDENTIFIER: Record<Banner['kind'], string> = {
  alert: 'shotgun-banner-alert',
  notice: 'shotgun-banner-notice',
  reroute: 'shotgun-banner-reroute',
};
/** Stage 5: the reroute offer's two buttons. Reroute brings Shotgun forward
 * (iOS can only open another app from the foreground), which then reopens
 * the nav app on the detour; Keep going answers without opening anything. */
const REROUTE_CATEGORY = 'shotgun-reroute';
const ACTION_REROUTE = 'reroute-accept';
const ACTION_KEEP = 'reroute-keep';
/** Pulled from the notification shade after this long, so an old
 * "camera ahead" isn't sitting there later reading as current. */
const BANNER_LIFETIME_MS = 2 * 60_000;

let channelReady: Promise<void> | null = null;
let categoryReady: Promise<void> | null = null;
const shownAt: Record<Banner['kind'], number> = { alert: 0, notice: 0, reroute: 0 };

function ensureRerouteCategory(): Promise<void> {
  categoryReady ??= Notifications.setNotificationCategoryAsync(REROUTE_CATEGORY, [
    { identifier: ACTION_REROUTE, buttonTitle: 'Reroute', options: { opensAppToForeground: true } },
    { identifier: ACTION_KEEP, buttonTitle: 'Keep going', options: { opensAppToForeground: false } },
  ])
    .then(() => undefined)
    .catch((error: unknown) => {
      categoryReady = null;
      console.warn('[banner] reroute buttons setup failed', error);
    });
  return categoryReady;
}

function ensureChannel(): Promise<void> {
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
  if (banner.kind === 'reroute') await ensureRerouteCategory();
  const identifier = IDENTIFIER[banner.kind];
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: banner.title,
      body: banner.body ?? null,
      color: colors.accent,
      priority: Notifications.AndroidNotificationPriority.HIGH,
      data: { source: 'shotgun-banner', kind: banner.kind },
      ...(banner.kind === 'reroute' ? { categoryIdentifier: REROUTE_CATEGORY } : {}),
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

function dismiss(kind: Banner['kind']): void {
  if (Platform.OS === 'web') return;
  shownAt[kind] = 0;
  void Notifications.dismissNotificationAsync(IDENTIFIER[kind]).catch(() => undefined);
}

setBannerPresenter(
  (banner) => {
    if (Platform.OS === 'web') return;
    void show(banner).catch((error: unknown) => console.warn('[banner] show failed', error));
  },
  dismiss
);

// Reroute / Keep going pressed on the offer banner. A plain tap just
// opens Shotgun, where the same offer waits as a card.
if (Platform.OS !== 'web') {
  Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data as { kind?: string } | undefined;
    if (data?.kind !== 'reroute') return;
    if (response.actionIdentifier === ACTION_REROUTE) void acceptReroute('banner');
    else if (response.actionIdentifier === ACTION_KEEP) declineReroute('banner');
  });
}

/** Ending the ride clears whatever is still in the shade. */
export function clearBanners(): void {
  if (Platform.OS === 'web') return;
  shownAt.alert = 0;
  shownAt.notice = 0;
  shownAt.reroute = 0;
  void Notifications.dismissNotificationAsync(IDENTIFIER.reroute).catch(() => undefined);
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

