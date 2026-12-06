import { createHash } from 'crypto';
import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import {
  clickAuthHeader,
  clickPaymentStatus,
  clickReversePayment,
} from './click-api';

const CFG = {
  merchantId: 'm-1',
  serviceId: 's 1',
  merchantUserId: 'u-1',
  secretKey: 'SECRET',
};

describe('Click Merchant API client', () => {
  let server: Server;
  let seen: IncomingMessage[];
  let answer: (req: IncomingMessage) => { status: number; body: string };

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(req);
      const a = answer(req);
      res.writeHead(a.status, { 'Content-Type': 'application/json' });
      res.end(a.body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.CLICK_MERCHANT_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(async () => {
    delete process.env.CLICK_MERCHANT_API_BASE_URL;
    await new Promise((r) => server.close(r));
  });
  beforeEach(() => {
    seen = [];
    answer = () => ({ status: 200, body: '{"error_code":0}' });
  });

  it('Auth = merchant_user_id:sha1(timestamp + secret):timestamp', () => {
    const digest = createHash('sha1').update('1700000000SECRET').digest('hex');
    expect(clickAuthHeader(CFG, 1700000000)).toBe(`u-1:${digest}:1700000000`);
  });

  it('status is GET and reversal DELETE on the documented paths, with the Auth header', async () => {
    await clickPaymentStatus(CFG, '42');
    await clickReversePayment(CFG, '42');
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /v2/merchant/payment/status/s%201/42',
      'DELETE /v2/merchant/payment/reversal/s%201/42',
    ]);
    expect(seen[0].headers.auth).toMatch(/^u-1:[0-9a-f]{40}:\d+$/);
    expect(seen[0].headers.accept).toBe('application/json');
  });

  it('any HTTP status comes back as an answer, not an exception', async () => {
    answer = () => ({ status: 503, body: '{"error_code":-1}' });
    await expect(clickReversePayment(CFG, '42')).resolves.toEqual({
      httpStatus: 503,
      body: { error_code: -1 },
    });
  });

  it('no answer: httpStatus null and a short error without the request (the Auth digest stays out)', async () => {
    process.env.CLICK_MERCHANT_API_BASE_URL = 'http://127.0.0.1:1';
    try {
      const r = await clickPaymentStatus(CFG, '42');
      expect(r.httpStatus).toBeNull();
      expect(r.error).toBeTruthy();
      expect(JSON.stringify(r)).not.toContain('u-1:');
    } finally {
      process.env.CLICK_MERCHANT_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  });
});
