import { appStateLabel } from '../diagnostics/appState';
import {
  fetchCorridorAlerts,
  fetchFixedCameras,
  fetchNearbyReports,
  fetchOwnReports,
} from '../api/backend/client';
import { corridorAlertToWazeAlert } from '../api/backend/corridorAlert';
import type { ManualReportCategory, RemoteManualReport } from '../api/backend/types';
import { fetchAlertsForBoundingBox } from '../api/waze/fetchAlertsForBoundingBox';
import { WazeApiError } from '../api/waze/client';
import { getDeviceId } from '../config/deviceId';
import { FIXED_SPEED_CAMERAS, type FixedSpeedCamera } from '../data/fixedSpeedCameras';
import {
  getRemainingRoutePolyline,
  isNavigationActive,
  updateNavigationForDriverUpdate,
} from '../navigation/navigationRuntime';
import { NAV_ROUTE_CORRIDOR_METERS } from '../geo/announceWindow';
import type { GeoPoint } from '../geo/types';
import type { ManualReport, NearbyReport } from '../store/useTripStore';
import { applyFetchResult, initialAlertsCache } from '../engine/cache';
import { initialMovementState, updateMovementState } from '../engine/movement';
import { planPoll } from '../engine/pollPlanner';
import { selectAnnounceableAlerts, type RouteCorridor } from '../engine/selectAlerts';
import { alertDistanceFor, alertDistanceMeters, maxAlertDistanceMeters } from '../engine/alertDistance';
import { selectApproachingAlerts } from '../engine/selectApproachingAlerts';
import { applyRoadContext, applyRoadContextToApproaching } from '../road/applyRoadContext';
import {
  BEHIND_BEARING_DEG,
  getRoadMatchingStats,
  isRoadMatchingDegraded,
  resetRoadContext,
  peekRoadContext,
  roadContextFor,
} from '../road/roadContextRuntime';
import { haversineDistance } from '../geo/distance';
import { bearingBetween, bearingDifference } from '../geo/bearing';
import { checkGoogleTtsWatchdog } from '../speech/googleTts';
import { selectBriefingAlerts } from '../engine/selectBriefingAlerts';
import {
  gatherTargets,
  hasNearbyWarningTarget,
  selectSpeedCameraWarning,
  type SpeedWarningCheckpoint,
  type WarningTarget,
} from '../engine/selectSpeedCameraWarning';
import { initialSpeedState, isSustainedLowSpeed, updateSpeedState } from '../engine/speedGate';
import { STATIONARY_SPEED_THRESHOLD_KMH } from '../engine/constants';
import type { AlertsCache, AnnounceableAlert, DriverState, MovementState, SpeedState } from '../engine/types';
import type { WazeAlert } from '../api/waze/types';
import type { WazeBoundingBoxParams } from '../geo/boundingBox';
import { radiusBoundingBox } from '../geo/radiusBoundingBox';
import { getCachedSpeedLimit, prefetchSpeedLimit } from '../geo/speedLimitLookup';
import { prefetchSuburb } from '../geo/suburbLookup';
import {
  createInitialAnnouncerState,
  speakBriefing,
  submitCandidates,
  tick,
  type AnnouncerState,
} from '../speech/announcer';
import { delay } from '../speech/delay';
import { nativeDelay } from '../speech/nativeDelay';
import { BRIEFING_FIXTURE_ENABLED } from '../config/featureFlags';
import { briefingFixtureAlerts } from '../dev/briefingFixture';
import { formatBriefingAlert, NO_BRIEFING_ALERTS_MESSAGE } from '../speech/formatAnnouncement';
import { formatSpeedCameraWarning } from '../speech/formatSpeedCameraWarning';
import { PREFETCH_HORIZON_MS, predictUpcomingAnnouncementTexts } from '../speech/predictAnnouncement';
import { prefetchSpeech, speakAsync, speakUrgentAsync, warmUpDeviceVoice } from '../speech/ttsAdapter';
import {
  ALERT_FILTER_CATEGORIES,
  speakableTypesFromFilters,
} from '../store/settingsDefaults';
import { useSettingsStore } from '../store/useSettingsStore';
import { useTripStore } from '../store/useTripStore';
import { checkHandoffArrival } from '../handoff/handoffArrival';
import { isOnRiddenRoute } from '../handoff/onRouteCounts';
import { useHandoffStore } from '../store/useHandoffStore';
import { presentBanner } from '../banner/bannerPresenter';
import { checkReroute } from '../reroute/rerouteRuntime';
import { KIND_LABEL } from '../reroute/rerouteRules';
import { shortTimeCost } from '../reroute/rerouteText';
import { useRerouteStore } from '../store/useRerouteStore';
import { alertBanner, noticeBanner } from '../banner/bannerText';
import { presentOverlay } from '../overlay/overlayPresenter';
import { buildRideOverlay } from '../overlay/rideOverlayContent';
import { simulatedRideAlerts } from '../dev/rideSimulation';
import { feedStateFor } from '../screens/cruise/feedState';
import { computeRateLimitBackoffMs } from './backoff';
import {
  BRIEFING_FETCH_RETRY_INTERVAL_MS,
  BRIEFING_LOADING_BANNER_DELAY_MS,
  BRIEFING_MAX_FETCH_ATTEMPTS,
} from './constants';

/**
 * Module-level (not React state) so it's reachable from both the
 * foreground location watch (a hook, has a component to hold refs in)
 * and the background location task (TaskManager.defineTask, a bare
 * module-scope callback with no component at all). A trip's pending
 * announcement queue, announced-alert dedupe, movement history and
 * alerts cache need to be the same objects regardless of which one
 * happens to receive a given location fix, or switching between
 * foreground and background mid-trip would double-announce, lose
 * dedupe, or reset the poll cadence.
 */
let announcerState: AnnouncerState = createInitialAnnouncerState();
let movementState: MovementState = initialMovementState;
let speedState: SpeedState = initialSpeedState;
let alertsCache: AlertsCache = initialAlertsCache;
let lastPollAttemptAtMs: number | null = null;
let consecutiveRateLimitHits = 0;
let rateLimitBannerShown = false;
/** Which speed-camera-warning checkpoints (500m/200m) have already fired
 * for which target id (a fixed camera or a corroborated police report)
 * this trip - see engine/selectSpeedCameraWarning.ts. */
let speedWarningFiredCheckpoints: Map<string, Set<SpeedWarningCheckpoint>> = new Map();

/**
 * The normalized-alerts counterpart of alertsCache: the latest
 * GET /api/alerts/nearby corridor result, already mapped to synthetic
 * WazeAlerts (api/backend/corridorAlert.ts) so it feeds the same announcer,
 * dedupe and map-marker paths Waze alerts use. Kept separate from
 * alertsCache rather than merged into it because the two refresh on
 * different lifecycles - applyFetchResult owns alertsCache.alerts' replace-
 * on-success/keep-on-failure semantics, and a corridor fetch resolving
 * later must not clobber them.
 */
