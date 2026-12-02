import { SmsProviderError } from '../sms-provider-error';
import { FakeDevsmsServer } from './devsms-server.fake';
import { DevsmsSmsProvider, devsmsServiceName } from './devsms-sms.provider';

const KEY = 'tok_test_secret_key';
const OTP = { code: '123456', kind: 'login', brand: 'Mant' } as const;
const META = { messageId: 'msg-1', idempotencyKey: 'key-1', otp: OTP };
const SENT = {
  success: true,
  message: 'ok',
  data: {
    sms_id: 126,
    request_id: 'r-1',
    status: 'sent',
    parts_count: 1,
    total_cost: 200,
    balance: 4600,
    type: 'universal_otp',
  },
};
const NAME_REJECTED = {
  success: false,
  error: 'name refused',
  charged: false,
  reject_streak: 3,
  remaining_attempts: 17,
};

describe('DevsmsSmsProvider', () => {
  const env = { ...process.env };
  let fake: FakeDevsmsServer;
  const provider = new DevsmsSmsProvider();

  beforeEach(async () => {
    fake = await new FakeDevsmsServer().start();
    process.env = {
      ...env,
      DEVSMS_API_KEY: KEY,
      DEVSMS_BASE_URL: fake.url,
      DEVSMS_WEBHOOK_SECRET: 'w'.repeat(32),
      PUBLIC_API_URL: 'https://api.xmenu.uz',
    };
  });
  afterEach(() => fake.stop());
  afterAll(() => {
    process.env = env;
  });

  it('posts a universal OTP: phone without +, template by kind, name, code, callback; the token as Bearer', async () => {
    fake.on('POST /sms/send', { body: SENT });
    await expect(
      provider.send('+998901234567', 'ignored text', META),
    ).resolves.toEqual({
      providerId: '126',
      status: 'SENT',
      parts: 1,
      cost: 200,
      delayed: false,
    });
    const [call] = fake.callsTo('POST /sms/send');
    expect(call.body).toEqual({
      phone: '998901234567',
      type: 'universal_otp',
      template_type: 4,
      service_name: 'Mant',
      otp_code: '123456',
      callback_url: `https://api.xmenu.uz/sms/devsms/${'w'.repeat(32)}`,
    });
    expect(call.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it.each([
    ['confirm', 1],
    ['reset', 2],
    ['register', 3],
    ['login', 4],
  ] as const)('kind %s is template_type %s', async (kind, type) => {
    fake.on('POST /sms/send', { body: SENT });
    await provider.send('+998901234567', 't', {
      ...META,
      otp: { ...OTP, kind },
    });
    expect(fake.callsTo('POST /sms/send')[0].body.template_type).toBe(type);
  });

  it('sends no callback without a webhook secret or an https API address', async () => {
    fake.on('POST /sms/send', { body: SENT });
    delete process.env.DEVSMS_WEBHOOK_SECRET;
    await provider.send('+998901234567', 't', META);
    process.env.DEVSMS_WEBHOOK_SECRET = 'w'.repeat(32);
    process.env.PUBLIC_API_URL = 'http://localhost:4000';
    await provider.send('+998901234567', 't', META);
    expect(
      fake.callsTo('POST /sms/send').map((c) => c.body.callback_url),
    ).toEqual([undefined, undefined]);
  });

  it('a message without a code is refused before any request', async () => {
    const err = await provider
      .send('+998901234567', 'free text', { ...META, otp: undefined })
      .catch((e) => e);
    expect(err).toMatchObject({ reason: 'rejected', providerCode: 'not_otp' });
    expect(fake.calls).toHaveLength(0);
  });

  it('a refused service name is tried once more as Xmenu', async () => {
    let n = 0;
    fake.on('POST /sms/send', () =>
      n++ === 0 ? { status: 403, body: NAME_REJECTED } : { body: SENT },
    );
    await expect(
      provider.send('+998901234567', 't', META),
    ).resolves.toMatchObject({ providerId: '126' });
    expect(
      fake.callsTo('POST /sms/send').map((c) => c.body.service_name),
    ).toEqual(['Mant', 'Xmenu']);
  });

  it('Xmenu refused as well: content_blocked, no third try', async () => {
    fake.on('POST /sms/send', { status: 403, body: NAME_REJECTED });
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toMatchObject({
      reason: 'content_blocked',
      providerCode: 'service_name_rejected',
    });
    expect(fake.callsTo('POST /sms/send')).toHaveLength(2);

    fake.calls.length = 0;
    await provider
      .send('+998901234567', 't', {
        ...META,
        otp: { ...OTP, brand: 'Xmenu' },
      })
      .catch(() => undefined);
    expect(fake.callsTo('POST /sms/send')).toHaveLength(1);
  });

  it('a connection dropped before any answer is not retried (no idempotency key to make it safe)', async () => {
    fake.on('POST /sms/send', 'drop');
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toBeInstanceOf(SmsProviderError);
    expect(err.reason).toBe('unavailable');
    expect(fake.callsTo('POST /sms/send')).toHaveLength(1);
  });

  it.each([
    [401, { success: false, error: 'x' }, 'auth'],
    [403, { success: false, error_code: 'forbidden' }, 'forbidden'],
    [
      403,
      { success: false, charged: false, blocked_until: '2026-12-03 10:00:00' },
      'forbidden',
    ],
    [400, { success: false, error: 'bad phone' }, 'rejected'],
    [429, { success: false }, 'limit'],
    [500, { success: false }, 'unavailable'],
    [503, { success: false }, 'unavailable'],
  ])('HTTP %s %j → %s, sent once', async (status, body, reason) => {
    fake.on('POST /sms/send', { status, body });
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toBeInstanceOf(SmsProviderError);
    expect(err.reason).toBe(reason);
    expect(err.status).toBe(status);
    expect(err.retryable).toBe(reason === 'unavailable');
    expect(fake.callsTo('POST /sms/send')).toHaveLength(1);
  });

  it('the error never carries the token, the phone or the code', async () => {
    fake.on('POST /sms/send', {
      status: 403,
      body: { success: false, error_code: 'token_locked_by_plan' },
    });
    const err = await provider
      .send('+998901234567', 't', META)
      .catch((e: unknown) => e);
    const dump = `${String(err)} ${JSON.stringify(err)} ${(err as Error).stack}`;
    expect(dump).toContain('token_locked_by_plan');
    expect(dump).not.toMatch(/tok_test|998901234567|123456/);
  });

  it('without a key nothing is sent', async () => {
    delete process.env.DEVSMS_API_KEY;
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toMatchObject({ reason: 'auth' });
    expect(fake.calls).toHaveLength(0);
  });

  it('reads one message and the balance', async () => {
    fake
      .on('GET /sms/status?sms_id=126', {
        body: { success: true, data: { sms_id: 126, status: 'delivered' } },
      })
      .on('GET /balance', {
        body: { success: true, data: { balance: 25000 } },
      });
    await expect(provider.getMessage('126')).resolves.toEqual({
      id: '126',
      status: 'DELIVERED',
    });
    await expect(provider.getBalance()).resolves.toEqual({ balance: 25000 });
    expect(
      fake.calls.every((c) => c.headers.authorization === `Bearer ${KEY}`),
    ).toBe(true);
  });
});

describe('devsmsServiceName', () => {
  it.each([
    ['Mant', 'Mant'],
    ["Choyxona o'tkir", 'Choyxona otkir'],
    ['Кафе «Лето»', 'Кафе Лето'],
    ['Pizza.uz 24-7', 'Pizza.uz 24-7'],
    ['A', 'Xmenu'],
    ["''", 'Xmenu'],
    ['', 'Xmenu'],
  ])('%j → %j', (brand, expected) => {
    expect(devsmsServiceName(brand)).toBe(expected);
  });
});
