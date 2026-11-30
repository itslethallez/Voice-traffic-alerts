import type { VercelRequest, VercelResponse } from '../lib/vercel-types';
import { upsertAlert } from '../lib/upsertAlert';
import { withSentry, captureException } from '../lib/sentry';
import { notifyNewAlert } from '../lib/notify';
import {
  AlertSourceSchema,
  NormalizedAlertSchema,
  type AlertSource,
} from '../../shared/alert-schema';

/**
 * The single write path into the `alerts` table: every source (crowd API
 * mirror, police notice scraper, fixed-camera load, Facebook agent, user
 * reports) posts here, and this is where the shared Zod schema is enforced -
 * a payload that fails validation never reaches Postgres.
 *
 * Auth is a per-source shared secret in the x-ingest-secret header: the
 * presented secret is matched against the source -> env-var table below,
 * so a credential proves WHICH source its holder may write. One source's
 * secret can neither inject rows claiming another source nor (via the
 * upsert's WHERE clause) overwrite another source's rows by id. The
 * callers are server-to-server (QStash-triggered jobs, scheduled
 * scripts), not app clients - user reports keep going through
 * api/reports.ts, which has its own deviceId rate limiting and never
 * touches this endpoint. Fails closed: a source with no secret
 * configured accepts nothing. Keep the per-source secrets distinct -
 * if a value were configured for two sources it would resolve to the
 * first match.
 */
const SOURCE_INGEST_SECRET_ENV: Record<AlertSource, string> = {
  crowd_api: 'INGEST_SECRET_CROWD_API',
  police_notice: 'INGEST_SECRET_POLICE_NOTICE',
  fixed_db: 'INGEST_SECRET_FIXED_DB',
  fb_agent: 'INGEST_SECRET_FB_AGENT',
  user_report: 'INGEST_SECRET_USER_REPORT',
  official: 'INGEST_SECRET_OFFICIAL',
};

/** Resolves the presented secret to the single source it authorizes, or
 * null when it matches no configured secret. The secret itself determines
 * identity - there is no claimed-source header for a caller to lie with. */
function resolveIngestSource(header: string | string[] | undefined): AlertSource | null {
  const secret = Array.isArray(header) ? header[0] : header;
  if (!secret) return null;
  for (const source of AlertSourceSchema.options) {
    const expected = process.env[SOURCE_INGEST_SECRET_ENV[source]];
    if (expected && secret === expected) return source;
  }
  return null;
}

async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const callerSource = resolveIngestSource(req.headers['x-ingest-secret']);
  if (!callerSource) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const parsed = NormalizedAlertSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid alert payload', issues: parsed.error.issues });
    return;
  }
  const alert = parsed.data;

  // The credential proved one source; the payload must be that source.
  // 403, not 401: authentication succeeded, the authorization doesn't
  // cover what was asked for.
  if (alert.source !== callerSource) {
    res.status(403).json({ error: `x-ingest-secret is not authorized for source "${alert.source}"` });
    return;
  }

  try {
    // Shared with the official-feed runner: see lib/upsertAlert.ts for the
    // ON CONFLICT / same-source rules.
    const result = await upsertAlert(alert);
    // A conflicting id whose row belongs to a different source hits the
    // ON CONFLICT but fails the WHERE - no row is written. That's a
    // refused cross-source overwrite, not a success: say so explicitly.
    if (!result) {
      res.status(409).json({ error: 'Alert id belongs to a different source' });
      return;
    }
    if (result.inserted) await notifyNewAlert(result.row);
    res.status(result.inserted ? 201 : 200).json(result.row);
  } catch (error) {
    captureException(error);
    console.error('[api/ingest] insert failed', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

export default withSentry(handler);