let corridorAlerts: WazeAlert[] = [];

/** The single writer of useTripStore.visibleAlerts - always publishes the
 * fused set (Waze box alerts + corridor alerts) so neither refresh path can
 * briefly hide the other's markers while they're both live. */
function publishVisibleAlerts(): void {
  useTripStore.getState().setVisibleAlerts([...alertsCache.alerts, ...corridorAlerts]);
}

/**
 * null until a live fetch from the central `fixed_cameras` table succeeds
 * (Central Database brief) - getActiveFixedCameras() falls back to the
 * bundled FIXED_SPEED_CAMERAS constant until then, or forever if the
 * backend is unreachable, same offline-resilience pattern as the rest of
 * this file. Deliberately read through a function rather than a plain
 * variable snapshot of FIXED_SPEED_CAMERAS - tripRuntime.test.ts mocks
 * that import with a live getter, and a function call here (instead of
 * copying its value once at module load) keeps that mock working exactly
 * as before whenever the live fetch hasn't overridden it.
 */
let fetchedFixedCameras: FixedSpeedCamera[] | null = null;

function getActiveFixedCameras(): FixedSpeedCamera[] {
  return fetchedFixedCameras ?? FIXED_SPEED_CAMERAS;
}

async function refreshFixedCameras(): Promise<void> {
  try {
    const remote = await fetchFixedCameras();
    // An empty-but-successful response (table not populated yet, or a
    // scrape run that genuinely found nothing) must not override the
    // bundled fallback - `[] ?? FIXED_SPEED_CAMERAS` would otherwise
    // evaluate to `[]` (empty isn't null/undefined), silently disabling
    // every fixed-camera warning instead of falling back to the 92 bundled
    // ones. Only take over once there's real data to take over with.
    if (remote.length === 0) return;
    fetchedFixedCameras = remote.map((camera) => ({
      id: camera.id,
      label: camera.roadName,
      position: { latitude: camera.lat, longitude: camera.lng },
    }));
  } catch (error) {
    console.warn('[cameras] failed to fetch live fixed camera data, using bundled fallback', error);
  } finally {
    // Radar UI mirror (RadarMap.tsx) - published regardless of which branch
    // above ran, so the map always reflects whatever getActiveFixedCameras()
    // would return right now (live data if the fetch just succeeded, the
    // bundled fallback otherwise).
    useTripStore.getState().setFixedCameras(getActiveFixedCameras());
  }
}

const MANUAL_REPORT_CATEGORIES = new Set<ManualReportCategory>(['POLICE', 'ACCIDENT', 'HAZARD']);

/** Falls back to POLICE for any row the category picker's ALLOWED_CATEGORIES
 * wouldn't recognise (e.g. rows written before it existed) - matches the
 * backend column's own default. Shared by both toManualReport and
 * toNearbyReport below, since a remote row's category needs the same
 * defensive narrowing regardless of whose device it came from. */
function resolveCategory(category: string): ManualReportCategory {
  return MANUAL_REPORT_CATEGORIES.has(category as ManualReportCategory) ? (category as ManualReportCategory) : 'POLICE';
}

function toManualReport(remote: RemoteManualReport): ManualReport {
  return {
    id: remote.id,
    // A hydrated report's id never changes after this (no local-id swap to
    // reconcile, unlike pushManualReport's optimistic entries), so it's
    // already a stable key.
    localKey: remote.id,
    createdAtMs: new Date(remote.createdAt).getTime(),
    position: { latitude: remote.lat, longitude: remote.lng },
    headingDeg: remote.headingDeg,
    category: resolveCategory(remote.category),
    subtype: remote.subtype,
    lastConfirmedAtMs: new Date(remote.lastConfirmedAt).getTime(),
    corroborationCount: remote.corroborationCount,
  };
}

function toNearbyReport(remote: RemoteManualReport): NearbyReport {
  return {
    id: remote.id,
    category: resolveCategory(remote.category),
    subtype: remote.subtype,
    position: { latitude: remote.lat, longitude: remote.lng },
    headingDeg: remote.headingDeg,
    createdAtMs: new Date(remote.createdAt).getTime(),
    lastConfirmedAtMs: new Date(remote.lastConfirmedAt).getTime(),
    confirmedByThisDevice: remote.confirmedByRequester ?? false,
    corroborationCount: remote.corroborationCount,
  };
}

/** Restores this device's own past reports (Central Database brief) so
 * HistoryScreen isn't empty just because the app relaunched - manualReports
 * itself has no persistence of its own (see useTripStore.ts). */
async function hydrateManualReportsFromBackend(): Promise<void> {
  try {
    const deviceId = await getDeviceId();
    const remoteReports = await fetchOwnReports(deviceId);
    useTripStore.getState().setManualReports(remoteReports.map(toManualReport));
  } catch (error) {
    console.warn('[reports] failed to hydrate manual reports from the backend', error);
  }
}

/**
 * Refreshes "other devices' reports near here" (the map's confirmable
 * layer) on the same cadence as the Waze poll (pollIfDue below) - fire-and-
 * forget, same as refreshFixedCameras/hydrateManualReportsFromBackend, so a
 * slow/failed fetch never blocks the poll it rides alongside. A full
 * replace each call (setNearbyReports), not a merge: unlike manualReports,
 * nothing here is ever created optimistically on this device, so there's
 * no in-flight local entry that a plain overwrite could wipe out.
 */
async function refreshNearbyReports(position: GeoPoint, radiusMeters: number): Promise<void> {
  try {
    const deviceId = await getDeviceId();
    const remoteReports = await fetchNearbyReports({ deviceId, position, radiusMeters });
    useTripStore.getState().setNearbyReports(remoteReports.map(toNearbyReport));
  } catch (error) {
    console.warn('[reports] failed to fetch nearby reports from other devices', error);
  }
}

/**
 * Refreshes the fused-source corridor feed (GET /api/alerts/nearby) on the
 * same cadence as the Waze poll - fire-and-forget like
 * refreshNearbyReports/refreshFixedCameras, so a slow or failed fetch never
 * delays the Waze alerts this same tick already applied. A failure leaves
 * the previous corridor snapshot in place (same stale-cache posture as the
 * Waze path), and the poll cadence retries it.
 *
 * headingDeg is only sent when the driver is actually moving - below
 * STATIONARY_SPEED_THRESHOLD_KMH the GPS heading is noise, so the endpoint
 * gets none and degrades to a plain radius, which is what a stopped driver
 * wants anyway (ambient awareness, no "ahead").
 */
