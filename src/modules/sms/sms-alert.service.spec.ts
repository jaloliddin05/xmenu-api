import type Redis from 'ioredis';
import { FakeRedis } from 'src/infra/redis/redis.fake';
import type { OpsNotifierService } from 'src/modules/order/notifications/ops-notifier.service';
import type { SmsxabarnomaSmsProvider } from './providers/smsxabarnoma-sms.provider';
import { SmsAlertService } from './sms-alert.service';
import { SmsFailureReason, SmsProviderError } from './sms-provider-error';

describe('SmsAlertService', () => {
  const env = { ...process.env };
  let redis: FakeRedis;
  let alerts: string[];
  let balance: jest.Mock;
  let service: SmsAlertService;
  const ctx = { provider: 'smsxabarnoma', purpose: 'guest_otp' as const };

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.SMS_BALANCE_ALERT_THRESHOLD;
    redis = new FakeRedis();
    alerts = [];
    balance = jest.fn(async () => ({ balance: 12000, currency: 'UZS' }));
    service = new SmsAlertService(
      redis as unknown as Redis,
      {
        alert: async (text: string) => {
          alerts.push(text);
        },
      } as unknown as OpsNotifierService,
      {
        name: 'smsxabarnoma',
        getBalance: balance,
      } as unknown as SmsxabarnomaSmsProvider,
    );
  });
  afterAll(() => {
    process.env = env;
  });

  const fail = (reason: SmsFailureReason, status: number, code: string) =>
    new SmsProviderError(reason, status, code);

  it.each([
    ['auth', 401, 'UNAUTHORIZED'],
    ['payment', 402, 'INSUFFICIENT_BALANCE'],
    ['forbidden', 403, 'IP_NOT_ALLOWED'],
    ['content_blocked', 400, 'CONTENT_BLOCKED'],
    ['limit', 429, 'KEY_DAILY_LIMIT'],
  ] as const)('%s: one alert per hour', async (reason, status, code) => {
    expect(await service.providerFailed(fail(reason, status, code), ctx)).toBe(
      true,
    );
    expect(await service.providerFailed(fail(reason, status, code), ctx)).toBe(
      false,
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain(code);
    redis.advance(3601);
    expect(await service.providerFailed(fail(reason, status, code), ctx)).toBe(
      true,
    );
  });

  it('a per-minute 429, a single refusal and an outage alert nobody', async () => {
    await service.providerFailed(fail('limit', 429, 'RATE_LIMITED'), ctx);
    await service.providerFailed(fail('rejected', 400, 'VALIDATION'), ctx);
    await service.providerFailed(
      new SmsProviderError('unavailable', null, null),
      ctx,
    );
    expect(alerts).toEqual([]);
  });

  it('a blocked text is quoted as its template, never with the code or the phone', async () => {
    await service.providerFailed(
      fail('content_blocked', 400, 'CONTENT_BLOCKED'),
      {
        ...ctx,
        template: 'Код входа {brand}: {code}. Никому не говорите',
      },
    );
    expect(alerts[0]).toContain('Шаблон: Код входа {brand}: {code}');
    expect(alerts[0]).toContain('код гостя');
    expect(alerts[0]).not.toMatch(/\d{6}|998/);
  });

  it('a payment refusal reads the balance at once and puts it into the alert', async () => {
    await service.providerFailed(
      fail('payment', 402, 'INSUFFICIENT_BALANCE'),
      ctx,
    );
    expect(balance).toHaveBeenCalledTimes(1);
    expect(alerts[0]).toContain('Баланс: 12000 UZS');
    // Another provider: no smsxabarnoma balance call
    await redis.del('sms:alert:payment');
    await service.providerFailed(fail('payment', 402, 'X'), {
      ...ctx,
      provider: 'eskiz',
    });
    expect(balance).toHaveBeenCalledTimes(1);
  });

  it('daily balance check: an alert below the threshold only', async () => {
    await expect(service.checkBalance()).resolves.toEqual({
      balance: 12000,
      low: true,
    });
    expect(alerts[0]).toContain('ниже порога 30000');
    alerts.length = 0;
    process.env.SMS_BALANCE_ALERT_THRESHOLD = '10000';
    await expect(service.checkBalance()).resolves.toEqual({
      balance: 12000,
      low: false,
    });
    expect(alerts).toEqual([]);
  });

  it('a balance that cannot be read is no alert and no throw', async () => {
    balance.mockRejectedValueOnce(new SmsProviderError('auth', 401, null));
    await expect(service.checkBalance()).resolves.toBeNull();
    expect(alerts).toEqual([]);
  });
});
