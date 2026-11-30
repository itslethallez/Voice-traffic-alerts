import { createHmac } from 'node:crypto';

jest.mock('../../lib/db', () => ({ sql: jest.fn() }));
jest.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  captureException: jest.fn(),
}));
const redisSet = jest.fn().mockResolvedValue('OK');
jest.mock('../../lib/redis', () => ({ getRedis: () => ({ set: redisSet }) }));
jest.mock('../../lib/upsertAlert', () => ({
  upsertAlert: jest.fn(async (alert: { id: string }) => ({ row: alert, inserted: true })),
  closeMissingOfficial: jest.fn(async () => 2),
}));
jest.mock('../../sources/nswHazards', () => ({
  NSW_AUTHORITY: 'Transport for NSW',
  fetchNswHazards: jest.fn(),
}));

import handler from '../feeds/official';
import { verifyQstashSignature } from '../../lib/qstashVerify';
import { closeMissingOfficial, upsertAlert } from '../../lib/upsertAlert';
import { fetchNswHazards } from '../../sources/nswHazards';

const KEY = 'sig_test_current';

function token(claims: Record<string, unknown>, key = KEY): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = createHmac('sha256', key).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

const now = Math.floor(Date.now() / 1000);
const good = () => token({ iss: 'Upstash', nbf: now - 5, exp: now + 300 });

function response() {
  const res = { statusCode: 0, body: undefined as unknown, status(code: number) { res.statusCode = code; return res; }, json(body: unknown) { res.body = body; return res; } };
  return res;
}

describe('verifyQstashSignature', () => {
  it('accepts a current- or next-key token from Upstash inside its window', () => {
    expect(verifyQstashSignature(good(), [KEY, undefined], now)).toBe(true);
    expect(verifyQstashSignature(token({ iss: 'Upstash', exp: now + 60 }, 'next'), [KEY, 'next'], now)).toBe(true);
  });

  it('refuses wrong key, wrong issuer, expired, missing, or no keys configured', () => {
    expect(verifyQstashSignature(token({ iss: 'Upstash' }, 'other'), [KEY], now)).toBe(false);
    expect(verifyQstashSignature(token({ iss: 'Someone' }), [KEY], now)).toBe(false);
    expect(verifyQstashSignature(token({ iss: 'Upstash', exp: now - 600 }), [KEY], now)).toBe(false);
    expect(verifyQstashSignature(undefined, [KEY], now)).toBe(false);
    expect(verifyQstashSignature(good(), [undefined, ''], now)).toBe(false);
  });
});

describe('POST /api/feeds/official', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.QSTASH_CURRENT_SIGNING_KEY = KEY;
  });

  it('refuses an unsigned call', async () => {
    const res = response();
    await handler({ method: 'POST', headers: {}, query: {} } as never, res as never);
    expect(res.statusCode).toBe(401);
    expect(fetchNswHazards).not.toHaveBeenCalled();
  });

  it('writes every alert, closes cleared ones, and records health', async () => {
    (fetchNswHazards as jest.Mock).mockResolvedValue({ alerts: [{ id: 'a' }, { id: 'b' }], failedLayers: [] });
    const res = response();
    await handler({ method: 'POST', headers: { 'upstash-signature': good() }, query: {} } as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(upsertAlert).toHaveBeenCalledTimes(2);
    expect(closeMissingOfficial).toHaveBeenCalledWith('Transport for NSW', ['a', 'b']);
    expect(redisSet).toHaveBeenCalledWith('feedhealth:nsw', expect.objectContaining({ status: 'ok', alerts: 2 }), expect.anything());
  });

  it('never closes alerts after a partial run', async () => {
    (fetchNswHazards as jest.Mock).mockResolvedValue({ alerts: [{ id: 'a' }], failedLayers: ['fire-open'] });
    const res = response();
    await handler({ method: 'POST', headers: { 'upstash-signature': good() }, query: {} } as never, res as never);
    expect(closeMissingOfficial).not.toHaveBeenCalled();
    expect(redisSet).toHaveBeenCalledWith('feedhealth:nsw', expect.objectContaining({ status: 'partial' }), expect.anything());
  });

  it('returns 502 when every feed is down, so QStash and the watchdog see it', async () => {
    (fetchNswHazards as jest.Mock).mockRejectedValue(new Error('network'));
    const res = response();
    await handler({ method: 'POST', headers: { 'upstash-signature': good() }, query: {} } as never, res as never);
    expect(res.statusCode).toBe(502);
    expect(redisSet).toHaveBeenCalledWith('feedhealth:nsw', expect.objectContaining({ status: 'down' }), expect.anything());
  });
});