async function refreshCorridorAlerts(driver: DriverState): Promise<void> {
  try {
    const settings = useSettingsStore.getState();
    const types = ALERT_FILTER_CATEGORIES.filter((category) => settings.alertTypeFilters[category]);
    const remote = await fetchCorridorAlerts({
      position: driver.position,
      headingDeg: driver.speedKmh >= STATIONARY_SPEED_THRESHOLD_KMH ? driver.headingDeg : null,
      radiusMeters: maxAlertDistanceMeters(settings.alertDistance),
      types,
    });
    corridorAlerts = remote
      .map(corridorAlertToWazeAlert)
      .filter((alert): alert is WazeAlert => alert !== null);
    for (const alert of corridorAlerts) {
      prefetchSuburb({ latitude: alert.latitude, longitude: alert.longitude }).catch(() => {});
    }
    publishVisibleAlerts();
  } catch (error) {
    console.warn('[alerts] failed to fetch corridor alerts', error);
  }
}

/** Call when a new trip starts (e.g. app cold start) to clear all of the above. */
export function resetTripRuntime(): void {
  lastForegroundFixAtMs = null;
  ignoringBackgroundFixes = false;
  announcerState = createInitialAnnouncerState();
  movementState = initialMovementState;
  speedState = initialSpeedState;
  alertsCache = initialAlertsCache;
  lastPollAttemptAtMs = null;
  consecutiveRateLimitHits = 0;
  rateLimitBannerShown = false;
  speedWarningFiredCheckpoints = new Map();
  corridorAlerts = [];
  useRerouteStore.getState().reset();
  resetRoadContext();
  roadDegradedNoticeSpoken = false;
  lastFixAtMs = null;
  lastFixSpeedKmh = 0;
  locationGapActive = false;
  locationGapNoticeSpoken = false;
  fixesSinceGap = 0;
  // Also start a fresh serialization chain - otherwise a call already
  // queued behind the old chain (from before this reset) would still run
  // afterwards and write into the just-reset state. Clearing the queued
  // ticket and bumping the generation means any .then still pending on
  // the old chain drops out without running its stale pass.
  updateChain = Promise.resolve();
  latestQueuedUpdate = null;
  chainGeneration += 1;
  // Radar UI mirror (Step 11) - drop the previous trip's alerts so a
  // fresh trip doesn't briefly show stale markers before the first fetch.
  useTripStore.getState().setVisibleAlerts([]);
  // History header's "THIS TRIP · {n} MIN" line (design_handoff_instrument_face).
  useTripStore.getState().setTripStartedAtMs(Date.now());

  // Synchronous first: the map has something to render (the bundled
  // fallback, or whatever live data an earlier trip this session already
  // fetched) before refreshFixedCameras' own fetch below has even started,
  // rather than an empty map for however long that fetch takes.
  useTripStore.getState().setFixedCameras(getActiveFixedCameras());

  // Both fire-and-forget: neither blocks trip start, both fall back to
  // already-in-memory/bundled data on failure (Central Database brief).
  void refreshFixedCameras();
  void hydrateManualReportsFromBackend();
}

const RATE_LIMIT_BANNER_MESSAGE = 'Requests are being limited. Retrying automatically.';
const BRIEFING_LOADING_BANNER_MESSAGE = 'Getting your briefing…';

/**
 * The actual fetch/cache/offline-state work, shared by pollIfDue's
 * cadence-gated normal polling and runBriefing's own retry policy below.
 * Returns whether the fetch succeeded - true even for a response with
 * zero alerts, false only on an actual failure - so callers can tell
 * "succeeded, nothing out there" apart from "didn't get an answer".
 */
async function fetchAndApplyAlerts(boundingBox: WazeBoundingBoxParams, nowMs: number): Promise<boolean> {
  lastPollAttemptAtMs = nowMs;

  try {
    const { alerts, quadrantRateLimited } = await fetchAlertsForBoundingBox(boundingBox);
    alertsCache = applyFetchResult(alertsCache, { ok: true, alerts, nowMs });
    useTripStore.getState().setOffline(false);
    useTripStore.getState().setAlertsFetchedAtMs(nowMs);
    publishVisibleAlerts();

    // Kick off suburb resolution as early as possible - fire-and-forget,
    // never awaited - so it has the whole announce-window approach (an
    // alert has to cross into range before it's ever spoken) to resolve
    // before formatAnnouncement.ts actually needs it. A no-op per alert if
    // already cached/in-flight (see geo/suburbLookup.ts's quantized cache).
    for (const alert of alerts) {
      prefetchSuburb({ latitude: alert.latitude, longitude: alert.longitude }).catch(() => {});
    }

    if (quadrantRateLimited) {
      // A quadrant came back 429 even though the call as a whole returned
      // usable data (the original 200 plus whatever other quadrants
      // succeeded) - still count this toward the backoff so a sustained
      // rate limit keeps slowing polling down, instead of looking like a
      // clean fetch and resetting straight back to zero.
      consecutiveRateLimitHits += 1;
      if (!rateLimitBannerShown) {
        useTripStore.getState().setBannerMessage(RATE_LIMIT_BANNER_MESSAGE);
        rateLimitBannerShown = true;
      }
    } else {
      consecutiveRateLimitHits = 0;
      if (rateLimitBannerShown) {
        // Only clear it if it's still showing the rate-limit text - the
        // banner is a single slot shared with e.g. the background-location
        // notice, and that may have been set after this one and shouldn't
        // be wiped by this unrelated recovery.
        if (useTripStore.getState().bannerMessage === RATE_LIMIT_BANNER_MESSAGE) {
          useTripStore.getState().setBannerMessage(null);
        }
        rateLimitBannerShown = false;
      }
    }
    return true;
  } catch (error) {
    alertsCache = applyFetchResult(alertsCache, { ok: false });

    if (error instanceof WazeApiError && error.isRateLimited) {
      consecutiveRateLimitHits += 1;
      if (!rateLimitBannerShown) {
        useTripStore.getState().setBannerMessage(RATE_LIMIT_BANNER_MESSAGE);
        rateLimitBannerShown = true;
      }
      // A rate limit isn't "offline" - the network is fine, keep serving cache quietly otherwise.
    } else {
      useTripStore.getState().setOffline(true);
    }
    return false;
  }
}

async function pollIfDue(driver: DriverState, nowMs: number, announceDistanceMeters: number): Promise<void> {
  movementState = updateMovementState(movementState, driver.position, nowMs);
  const plan = planPoll(driver, movementState, nowMs, announceDistanceMeters);
  if (useTripStore.getState().pollMode !== plan.reason) {
    console.log(`[trip] poll mode -> ${plan.reason}`);
    useTripStore.getState().setPollMode(plan.reason);
  }

  if (!plan.shouldPoll || !plan.boundingBox) return;

  // A rate-limit backoff overrides the normal moving/stationary cadence
  // while it's in effect; otherwise plan.intervalMs governs.
  const effectiveIntervalMs =
    consecutiveRateLimitHits > 0 ? computeRateLimitBackoffMs(consecutiveRateLimitHits) : plan.intervalMs;

  const isDue = lastPollAttemptAtMs === null || nowMs - lastPollAttemptAtMs >= effectiveIntervalMs;
  if (!isDue) return;

  await fetchAndApplyAlerts(plan.boundingBox, nowMs);
  // Fire-and-forget, riding the same cadence gate as the Waze poll above -
  // no separate polling loop of its own, and a slow/failed fetch here
  // never delays the Waze alerts this same tick already fetched.
  void refreshNearbyReports(driver.position, announceDistanceMeters);
  void refreshCorridorAlerts(driver);
}

