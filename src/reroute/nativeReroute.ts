import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { bannerPermissionGranted, CHANNEL_ID, ensureChannel } from '../banner/nativeBanner';
import { presentBanner } from '../banner/bannerPresenter';
import { useHandoffStore } from '../store/useHandoffStore';
import { colors } from '../theme/tokens';
import { isRideStripShowing } from '../overlay/nativeRideOverlay';
import { flushReroute } from '../trip/tripRuntime';
import { acceptReroute, declineReroute, setRerouteHost, type RerouteNotice } from './rerouteRuntime';

/**
 * Stage 5 native side ([reroute] tag): the reroute offer as a notification
 * with buttons, so the driver can answer while the nav app is in front - on
 * iPhone (no overlays allowed) and on Android when the strip isn't showing.
 *
 * Neither button opens anything: Reroute starts Shotgun's voice coaching
 * around the alert (detourCoach.ts) and the nav app stays in front.
 */
const OFFER_CATEGORY = 'shotgun-reroute';
const IDENTIFIER = 'shotgun-reroute';
const ACTION_REROUTE = 'REROUTE';
const ACTION_KEEP_GOING = 'KEEP_GOING';

let categoriesReady: Promise<void> | null = null;

function ensureCategories(): Promise<void> {
  categoriesReady ??= Promise.all([
    Notifications.setNotificationCategoryAsync(OFFER_CATEGORY, [
      { identifier: ACTION_REROUTE, buttonTitle: 'Reroute', options: { opensAppToForeground: false } },
      { identifier: ACTION_KEEP_GOING, buttonTitle: 'Keep going', options: { opensAppToForeground: false } },
    ]),
  ])
    .then(() => undefined)
    .catch((error: unknown) => {
      categoriesReady = null;
      console.warn('[reroute] notification buttons setup failed', error);
    });
  return categoriesReady;
}

async function post(notice: RerouteNotice, categoryIdentifier: string): Promise<void> {
  // On screen, the card shows it with the same buttons.
  if (AppState.currentState === 'active') return;
  // Android: the strip over the nav app already has the same buttons.
  if (isRideStripShowing()) {
    console.log('[reroute] notification skipped - the strip has the buttons');
    return;
  }
  if (!(await bannerPermissionGranted())) {
    console.log('[reroute] notification skipped - notifications are off (the voice still says it)');
    return;
  }
  await Promise.all([ensureChannel(), ensureCategories()]);
  await Notifications.scheduleNotificationAsync({
    identifier: IDENTIFIER,
    content: {
      title: notice.title,
      body: notice.body ?? null,
      color: colors.accent,
      categoryIdentifier,
      priority: Notifications.AndroidNotificationPriority.HIGH,
      data: { source: 'shotgun-reroute' },
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
  });
  console.log(`[reroute] notification shown (${categoryIdentifier}) "${notice.title}"`);
}

function clear(): void {
  void Notifications.dismissNotificationAsync(IDENTIFIER).catch(() => undefined);
}

if (Platform.OS !== 'web') {
  void ensureCategories();

  setRerouteHost({
    showOffer: (notice) => void post(notice, OFFER_CATEGORY).catch((error: unknown) => console.warn('[reroute] offer notification failed', error)),
    showNotice: (notice) => presentBanner({ kind: 'notice', title: notice.title, body: notice.body }),
    clear,
    flush: flushReroute,
  });

  Notifications.addNotificationResponseReceivedListener((response) => {
    const { actionIdentifier } = response;
    const data = response.notification.request.content.data as { source?: string } | undefined;
    if (data?.source !== 'shotgun-reroute') return;
    console.log(`[reroute] notification action ${actionIdentifier}`);
    if (actionIdentifier === ACTION_KEEP_GOING) {
      declineReroute('notification');
      return;
    }
    if (actionIdentifier === ACTION_REROUTE) acceptReroute('notification');
    // A plain tap just opens Shotgun - the card is there with the buttons.
  });

  // The ride ending clears a waiting offer from the shade.
  useHandoffStore.subscribe((state, previous) => {
    if (previous.status === 'riding' && state.status !== 'riding') clear();
  });
}
