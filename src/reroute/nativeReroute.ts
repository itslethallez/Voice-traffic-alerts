import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { bannerPermissionGranted, CHANNEL_ID, ensureChannel } from '../banner/nativeBanner';
import { presentBanner } from '../banner/bannerPresenter';
import { openNavApp } from '../handoff/openNavApp';
import { useHandoffStore } from '../store/useHandoffStore';
import { colors } from '../theme/tokens';
import { isRideStripShowing } from '../overlay/nativeRideOverlay';
import { acceptReroute, carryOn, declineReroute, setRerouteHost, type RerouteNotice } from './rerouteRuntime';

/**
 * Stage 5 native side ([reroute] tag): the reroute offer and the Waze /
 * Apple Maps "Carry on" as notifications with buttons, so the driver can
 * answer while the nav app is in front - on iPhone (no overlays allowed)
 * and on Android (the strip only says one is waiting; its tap opens
 * Shotgun, where the card has the same buttons).
 *
 * Reroute and Carry on bring Shotgun forward: an app can only open another
 * app from the foreground, and the nav app is opened as soon as Shotgun is
 * active. Keep going doesn't need to.
 */
const OFFER_CATEGORY = 'shotgun-reroute';
const CARRY_ON_CATEGORY = 'shotgun-carry-on';
const IDENTIFIER = 'shotgun-reroute';
const ACTION_REROUTE = 'REROUTE';
const ACTION_KEEP_GOING = 'KEEP_GOING';
const ACTION_CARRY_ON = 'CARRY_ON';

let categoriesReady: Promise<void> | null = null;

function ensureCategories(): Promise<void> {
  categoriesReady ??= Promise.all([
    Notifications.setNotificationCategoryAsync(OFFER_CATEGORY, [
      { identifier: ACTION_REROUTE, buttonTitle: 'Reroute', options: { opensAppToForeground: true } },
      { identifier: ACTION_KEEP_GOING, buttonTitle: 'Keep going', options: { opensAppToForeground: false } },
    ]),
    Notifications.setNotificationCategoryAsync(CARRY_ON_CATEGORY, [
      { identifier: ACTION_CARRY_ON, buttonTitle: 'Carry on', options: { opensAppToForeground: true } },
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

/** Run once Shotgun is in front (the action just brought it forward). */
function whenActive(run: () => void): void {
  if (AppState.currentState === 'active') {
    run();
    return;
  }
  const subscription = AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    subscription.remove();
    run();
  });
}

if (Platform.OS !== 'web') {
  void ensureCategories();

  setRerouteHost({
    openNavApp: (app, destination, placeQuery, via) => openNavApp(app, destination, placeQuery, via),
    showOffer: (notice) => void post(notice, OFFER_CATEGORY).catch((error: unknown) => console.warn('[reroute] offer notification failed', error)),
    showCarryOn: (notice) =>
      void post(notice, CARRY_ON_CATEGORY).catch((error: unknown) => console.warn('[reroute] carry-on notification failed', error)),
    showNotice: (notice) => presentBanner({ kind: 'notice', title: notice.title, body: notice.body }),
    clear,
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
    if (actionIdentifier === ACTION_REROUTE) {
      whenActive(() => void acceptReroute('notification'));
      return;
    }
    if (actionIdentifier === ACTION_CARRY_ON) {
      whenActive(() => void carryOn('notification'));
    }
    // A plain tap just opens Shotgun - the card is there with the buttons.
  });

  // The ride ending clears a waiting offer from the shade.
  useHandoffStore.subscribe((state, previous) => {
    if (previous.status === 'riding' && state.status !== 'riding') clear();
  });
}