/**
 * Serializes handleDriverUpdate() calls. Once handed off to 'live'
 * (see useDriveLoop.ts), the foreground watchPositionAsync callback and
 * the background TaskManager task are both active at once and both call
 * handleDriverUpdate directly with no coordination between them - without
 * this, two overlapping calls could interleave their reads/writes of the
 * module-level announcerState/alertsCache/pollState (dequeue the same
 * alert twice, stomp each other's cache update, fire two polls at once).
 * Chaining every call through this promise forces them to run one at a
 * time, in call order, regardless of which source triggered them.
 */
let updateChain: Promise<void> = Promise.resolve();
/** True while a serialized pass is mid-execution (its awaited speech and
 * fetches included). A fix that arrives while this is set will run
 * meaningfully late if it runs at all - so it's eligible for supersession
 * by a newer fix (see latestQueuedUpdate). A fix arriving while the chain
 * is idle starts within a microtask and is never worth dropping. */
let passInFlight = false;
/** Bumped by resetTripRuntime so a ticket still queued on the old chain
 * can never run its pass into freshly-reset state once it drains. */
let chainGeneration = 0;

export type DriverUpdateSource = 'foreground' | 'background';

/** While the app is on screen and the foreground watch has delivered a fix
 * this recently, background task fixes are ignored - two feeds interleaved
 * drag the puck, step progress and ETA back and forth.
 *
 * Only while on screen: the moment the screen goes off or Waze / Google
 * Maps takes over (AppState leaves 'active'), the foreground watch stops
 * and the background task is the only feed. Gating on time alone left the
 * first 30s after every screen-off and every handoff silent - no alerts,
 * no camera warnings - which is exactly when Shotgun is meant to work.
 * (The original reason, Balanced-accuracy fixes up to 15s stale, is gone:
 * the background task now asks for High accuracy at the foreground
 * cadence.) */
const FOREGROUND_FIX_FRESH_MS = 30_000;
let lastForegroundFixAtMs: number | null = null;
let ignoringBackgroundFixes = false;

/**
 * The newest fix that queued while a pass was in flight. When the running
 * pass finishes, only this ticket runs a full pass - any older queued
 * tickets were superseded while they waited and resolve immediately
 * instead of replaying a stale position through the whole pipeline
 * minutes late. This bounds the backlog to at most one pending fix -
 * what keeps ETA, maneuver progress and reroute detection computed from
 * where the driver actually is rather than where they were when the last
 * utterance started. The position mirror is unaffected by dropping:
 * every fix already wrote useTripStore synchronously at call time below.
 */
let latestQueuedUpdate: { driver: DriverState; nowMs: number; source: DriverUpdateSource } | null = null;

export function handleDriverUpdate(
  driver: DriverState,
  nowMs: number,
  source: DriverUpdateSource = 'foreground'
): Promise<void> {
  if (source === 'foreground') {
    lastForegroundFixAtMs = nowMs;
  } else if (
    appStateLabel() === 'active' &&
    lastForegroundFixAtMs !== null &&
    nowMs - lastForegroundFixAtMs < FOREGROUND_FIX_FRESH_MS
  ) {
    if (!ignoringBackgroundFixes) {
      ignoringBackgroundFixes = true;
      console.log('[trip] ignoring background fixes - foreground watch is live');
    }
    return Promise.resolve();
  }
  if (source === 'background' && ignoringBackgroundFixes) {
    ignoringBackgroundFixes = false;
    console.log(`[trip] using background fixes (app=${appStateLabel()})`);
  }

  // Radar UI mirror (Step 11) - written at call time, NOT inside the
  // serialized pass. A pass can sit behind seconds of awaited TTS/network
  // work; if the marker/camera/snapped position only updated when the
  // pass dequeued, the puck would freeze for the length of every
  // utterance and then jump - the jagged, lagging marker seen on device.
  // Read-only for every decision below (they all take `driver` directly),
  // so writing it here carries no ordering hazard.
  useTripStore.getState().setDriverPosition(driver.position, driver.headingDeg, driver.speedKmh);
  // A hung Google playback can't be timed out by a JS timer with the
  // screen off; every fix (which keeps arriving in the background) checks.
  checkGoogleTtsWatchdog(Date.now());
  // Stage 4: a handed-off ride ends itself on arrival, screen on or off.
  checkHandoffArrival(driver.position);
  noteJourneyStart(driver.speedKmh, nowMs);
  updateRideOverlay(driver.position, nowMs);
  // Stage 5: a way around a crash / closure / flood / fire on the route.
  checkReroute({
    driver: driver.position,
    alerts: rideAlerts(driver.position),
    feedLive: currentFeedState(nowMs) === 'live',
    nowMs,
  });
  noteFixTiming(driver, nowMs);

  const generation = chainGeneration;
  const queuedWhileBusy = passInFlight;
  const ticket = { driver, nowMs, source, droppable: queuedWhileBusy };
  if (queuedWhileBusy) {
    latestQueuedUpdate = ticket;
  }

  const run = updateChain.then(async () => {
    if (generation !== chainGeneration) return; // trip reset while this fix was queued
    if (ticket.droppable && ticket !== latestQueuedUpdate) {
      // A newer fix already replaced this one while it was queued behind
      // a running pass - replaying its stale position would only drag the
      // engine backwards.
      console.log(`[trip] dropped stale driver update (src=${ticket.source}, superseded while queued)`);
      return;
    }
    if (ticket === latestQueuedUpdate) latestQueuedUpdate = null;
    passInFlight = true;
    const startedAtMs = Date.now();
    try {
      await handleDriverUpdateSerialized(ticket.driver, ticket.nowMs);
    } finally {
      passInFlight = false;
      const tookMs = Date.now() - startedAtMs;
      if (tookMs >= SLOW_UPDATE_PASS_MS) {
        console.log(
          `[trip] driver-update pass took ${tookMs}ms (src=${ticket.source}) - speech/network serialization`
        );
      }
    }
  });
  // Swallow here so a rejected update doesn't poison the chain for
  // whatever call comes after it - handleDriverUpdateSerialized already
  // catches its own fetch/speech failures, so a rejection reaching this
  // point would be an unexpected bug, not routine unhappy-path behaviour.
  updateChain = run.catch(() => {});
  return run;
}

/** Passes slower than this get a log line - on device that almost always
 * means an awaited TTS utterance or a slow alert fetch was holding the
 * chain (the real-time evidence for queue lag, next to the
 * '[trip] dropped stale driver update' lines). */
