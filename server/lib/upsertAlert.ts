import { sql } from './db';
import type { NormalizedAlert } from '../../shared/alert-schema';

export interface UpsertedAlert {
  id: string;
  type: NormalizedAlert['type'];
  lat: number;
  lng: number;
  radius_m: number;
  confidence: number;
  source: NormalizedAlert['source'];
  first_seen: string;
  expires_at: string;
  corroboration_count: number;
  street: string | null;
  subtype: string | null;
  authority: string | null;
}

/**
 * The one INSERT into `alerts`, shared by POST /api/ingest and the
 * official-feed runner (api/feeds/official.ts). Callers must have run the
 * alert through NormalizedAlertSchema first - nothing reaches Postgres
 * unvalidated.
 *
 * ON CONFLICT on the PK is what makes caller-supplied deterministic ids
 * useful: a re-published item refreshes its row instead of duplicating it.
 * The WHERE clause confines the update to same-source rows, so a conflicting
 * id on another source's row is refused (returns null) rather than
 * overwritten. `xmax = 0` tells the insert path from the update path so
 * only genuinely new alerts fan out.
 */
export async function upsertAlert(
  alert: NormalizedAlert
): Promise<{ row: UpsertedAlert; inserted: boolean } | null> {
  const rows = await sql`
    INSERT INTO alerts (id, type, location, radius_m, confidence, source, first_seen, expires_at, corroboration_count, street, subtype, authority)
    VALUES (
      COALESCE(${alert.id ?? null}::uuid, gen_random_uuid()),
      ${alert.type},
      ST_SetSRID(ST_MakePoint(${alert.lng}, ${alert.lat}), 4326)::geography,
      ${alert.radius_m},
      ${alert.confidence},
      ${alert.source},
      ${alert.first_seen},
      ${alert.expires_at},
      ${alert.corroboration_count},
      ${alert.street ?? null},
      ${alert.subtype ?? null},
      ${alert.authority ?? null}
    )
    ON CONFLICT (id) DO UPDATE SET
      type = EXCLUDED.type,
      location = EXCLUDED.location,
      radius_m = EXCLUDED.radius_m,
      confidence = EXCLUDED.confidence,
      source = EXCLUDED.source,
      first_seen = EXCLUDED.first_seen,
      expires_at = EXCLUDED.expires_at,
      corroboration_count = EXCLUDED.corroboration_count,
      street = EXCLUDED.street,
      subtype = EXCLUDED.subtype,
      authority = EXCLUDED.authority
    WHERE alerts.source = EXCLUDED.source
    RETURNING
      id,
      type,
      ST_Y(location::geometry) AS lat,
      ST_X(location::geometry) AS lng,
      radius_m,
      confidence,
      source,
      first_seen,
      expires_at,
      corroboration_count,
      street,
      subtype,
      authority,
      (xmax = 0) AS inserted
  `;
  if (rows.length === 0) return null;
  const { inserted, ...row } = rows[0] as UpsertedAlert & { inserted: boolean };
  return { row, inserted };
}

/**
 * Closes an authority's official alerts that are no longer in its feed
 * (the agency cleared them): expires_at = now(), so they drop out of every
 * corridor query at once. Only called after a run where every layer of
 * that feed loaded - a failed layer must never wipe live alerts.
 */
export async function closeMissingOfficial(authority: string, liveIds: readonly string[]): Promise<number> {
  const rows = await sql`
    UPDATE alerts SET expires_at = now()
    WHERE source = 'official'
      AND authority = ${authority}
      AND expires_at > now()
      AND NOT (id = ANY(${liveIds as string[]}::uuid[]))
    RETURNING id
  `;
  return rows.length;
}
