import { feedStateFor, MOVING_STALE_AFTER_MS, STATIONARY_STALE_AFTER_MS } from '../feedState';

const NOW = 10_000_000;

describe('feedStateFor', () => {
  it('offline wins over everything', () => {
    expect(feedStateFor({ isOffline: true, fetchedAtMs: NOW, pollMode: 'paused', nowMs: NOW })).toBe('offline');
  });

  it('a parked pause says paused, however old the last fetch', () => {
    expect(feedStateFor({ isOffline: false, fetchedAtMs: NOW - 20 * 60_000, pollMode: 'paused', nowMs: NOW })).toBe(
      'paused'
    );
  });

  it('parked (5 min polls) is not stale at 4 min - the old false alarm', () => {
    expect(feedStateFor({ isOffline: false, fetchedAtMs: NOW - 4 * 60_000, pollMode: 'stationary', nowMs: NOW })).toBe(
      'live'
    );
    expect(
      feedStateFor({ isOffline: false, fetchedAtMs: NOW - STATIONARY_STALE_AFTER_MS - 1, pollMode: 'stationary', nowMs: NOW })
    ).toBe('stale');
  });

  it('moving goes stale after three minutes without a fetch', () => {
    expect(
      feedStateFor({ isOffline: false, fetchedAtMs: NOW - MOVING_STALE_AFTER_MS - 1, pollMode: 'moving', nowMs: NOW })
    ).toBe('stale');
    expect(feedStateFor({ isOffline: false, fetchedAtMs: NOW - 60_000, pollMode: 'moving', nowMs: NOW })).toBe('live');
  });
});