const SLOW_UPDATE_PASS_MS = 1500;

/** How long the briefing waits for its items' suburb names before speaking
 * - see runBriefing. Reverse geocodes land in ~300-800ms. */
const BRIEFING_SUBURB_WAIT_MS = 1500;

/**
 * Speed-camera / corroborated-police-report warning (Step 12 Part 4): fires
 * while the driver is confirmed speedLimitKmh + SPEED_WARNING_BUFFER_KMH or
 * more, OR the speed limit couldn't be resolved at all there
 * (selectSpeedCameraWarning.ts's confirmedSpeeding) - a driver still hears
 * "camera ahead" rather than nothing just because this app doesn't know
 * the posted limit. Only for a target within the live announce distance.
 * Gated on the fixed_camera filter pill, not its voice toggle: this is a
 * speed-triggered warning (fires only when confirmed speeding), not the
 * ambient "camera ahead" announcement the SPEAK THESE toggle mutes - a
 * driver who silenced fixed-camera voice still wants the warning that
 * only fires when it matters, while one who hid the category entirely
 * has opted out of cameras altogether. The (comparatively expensive,
 * rate-limited) OSM speed limit lookup is only ever prefetched once
 * hasNearbyWarningTarget already confirms there's something worth
 * warning about - most of a trip has no nearby camera or corroborated
 * report, so this keeps Overpass usage rare. Speaks directly via
 * speakUrgentAsync, bypassing the announcer's priority queue
 * (submitCandidates/tick) entirely - that queue's 20s MIN_ANNOUNCEMENT_GAP_MS
 * and distance-based dedupe don't fit this feature's own fixed 500m/200m
 * checkpoints (see engine/selectSpeedCameraWarning.ts). In nav mode the
 * same route corridor that gates hazard announcements also gates these
 * targets, so a camera or police report on a nearby-but-off-route street
 * doesn't warn mid-navigation.
 */
/** Cameras this close together are one site for warning purposes. */
const COLOCATED_CAMERA_M = 80;

async function checkSpeedCameraWarning(
  driver: DriverState,
  nowMs: number,
  settings: ReturnType<typeof useSettingsStore.getState>,
  routeCorridor: RouteCorridor | undefined
): Promise<void> {
  if (!settings.alertTypeFilters.fixed_camera) return;
  const cameras = getActiveFixedCameras();

  // Road lookups for cameras/reports inside the camera warn radius, so the
  // answer is in well before the 500m checkpoint (it can't wait then).
  const roadFor = (target: WarningTarget) =>
    roadContextFor(
      {
        id: target.id,
        position: target.position,
        streets: target.streets,
        kind: target.kind === 'camera' ? 'fixedCamera' : 'policeReport',
      },
      driver,
      nowMs
    );
  const cameraRadius = alertDistanceMeters('FIXED_CAMERA', settings.alertDistance);
  if (!routeCorridor) {
    for (const target of gatherTargets(cameras, alertsCache.alerts)) {
      if (haversineDistance(driver.position, target.position) > cameraRadius) continue;
      if (bearingDifference(driver.headingDeg, bearingBetween(driver.position, target.position)) > BEHIND_BEARING_DEG) continue;
      roadFor(target);
    }
  }

  if (!hasNearbyWarningTarget(driver, cameras, alertsCache.alerts, nowMs, routeCorridor, routeCorridor ? undefined : roadFor)) return;

  prefetchSpeedLimit(driver.position).catch(() => {});
  // Backstop for runBriefing's warm-up: a no-op once the engine is up.
  void warmUpDeviceVoice();
  const speedLimitKmh = getCachedSpeedLimit(driver.position) ?? null;

  const warning = selectSpeedCameraWarning({
    driver,
    speedLimitKmh,
    cameras,
    alerts: alertsCache.alerts,
    firedCheckpoints: speedWarningFiredCheckpoints,
    nowMs,
    routeCorridor,
    roadFor: routeCorridor ? undefined : roadFor,
  });
  if (!warning) return;

  try {
    // speakUrgentAsync, not speakAsync: on-device voice first, so the
    // 500m/200m checkpoint isn't spent waiting on a Google round-trip.
    const warningText = formatSpeedCameraWarning(warning.target.kind, warning.checkpoint, warning.confirmedSpeeding, warning.road);
    // Banner first: it is what a driver in Waze / Google Maps glances at.
    presentBanner({ kind: 'alert', title: warningText, body: warning.road && 'roadName' in warning.road ? warning.road.roadName : null });
    await speakUrgentAsync(warningText, {
      rate: settings.voiceRate,
      volume: settings.voiceVolume,
    });
    // Only consumed on success - this is a safety-critical warning, so a
    // TTS failure (network hiccup, on-device speech error) must not
    // permanently silence it for the rest of the trip. Leaving the
    // checkpoint unmarked lets selectSpeedCameraWarning() offer it again on
    // the next GPS update instead.
    // One warning covers every camera at that spot: SAPOL lists some sites
    // once per direction (e.g. sapol-113 / sapol-119 at the same corner),
    // which otherwise said the same sentence twice back to back.
    const markFired = (id: string) => {
      const fired = speedWarningFiredCheckpoints.get(id) ?? new Set<SpeedWarningCheckpoint>();
      fired.add(warning.checkpoint);
      speedWarningFiredCheckpoints.set(id, fired);
    };
    markFired(warning.target.id);
    for (const camera of cameras) {
      if (camera.id !== warning.target.id && haversineDistance(camera.position, warning.target.position) <= COLOCATED_CAMERA_M) {
        markFired(camera.id);
      }
    }
  } catch (error) {
    console.warn(`[speech] speed camera warning TTS failed for ${warning.target.id}`, error);
  }
}

/**
 * The single place a new driver position turns into "maybe fetch fresh
 * alerts, maybe speak one". Reads live settings and pushes to the trip
 * store itself (both are plain module-level stores, not React context,
 * so this works identically whether called from a hook's callback or a
 * background task with no React tree mounted at all). Only ever called
 * through handleDriverUpdate() above, which serializes it.
 */
