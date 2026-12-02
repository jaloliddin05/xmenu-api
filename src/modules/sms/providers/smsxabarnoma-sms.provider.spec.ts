import { SmsProviderError } from '../sms-provider-error';
import { FakeSmsxabarnomaServer } from './smsxabarnoma-server.fake';
import { SmsxabarnomaSmsProvider } from './smsxabarnoma-sms.provider';

const KEY = 'sk_test_secret_key';
const META = { messageId: 'msg-1', idempotencyKey: 'key-1' };
const SENT = {
  id: 'sx-1',
  phone: '998901234567',
  parts: 1,
  cost: 150,
  status: 'QUEUED',
  externalId: 'msg-1',
  idempotencyKey: 'key-1',
  duplicate: false,
};

describe('SmsxabarnomaSmsProvider', () => {
  const env = { ...process.env };
  let fake: FakeSmsxabarnomaServer;
  const provider = new SmsxabarnomaSmsProvider();

  beforeEach(async () => {
    fake = await new FakeSmsxabarnomaServer().start();
    process.env = {
      ...env,
      SMSXABARNOMA_API_KEY: KEY,
      SMSXABARNOMA_BASE_URL: fake.url,
      SMSXABARNOMA_WEBHOOK_SECRET: 'w'.repeat(32),
      PUBLIC_API_URL: 'https://api.xmenu.uz',
    };
  });
  afterEach(() => fake.stop());
  afterAll(() => {
    process.env = env;
  });

  it('posts the phone without +, the text, our id and the callback; key and Idempotency-Key in headers', async () => {
    fake.on('POST /sms/send', { body: SENT });
    await expect(
      provider.send('+998901234567', 'Код входа Mant: 123456', META),
    ).resolves.toEqual({
      providerId: 'sx-1',
      status: 'QUEUED',
      parts: 1,
      cost: 150,
      delayed: false,
    });
    const [call] = fake.callsTo('POST /sms/send');
    expect(call.body).toEqual({
      phone: '998901234567',
      text: 'Код входа Mant: 123456',
      externalId: 'msg-1',
      callbackUrl: `https://api.xmenu.uz/sms/smsxabarnoma/${'w'.repeat(32)}`,
    });
    expect(call.headers['x-api-key']).toBe(KEY);
    expect(call.headers['idempotency-key']).toBe('key-1');
  });

  it('sends no callback without a webhook secret or an https API address', async () => {
    fake.on('POST /sms/send', { body: SENT });
    delete process.env.SMSXABARNOMA_WEBHOOK_SECRET;
    await provider.send('+998901234567', 't', META);
    process.env.SMSXABARNOMA_WEBHOOK_SECRET = 'w'.repeat(32);
    process.env.PUBLIC_API_URL = 'http://localhost:4000';
    await provider.send('+998901234567', 't', META);
    expect(
      fake.callsTo('POST /sms/send').map((c) => c.body.callbackUrl),
    ).toEqual([undefined, undefined]);
  });

  it('PENDING_REVIEW is delayed; a duplicate is a success', async () => {
    fake.on('POST /sms/send', {
      body: { ...SENT, status: 'PENDING_REVIEW', duplicate: true },
    });
    await expect(
      provider.send('+998901234567', 't', META),
    ).resolves.toMatchObject({ status: 'PENDING_REVIEW', delayed: true });
  });

  it('a connection dropped before any answer is sent once more with the same Idempotency-Key', async () => {
    let n = 0;
    fake.on('POST /sms/send', () => (n++ === 0 ? 'drop' : { body: SENT }));
    await expect(
      provider.send('+998901234567', 't', META),
    ).resolves.toMatchObject({ providerId: 'sx-1' });
    const keys = fake
      .callsTo('POST /sms/send')
      .map((c) => c.headers['idempotency-key']);
    expect(keys).toEqual(['key-1', 'key-1']);
  });

  it('two drops in a row fail as unavailable, no third try', async () => {
    fake.on('POST /sms/send', 'drop');
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toBeInstanceOf(SmsProviderError);
    expect(err.reason).toBe('unavailable');
    expect(fake.callsTo('POST /sms/send')).toHaveLength(2);
  });

  it.each([
    [401, { code: 'UNAUTHORIZED' }, 'auth'],
    [402, { code: 'INSUFFICIENT_BALANCE' }, 'payment'],
    [402, { code: 'SUBSCRIPTION_UNPAID' }, 'payment'],
    [403, { code: 'SCOPE_DENIED' }, 'forbidden'],
    [403, { code: 'IP_NOT_ALLOWED' }, 'forbidden'],
    [403, { error: 'ACCOUNT_BLOCKED' }, 'forbidden'],
    [400, { code: 'CONTENT_BLOCKED' }, 'content_blocked'],
    [400, { code: 'VALIDATION_ERROR' }, 'rejected'],
    [404, {}, 'rejected'],
    [429, { code: 'KEY_DAILY_LIMIT' }, 'limit'],
    [429, { code: 'KEY_MONTHLY_LIMIT' }, 'limit'],
    [500, {}, 'unavailable'],
  ])('HTTP %s %j → %s, sent once', async (status, body, reason) => {
    fake.on('POST /sms/send', { status, body });
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toBeInstanceOf(SmsProviderError);
    expect(err.reason).toBe(reason);
    expect(err.status).toBe(status);
    expect(err.retryable).toBe(reason === 'unavailable');
    expect(fake.callsTo('POST /sms/send')).toHaveLength(1);
  });

  it('the error never carries the key, the phone or the text', async () => {
    fake.on('POST /sms/send', {
      status: 402,
      body: { code: 'INSUFFICIENT_BALANCE' },
    });
    const err = await provider
      .send('+998901234567', 'Код 123456', META)
      .catch((e: unknown) => e);
    const dump = `${String(err)} ${JSON.stringify(err)} ${(err as Error).stack}`;
    expect(dump).toContain('INSUFFICIENT_BALANCE');
    expect(dump).not.toMatch(/sk_test|998901234567|123456/);
  });

  it('without a key nothing is sent', async () => {
    delete process.env.SMSXABARNOMA_API_KEY;
    const err = await provider.send('+998901234567', 't', META).catch((e) => e);
    expect(err).toMatchObject({ reason: 'auth' });
    expect(fake.calls).toHaveLength(0);
  });

  it('reads one message and the balance', async () => {
    fake
      .on('GET /sms/sx-1', {
        body: { ...SENT, status: 'delivered', deliveredAt: '2026-12-02' },
      })
      .on('GET /balance', {
        body: {
          balance: 25000,
          pricePerSms: 150,
          dailyLimit: 1000,
          monthlyLimit: 10000,
          scopes: ['send', 'read'],
          currency: 'UZS',
        },
      });
    await expect(provider.getMessage('sx-1')).resolves.toEqual({
      id: 'sx-1',
      status: 'DELIVERED',
      parts: 1,
      cost: 150,
    });
    await expect(provider.getBalance()).resolves.toEqual({
      balance: 25000,
      currency: 'UZS',
    });
    expect(fake.calls.every((c) => c.headers['x-api-key'] === KEY)).toBe(true);
  });
});
