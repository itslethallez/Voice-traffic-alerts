import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifies the `Upstash-Signature` header QStash puts on every delivery: a
 * JWT (HS256) signed with the project's current or next signing key, issuer
 * "Upstash", inside its nbf/exp window. Written out here instead of adding
 * the QStash SDK - it's the only part of it we need.
 *
 * Fails closed: no signing keys configured means nothing is accepted.
 * The runner takes no body, so the body-hash claim isn't needed: a replayed
 * or forged request can at worst make the server re-fetch a public feed.
 */
export function verifyQstashSignature(
  signature: string | string[] | undefined,
  keys: readonly (string | undefined)[],
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  const token = Array.isArray(signature) ? signature[0] : signature;
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [header, payload, sig] = parts;
  const signingKeys = keys.filter((key): key is string => typeof key === 'string' && key.length > 0);
  if (signingKeys.length === 0) return false;

  const presented = Buffer.from(sig, 'base64url');
  const signedOk = signingKeys.some((key) => {
    const expected = createHmac('sha256', key).update(`${header}.${payload}`).digest();
    return expected.length === presented.length && timingSafeEqual(expected, presented);
  });
  if (!signedOk) return false;

  try {
    const head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { alg?: string };
    if (head.alg !== 'HS256') return false;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      iss?: string;
      exp?: number;
      nbf?: number;
    };
    if (claims.iss !== 'Upstash') return false;
    // A minute of clock skew either way.
    if (typeof claims.exp === 'number' && nowSeconds > claims.exp + 60) return false;
    if (typeof claims.nbf === 'number' && nowSeconds < claims.nbf - 60) return false;
    return true;
  } catch {
    return false;
  }
}