async function handleDriverUpdateSerialized(driver: DriverState, nowMs: number): Promise<void> {
  // The position mirror was already written synchronously by
  // handleDriverUpdate() before this fix queued - nothing to redo here.
  const settings = useSettingsStore.getState();
  await pollIfDue(driver, nowMs, maxAlertDistanceMeters(settings.alertDistance));

  // Navigation's own position/step/ETA tracking and reroute detection run
  // unconditionally (a driver who muted audio still wants a live map and
  // ETA) - only the maneuver speech inside it respects masterMute, same as
  // every other speech path below. A no-op whenever navigation isn't
  // active. Deliberately ahead of the masterMute/low-speed early return
  // below so it isn't skipped by either.
  await updateNavigationForDriverUpdate(driver, nowMs, { masterMute: settings.masterMute });

  speedState = updateSpeedState(speedState, driver.speedKmh, nowMs);
  // Taken now so a muted (or passenger-speed) pass drops it rather than
  // saying a stale offer later; the banner, strip and card still show it.
  const rerouteLine = useRerouteStore.getState().takeSpeech();

  // "User is a passenger or on a train. Not solvable, but do not announce
  // below 15 km/h sustained." - data still stays fresh (pollIfDue above
  // ran regardless), only the speaking is suppressed.
  if (settings.masterMute || isSustainedLowSpeed(speedState, nowMs)) return;

  // Nav mode: gate hazard announcements to the active route's corridor
  // instead of the usual radius-around-the-car window - a hazard several km
  // up the road you're actually driving is worth an early mention, while
  // one just as close but off-route isn't (see selectAlerts.ts's
  // routeCorridor option). Cruising (no active route) is unaffected.
  const remainingRoutePolyline = isNavigationActive() ? getRemainingRoutePolyline() : null;
  const routeCorridor = remainingRoutePolyline
    ? { polyline: remainingRoutePolyline, corridorMeters: NAV_ROUTE_CORRIDOR_METERS }
    : undefined;

  const announceableSource = [...alertsCache.alerts, ...corridorAlerts, ...demoRideAlerts(driver.position)];
  const radiusFor = alertDistanceFor(settings.alertDistance);
  // Road matching (road/roadContextRuntime.ts) decides ahead / nearby /
  // behind. Pre-select with its wider cone, so an alert on your own road
  // past a bend can still be confirmed "ahead"; applyRoadContext narrows
  // "nearby" back to the usual 45 degrees and applies the 1km-closer
  // reminder rule on the final (along-road where known) distance. Nav mode
  // keeps its route-corridor selection and the unconfirmed wording.
  const roadLookup = (target: Parameters<typeof roadContextFor>[0]) => roadContextFor(target, driver, nowMs);
  const announceSettings = {
    enabledTypes: speakableTypesFromFilters(settings.categoriesEnabled, settings.alertTypeFilters),
    maxDistanceMeters: maxAlertDistanceMeters(settings.alertDistance),
    maxDistanceForType: radiusFor,
    maxBearingDiffDeg: routeCorridor ? undefined : BEHIND_BEARING_DEG,
    routeCorridor,
  };
  const candidates = routeCorridor
    ? selectAnnounceableAlerts(announceableSource, driver, announcerState.announcedDistances, nowMs, announceSettings)
    : applyRoadContext(
        selectAnnounceableAlerts(announceableSource, driver, new Map(), nowMs, announceSettings),
        roadLookup,
        radiusFor,
        announcerState.announcedDistances
      );
  announcerState = submitCandidates(announcerState, candidates);

  const result = await tick(
    announcerState,
    nowMs,
    { rate: settings.voiceRate, volume: settings.voiceVolume },
    // Real-time: push to the trip store the instant this is dispatched to
    // speech, not after the whole utterance finishes - otherwise the
    // on-screen card lags several seconds behind the voice.
    (entry) => {
      useTripStore.getState().pushAnnouncement(entry);
      const point = { latitude: entry.candidate.alert.latitude, longitude: entry.candidate.alert.longitude };
      presentBanner(alertBanner(entry, isOnRiddenRoute(point, useHandoffStore.getState())));
    }
  );
  announcerState = result.state;

  // Fetch Google audio for what's about to be spoken - the queue, and
  // alerts about to cross into the warn radius - before tick() reaches it,
  // so it plays with no network wait (speech/ttsAudioCache.ts).
  // Approaching alerts only peek at what road matching already knows (a
  // cached route they lie on) - no request until they're inside the radius.
  const approachingRaw = selectApproachingAlerts(
    announceableSource,
    driver,
    announcerState.announcedDistances,
    nowMs,
    announceSettings,
    (Math.max(0, driver.speedKmh) / 3.6) * (PREFETCH_HORIZON_MS / 1000)
  );
  const approaching = routeCorridor
    ? approachingRaw
    : applyRoadContextToApproaching(approachingRaw, (target) => peekRoadContext(target, driver, nowMs));
  prefetchSpeech(
    predictUpcomingAnnouncementTexts(announcerState.queue, approaching, driver, nowMs, Date.now())
  );

  if (rerouteLine) {
    try {
      await speakAsync(rerouteLine, { rate: settings.voiceRate, volume: settings.voiceVolume });
      console.log(`[reroute] said "${rerouteLine}"`);
    } catch (error) {
      console.warn('[reroute] failed to speak', error);
    }
  }

  await checkSpeedCameraWarning(driver, nowMs, settings, routeCorridor);
  await discloseRoadMatchingState(settings);
  await discloseLocationGaps(settings);
}

/**
 * The "Riding shotgun" strip over the nav app (Android overlay): rebuilt on
 * every fix - muted or not, since a muted driver needs it most - and only
 * passed on when it changes (overlay/overlayPresenter.ts).
 */
/** Above this, a handed-off ride counts as under way and the strip shows. */
const JOURNEY_START_SPEED_KMH = 10;
let journeyStartedAtMs: number | null = null;
/** Dev drive-test aid: EXPO_PUBLIC_BANNER_DEMO=1 shows the strip without
 * moving (the emulator's simulated GPS can't always drive). */
const OVERLAY_DEMO =
  typeof __DEV__ !== 'undefined' && __DEV__ && process.env.EXPO_PUBLIC_BANNER_DEMO === '1';

function noteJourneyStart(speedKmh: number, nowMs: number): void {
  if (useHandoffStore.getState().status !== 'riding') {
    journeyStartedAtMs = null;
    return;
  }
  if (journeyStartedAtMs === null && (speedKmh >= JOURNEY_START_SPEED_KMH || OVERLAY_DEMO)) {
    journeyStartedAtMs = nowMs;
    console.log(`[overlay] journey under way (${Math.round(speedKmh)} km/h) - strip on`);
  }
}

/** Ride just started (or the app needs it now): build from the last known
 * position instead of waiting for the next fix. */
export function refreshRideOverlay(): void {
  const trip = useTripStore.getState();
  noteJourneyStart(trip.driverSpeedKmh ?? 0, Date.now());
  updateRideOverlay(trip.driverPosition, Date.now());
}

/** Dev demo only (EXPO_PUBLIC_BANNER_DEMO=1): the sample police / camera /
 * crash / animal placed on a handed-off route, so a simulated drive
 * (scripts/dev/sim_drive.py) gets spoken alerts, banners and the strip. */
function demoRideAlerts(position: DriverState['position'] | null): WazeAlert[] {
  if (!OVERLAY_DEMO) return [];
  const ride = useHandoffStore.getState();
  return ride.status === 'riding' ? simulatedRideAlerts(position, ride.route?.polyline ?? null) : [];
}

