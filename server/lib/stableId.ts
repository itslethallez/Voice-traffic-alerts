import { createHash } from 'node:crypto';

/**
 * A UUID (v5-style, SHA-1) derived from a string key, so a feed item that is
 * re-published on every run ("nsw:incident:95130") always maps to the same
 * alerts row and is upserted, never duplicated.
 */
export function stableUuid(key: string): string {
  const hash = createHash('sha1').update(`shotgun:${key}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
