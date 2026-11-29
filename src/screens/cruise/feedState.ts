import { STATIONARY_POLL_INTERVAL_MS } from '../../engine/constants';
import type { PollReason } from '../../engine/types';

/** How fresh the alert feed is - drives the status pill's dot and words. */
export type FeedState = 'live' | 'stale' | 'paused' | 'offline';

/** While moving the feed polls every 45s; three minutes without a
 * successful fetch means something is wrong. */
export const MOVING_STALE_AFTER_MS = 3 * 60_000;
/** Parked, it polls every 5 min - allow one missed poll's slack past that
 * before calling it stale, so a normal parked cycle never false-alarms. */
export const STATIONARY_STALE_AFTER_MS = STATIONARY_POLL_INTERVAL_MS + 2 * 60_000;

/**
 * Feed state for the Cruise status pill. CLAUDE.md: degraded confidence is
 * always disclosed - 'paused' is still a degraded state (the alerts are as
 * old as the last fetch), it just says why instead of looking broken.
 */
export function feedStateFor(input: {
  isOffline: boolean;
  fetchedAtMs: number | null;
  pollMode: PollReason | null;
  nowMs: number;
}): FeedState {
  if (input.isOffline) return 'offline';
  if (input.pollMode === 'paused') return 'paused';
  if (input.fetchedAtMs === null) return 'live';
  const staleAfter = input.pollMode === 'stationary' ? STATIONARY_STALE_AFTER_MS : MOVING_STALE_AFTER_MS;
  return input.nowMs - input.fetchedAtMs > staleAfter ? 'stale' : 'live';
}