/** Everything the ride's strip and reroute offers look at. */
function rideAlerts(position: DriverState['position'] | null): WazeAlert[] {
  // Dev demo only: sample police / camera / crash / closure on the route.
  return [...alertsCache.alerts, ...corridorAlerts, ...demoRideAlerts(position)];
}

function currentFeedState(nowMs: number) {
  const trip = useTripStore.getState();
  return feedStateFor({
    isOffline: trip.isOffline,
    fetchedAtMs: alertsCache.fetchedAtMs,
    pollMode: trip.pollMode,
    nowMs,
  });
}

function updateRideOverlay(position: DriverState['position'] | null, nowMs: number): void {
  const trip = useTripStore.getState();
  const ride = useHandoffStore.getState();
  const offer = useRerouteStore.getState().offer;
  presentOverlay(
    buildRideOverlay({
      ride,
      driver: position,
      alerts: rideAlerts(position),
      fixedCameras: trip.fixedCameras,
      feedState: currentFeedState(nowMs),
      journeyStartedAtMs,
      offer: offer
        ? {
            alertId: offer.alert.alert_id,
            point: { latitude: offer.alert.latitude, longitude: offer.alert.longitude },
            label: KIND_LABEL[offer.kind],
            cost: shortTimeCost(offer.detour.extraSeconds),
            animal: offer.kind === 'animal',
          }
        : null,
      nowMs,
    })
  );
}

// An offer appearing, answered or withdrawn changes the strip at once.
useRerouteStore.subscribe((state, previous) => {
  if (state.offer !== previous.offer) refreshRideOverlay();
});

/** Moving, and no fix for this long: the phone is holding location back
 * (Android refused the foreground service on a screen-off cold start and
 * is throttling the plain background request, or battery saver). Fixes
 * normally come every 3s; stopped at lights there are none by design
 * (10m distance filter), hence "moving" = the last fix was at speed. */
const LOCATION_GAP_MS = 20_000;
const LOCATION_GAP_MIN_SPEED_KMH = 20;
const LOCATION_GAP_RECOVERED_FIXES = 5;
const LOCATION_GAP_BANNER_MESSAGE = 'Location updates are being delayed by the phone - alerts may be late.';
const LOCATION_GAP_SPOKEN_NOTICE = 'Location updates are being delayed. Alerts may be late.';
let lastFixAtMs: number | null = null;
let lastFixSpeedKmh = 0;
let locationGapActive = false;
let locationGapNoticeSpoken = false;
let fixesSinceGap = 0;

function noteFixTiming(driver: DriverState, nowMs: number): void {
  if (lastFixAtMs !== null && nowMs - lastFixAtMs > LOCATION_GAP_MS && lastFixSpeedKmh >= LOCATION_GAP_MIN_SPEED_KMH) {
    console.warn(`[drive] location gap: ${Math.round((nowMs - lastFixAtMs) / 1000)}s without a fix while moving (${Math.round(lastFixSpeedKmh)}km/h)`);
    locationGapActive = true;
    fixesSinceGap = 0;
  } else if (locationGapActive && ++fixesSinceGap >= LOCATION_GAP_RECOVERED_FIXES) {
    console.log('[drive] location updates back to normal');
    locationGapActive = false;
  }
  lastFixAtMs = nowMs;
  lastFixSpeedKmh = driver.speedKmh;
}

/** Degraded confidence is always disclosed: say it on screen and once out
 * loud when location is being held back. */
async function discloseLocationGaps(settings: ReturnType<typeof useSettingsStore.getState>): Promise<void> {
  const store = useTripStore.getState();
  if (locationGapActive) {
    if (store.bannerMessage === null) store.setBannerMessage(LOCATION_GAP_BANNER_MESSAGE);
    if (!locationGapNoticeSpoken && !settings.masterMute) {
      locationGapNoticeSpoken = true;
      presentBanner(noticeBanner(LOCATION_GAP_BANNER_MESSAGE));
      try {
        await speakAsync(LOCATION_GAP_SPOKEN_NOTICE, { rate: settings.voiceRate, volume: settings.voiceVolume });
      } catch (error) {
        console.warn('[drive] failed to speak the location-gap notice', error);
      }
    }
  } else if (store.bannerMessage === LOCATION_GAP_BANNER_MESSAGE) {
    store.setBannerMessage(null);
  }
}

const ROAD_DEGRADED_BANNER_MESSAGE = "Road matching unavailable - alerts can't confirm what's ahead.";
const ROAD_DEGRADED_SPOKEN_NOTICE = 'Road matching is unavailable. Alerts will say nearby, not ahead.';
let roadDegradedNoticeSpoken = false;

/**
 * Degraded confidence is always disclosed (CLAUDE.md): when road matching
 * keeps failing, every alert falls back to "nearby" wording - say why, on
 * screen and once out loud, instead of letting the change pass silently.
 */
async function discloseRoadMatchingState(settings: ReturnType<typeof useSettingsStore.getState>): Promise<void> {
  const store = useTripStore.getState();
  if (isRoadMatchingDegraded()) {
    if (store.bannerMessage === null) store.setBannerMessage(ROAD_DEGRADED_BANNER_MESSAGE);
    if (!roadDegradedNoticeSpoken && !settings.masterMute) {
      roadDegradedNoticeSpoken = true;
      presentBanner(noticeBanner(ROAD_DEGRADED_BANNER_MESSAGE));
      console.warn(`[road] degraded - disclosing (${JSON.stringify(getRoadMatchingStats())})`);
      try {
        await speakAsync(ROAD_DEGRADED_SPOKEN_NOTICE, { rate: settings.voiceRate, volume: settings.voiceVolume });
      } catch (error) {
        console.warn('[road] failed to speak the degraded notice', error);
      }
    }
  } else {
    if (store.bannerMessage === ROAD_DEGRADED_BANNER_MESSAGE) store.setBannerMessage(null);
    if (roadDegradedNoticeSpoken) console.log('[road] recovered');
    roadDegradedNoticeSpoken = false;
  }
}

/**
 * Waits for a usable alerts cache before the briefing can select from it.
 * An already-populated cache (fetchedAtMs !== null - e.g. a fetch that
 * completed before this call, however unlikely on a true cold start) is
 * used immediately with no fetch at all. Otherwise this fetches with its
 * own short retry policy - independent of pollIfDue's cadence gating and
 * the multi-minute rate-limit backoff, both far too slow for a driver
 * waiting on the briefing to start - stopping the moment any attempt
 * succeeds, including one with zero alerts (a successful fetch, not a
 * failure). Surfaces BRIEFING_LOADING_BANNER_MESSAGE via the shared
 * bannerMessage slot if still waiting past BRIEFING_LOADING_BANNER_DELAY_MS,
 * and clears only that banner (checked by value, so a newer rate-limit,
 * offline, or background-location banner set in the meantime is left
 * alone) once done.
 *
 * Returns whether a usable cache exists by the end - true even if every
 * attempt in this call failed, as long as an earlier fetch already left
 * a cached result (applyFetchResult never clears alerts on failure, only
 * marks the cache stale), so the briefing can fall back to it.
 */
