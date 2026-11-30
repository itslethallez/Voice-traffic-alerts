import type { VercelRequest, VercelResponse } from '../../lib/vercel-types';
import { closeMissingOfficial, upsertAlert } from '../../lib/upsertAlert';
import { getRedis } from '../../lib/redis';
import { verifyQstashSignature } from '../../lib/qstashVerify';
import { captureException, withSentry } from '../../lib/sentry';
import { fetchNswHazards, NSW_AUTHORITY } from '../../sources/nswHazards';

/**
 * POST /api/feeds/official - Stage 6 official-feed runner ([feed:nsw]...).
 *
 * Triggered by a QStash schedule every 1-2 minutes (owner decision 30 Nov
 * 2026): ingestion stays queue/schedule-driven, never inline in an app
 * request. Each run fetches the state feeds, validates every item against
 * the shared alert schema (inside the source mappers), upserts through the
 * same write path as POST /api/ingest, and closes the authority's alerts
 * that dropped out of its feed.
 *
 * Feed health per state goes to Redis (`feedhealth:<state>`) so the app can
 * say "NSW alerts not updating" instead of going quiet. A run where every
 * layer failed returns 502, so QStash records a failure and the watchdog
 * sees it.
 */
export const FEED_HEALTH_TTL_SECONDS = 60 * 60;

export interface FeedHealth {
  state: string;
  status: 'ok' | 'partial' | 'down';
  at: string;
  alerts: number;
  failed: string[];
}

async function recordHealth(health: FeedHealth): Promise<void> {
  try {
    await getRedis().set(`feedhealth:${health.state}`, health, { ex: FEED_HEALTH_TTL_SECONDS });
  } catch (error) {
    console.warn('[feed] could not record feed health', error);
  }
}

async function runNsw(nowMs: number): Promise<FeedHealth> {
  const run = await fetchNswHazards(nowMs);
  const total = 4;
  let written = 0;
  let refused = 0;
  for (const alert of run.alerts) {
    const result = await upsertAlert(alert);
    if (result) written += 1;
    else refused += 1;
  }
  let closed = 0;
  // Only a complete run may close alerts; a failed layer leaves its alerts
  // to lapse on their rolling expiry instead.
  if (run.failedLayers.length === 0) {
    closed = await closeMissingOfficial(NSW_AUTHORITY, run.alerts.map((alert) => alert.id as string));
  }
  const status: FeedHealth['status'] =
    run.failedLayers.length === 0 ? 'ok' : run.failedLayers.length === total ? 'down' : 'partial';
  console.log(
    `[feed:nsw] ${status} alerts=${run.alerts.length} written=${written} refused=${refused} closed=${closed}` +
      (run.failedLayers.length ? ` failed=${run.failedLayers.join(',')}` : '')
  );
  return { state: 'nsw', status, at: new Date(nowMs).toISOString(), alerts: run.alerts.length, failed: run.failedLayers };
}

async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const signed = verifyQstashSignature(req.headers['upstash-signature'], [
    process.env.QSTASH_CURRENT_SIGNING_KEY,
    process.env.QSTASH_NEXT_SIGNING_KEY,
  ]);
  if (!signed) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const nowMs = Date.now();
  const results: FeedHealth[] = [];
  try {
    results.push(await runNsw(nowMs));
  } catch (error) {
    captureException(error);
    console.error('[feed:nsw] run failed', error);
    results.push({ state: 'nsw', status: 'down', at: new Date(nowMs).toISOString(), alerts: 0, failed: ['run'] });
  }
  for (const health of results) await recordHealth(health);

  const allDown = results.every((health) => health.status === 'down');
  if (allDown) captureException(new Error(`[feed] every official feed down: ${results.map((h) => h.state).join(',')}`));
  res.status(allDown ? 502 : 200).json(results);
}

export default withSentry(handler);