async function waitForBriefingAlerts(
  boundingBox: WazeBoundingBoxParams,
  signal: AbortSignal | undefined
): Promise<boolean> {
  if (alertsCache.fetchedAtMs !== null) return true;

  let loadingBannerShown = false;
  const bannerTimer = setTimeout(() => {
    if (signal?.aborted) return;
    useTripStore.getState().setBannerMessage(BRIEFING_LOADING_BANNER_MESSAGE);
    loadingBannerShown = true;
  }, BRIEFING_LOADING_BANNER_DELAY_MS);

  try {
    for (let attempt = 0; attempt < BRIEFING_MAX_FETCH_ATTEMPTS; attempt++) {
      if (signal?.aborted) break;

      const ok = await fetchAndApplyAlerts(boundingBox, Date.now());
      if (ok) break; // succeeded, even with zero alerts - stop immediately, no more retries

      const isLastAttempt = attempt === BRIEFING_MAX_FETCH_ATTEMPTS - 1;
      if (!isLastAttempt) {
        await delay(BRIEFING_FETCH_RETRY_INTERVAL_MS, signal);
      }
    }
  } finally {
    clearTimeout(bannerTimer);
    if (loadingBannerShown && useTripStore.getState().bannerMessage === BRIEFING_LOADING_BANNER_MESSAGE) {
      useTripStore.getState().setBannerMessage(null);
    }
  }

  return alertsCache.fetchedAtMs !== null;
}

export interface RunBriefingOptions {
  signal?: AbortSignal;
}

/**
 * The one-shot cold-start briefing: waits for a usable alerts cache (see
 * waitForBriefingAlerts) around driver.position - using
 * settings.briefingRadiusMeters, not the live-driving poll box, since the
 * briefing radius can be wider than the stationary poll box ever is -
 * then speaks the nearest qualifying alerts back to back via
 * speakBriefing. Deliberately does not touch selectAnnounceableAlerts or
 * tick, which stay live-driving only.
 *
 * Respects masterMute the same way handleDriverUpdate does (the cache
 * still refreshes; only speech is suppressed) and `signal` for
 * cancellation on unmount/teardown/lifecycle interruption - speakBriefing
 * and the retry/loading-banner wait above both already honour it.
 */
export async function runBriefing(
  driver: DriverState,
  nowMs: number,
  options: RunBriefingOptions = {}
): Promise<void> {
  const { signal } = options;
  const settings = useSettingsStore.getState();
  const boundingBox = radiusBoundingBox(driver.position, maxAlertDistanceMeters(settings.alertDistance));

  // The speed-camera warning speaks on the device voice; get its engine
  // out of cold start now rather than at the first 500m checkpoint.
  void warmUpDeviceVoice();
  // The empty-briefing line is fixed text - fetch it while the alerts load.
  if (!settings.masterMute) prefetchSpeech([NO_BRIEFING_ALERTS_MESSAGE]);

  // Radar UI mirror (Step 11) - so the map has a driver position to
  // center on right away, before the first handleDriverUpdate() call.
  useTripStore.getState().setDriverPosition(driver.position, driver.headingDeg, driver.speedKmh);

  const hasUsableAlerts = await waitForBriefingAlerts(boundingBox, signal);
  if (signal?.aborted) return;
  if (settings.masterMute) return;

  const fixture = BRIEFING_FIXTURE_ENABLED ? briefingFixtureAlerts(driver.position, Date.now()) : [];
  if (fixture.length > 0) console.log(`[briefing] fixture injected: ${fixture.length} synthetic alerts (drive-test build)`);
  const candidates = hasUsableAlerts || fixture.length > 0
    ? selectBriefingAlerts([...alertsCache.alerts, ...corridorAlerts, ...fixture], driver.position, Date.now(), {
        enabledTypes: speakableTypesFromFilters(settings.categoriesEnabled, settings.alertTypeFilters),
        radiusMeters: maxAlertDistanceMeters(settings.alertDistance),
        radiusForType: alertDistanceFor(settings.alertDistance),
      })
    : [];

  const speakOptions = { rate: settings.voiceRate, volume: settings.voiceVolume };

  if (candidates.length === 0) {
    if (signal?.aborted) return;
    try {
      await speakAsync(NO_BRIEFING_ALERTS_MESSAGE, speakOptions);
    } catch (error) {
      console.warn('[briefing] failed to speak the empty-briefing message', error);
    }
    return;
  }

  // Resolve each item's suburb before formatting anything: the sentence
  // names the suburb, and a lookup landing after the prefetch changed the
  // spoken text out from under it on a drive test ("Henley Beach Road,
  // Underdale" prefetched, "..., Torrensville" spoken). Bounded - a slow
  // lookup just means that item names Waze's own area instead.
  const suburbsStartedAtMs = Date.now();
  let suburbsResolved = 0;
  const waitCut = new AbortController();
  const onOuterAbort = () => waitCut.abort();
  signal?.addEventListener('abort', onOuterAbort);
  await Promise.race([
    Promise.all(
      candidates.map((c) =>
        prefetchSuburb({ latitude: c.alert.latitude, longitude: c.alert.longitude })
          .catch(() => {})
          .then(() => {
            suburbsResolved += 1;
          })
      )
    ),
    // nativeDelay: a JS timer would stall here on a screen-off cold start.
    nativeDelay(BRIEFING_SUBURB_WAIT_MS, waitCut.signal),
  ]);
  waitCut.abort(); // stop the silent clip if the suburbs won
  signal?.removeEventListener('abort', onOuterAbort);
  if (signal?.aborted) return;

  // Freeze every sentence now. A suburb that lands after the wait (above)
  // would otherwise change an item's text between the prefetch and the
  // moment it's spoken - the exact mismatch this wait exists to prevent.
  const texts = new Map(candidates.map((c) => [c.alert.alert_id, formatBriefingAlert(c)]));
  console.log(
    `[briefing] ${candidates.length} items, suburbs ${suburbsResolved}/${candidates.length} resolved in ${Date.now() - suburbsStartedAtMs}ms app=${appStateLabel()}: ` +
      [...texts.values()].map((t) => `"${t}"`).join(' | ')
  );

  // The whole briefing list is known up front: fetch every item now, so
  // each one after the first is ready by the time its turn comes.
  prefetchSpeech([...texts.values()]);

  const frozenText = (c: AnnounceableAlert) => texts.get(c.alert.alert_id) ?? formatBriefingAlert(c);
  announcerState = await speakBriefing(announcerState, candidates, frozenText, {
    speakOptions,
    signal,
    onItemSpoken: (entry) => useTripStore.getState().pushAnnouncement(entry),
    delayFn: nativeDelay,
  });
}
