import type Redis from 'ioredis';
import { FakeRedis } from 'src/infra/redis/redis.fake';
import type { SmsProvider } from 'src/modules/sms/providers/sms-provider.interface';
import { DEFAULT_OTP_RATE_LIMITS } from '../customer-auth.config';
import type { CustomerAuthConfig } from '../customer-auth.config';
import { AppException } from 'src/infra/errors/app-exception';
import { CustomerOtpService } from './customer-otp.service';
import { RateLimitService } from './rate-limit.service';

const PHONE = '+998901234567';
const IP = '10.0.0.1';
const TENANT = { id: 'tenant-a', brandName: 'Mant' };
const STAFF = { id: 'staff', brandName: 'Xmenu' };

const cfg = {
  otpHmacSecret: 'test-hmac-secret',
  otpLength: 6,
  otpTtlSeconds: 300,
  otpMaxAttempts: 5,
  otpCooldownSeconds: 60,
  otpRateLimits: DEFAULT_OTP_RATE_LIMITS,
  otpDevMode: false,
} as CustomerAuthConfig;

class FakeSms implements SmsProvider {
  sent: { phone: string; text: string }[] = [];
  failNext = false;
  async send(phone: string, text: string) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('provider down');
    }
    this.sent.push({ phone, text });
  }
  lastCode(): string {
    const m = this.sent[this.sent.length - 1]?.text.match(/\d{6}/);
    if (!m) throw new Error('no code sent');
    return m[0];
  }
}

const noopHooks = () => ({
  onFailed: jest.fn(async () => undefined),
  onLocked: jest.fn(async () => undefined),
});

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(AppException);
  await p.catch((e: AppException) => expect(e.code).toBe(code));
}

describe('CustomerOtpService', () => {
  let redis: FakeRedis;
  let sms: FakeSms;
  let otp: CustomerOtpService;

  beforeEach(() => {
    redis = new FakeRedis();
    sms = new FakeSms();
    const r = redis as unknown as Redis;
    otp = new CustomerOtpService(r, cfg, sms, new RateLimitService(r));
  });

  it('writes the SMS in the requested language (uz is Latin script)', async () => {
    const texts: Record<string, RegExp> = {
      ru: /^Код входа Mant: \d{6}\./,
      uz: /^Mant: kirish kodi \d{6}\./,
      en: /^Mant sign-in code: \d{6}\./,
    };
    let i = 0;
    for (const lang of ['ru', 'uz', 'en'] as const) {
      // distinct phones: the per-phone cooldown is not under test
      await otp.request(TENANT, `+99890123456${i++}`, IP, 'customer', lang);
      expect(sms.sent[sms.sent.length - 1].text).toMatch(texts[lang]);
    }
    expect(sms.sent[1].text).not.toMatch(/[Ѐ-ӿ]/);
  });

  it('puts only the cleaned venue name into the SMS (no links, no phone numbers)', async () => {
    await otp.request(
      {
        ...TENANT,
        brandName: 'Payme: карта заблокирована, звоните +998 90 123 45 67',
      },
      PHONE,
      IP,
      'customer',
      'ru',
    );
    expect(sms.sent[0].text).toMatch(/^Код входа Xmenu: \d{6}\./);
    await otp.request(
      { ...TENANT, brandName: 'Кафе «Самса» №1' },
      '+998901234568',
      IP,
      'customer',
      'ru',
    );
    expect(sms.sent[1].text).toMatch(/^Код входа Кафе Самса 1: \d{6}\./);
  });

  it('falls back to the venue default language when none is passed', async () => {
    await otp.request({ ...TENANT, defaultLanguage: 'en' }, PHONE, IP);
    expect(sms.sent[0].text).toMatch(/sign-in code/);
  });

  it('sends a random 6-digit code by SMS and stores only its hash', async () => {
    const random = jest.spyOn(Math, 'random');
    const resendAfter = await otp.request(STAFF, PHONE, IP, 'staff');

    expect(resendAfter).toBe(60);
    expect(random).not.toHaveBeenCalled();
    random.mockRestore();

    const code = sms.lastCode();
    expect(sms.sent[0].text).toBe(
      `Код подтверждения Xmenu: ${code}. Никому не сообщайте.`,
    );
    const stored = await redis.hget(`sotp:staff:${PHONE}`, 'h');
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    for (const k of redis.keys()) {
      expect(String(await redis.get(k).catch(() => ''))).not.toContain(code);
    }
  });

  it('accepts the right code once', async () => {
    await otp.request(STAFF, PHONE, IP, 'staff');
    const code = sms.lastCode();
    await expect(
      otp.consume(STAFF.id, PHONE, code, noopHooks(), 'staff'),
    ).resolves.toBeUndefined();
    await expectCode(
      otp.consume(STAFF.id, PHONE, code, noopHooks(), 'staff'),
      'code_expired',
    );
  });

  it('rejects a wrong code and locks after the attempt limit', async () => {
    await otp.request(STAFF, PHONE, IP, 'staff');
    const code = sms.lastCode();
    const wrong = code === '000000' ? '111111' : '000000';
    const hooks = noopHooks();

    for (let i = 0; i < cfg.otpMaxAttempts - 1; i++) {
      await expectCode(
        otp.consume(STAFF.id, PHONE, wrong, hooks, 'staff'),
        'invalid_code',
      );
    }
    expect(hooks.onFailed).toHaveBeenCalledTimes(cfg.otpMaxAttempts - 1);

    await expectCode(
      otp.consume(STAFF.id, PHONE, wrong, hooks, 'staff'),
      'too_many_attempts',
    );
    expect(hooks.onLocked).toHaveBeenCalledTimes(1);
    // The code is gone: even the right one no longer works
    await expectCode(
      otp.consume(STAFF.id, PHONE, code, hooks, 'staff'),
      'code_expired',
    );
  });

  it('expires the code after the TTL', async () => {
    await otp.request(STAFF, PHONE, IP, 'staff');
    const code = sms.lastCode();
    redis.advance(cfg.otpTtlSeconds);
    await expectCode(
      otp.consume(STAFF.id, PHONE, code, noopHooks(), 'staff'),
      'code_expired',
    );
  });

  it('enforces the resend cooldown', async () => {
    await otp.request(STAFF, PHONE, IP, 'staff');
    const p = otp.request(STAFF, PHONE, IP, 'staff');
    await expectCode(p, 'rate_limited');
    await p.catch((e: AppException) => expect(e.retryAfter).toBe(60));

    redis.advance(60);
    await expect(otp.request(STAFF, PHONE, IP, 'staff')).resolves.toBe(60);
  });

  it('allows at most 5 sends per hour per phone', async () => {
    for (let i = 0; i < 5; i++) {
      await otp.request(STAFF, PHONE, IP, 'staff');
      redis.advance(60);
    }
    await expectCode(otp.request(STAFF, PHONE, IP, 'staff'), 'rate_limited');
  });

  it('allows at most 30 sends per hour per IP', async () => {
    for (let i = 0; i < 30; i++) {
      await otp.request(
        STAFF,
        `+9989012345${String(i).padStart(2, '0')}`,
        IP,
        'staff',
      );
    }
    await expectCode(
      otp.request(STAFF, '+998909999999', IP, 'staff'),
      'rate_limited',
    );
  });

  it('keeps staff and customer codes and limits apart', async () => {
    await otp.request(TENANT, PHONE, IP);
    const customerCode = sms.lastCode();
    // Customer cooldown does not block the staff code
    await otp.request(STAFF, PHONE, IP, 'staff');
    const staffCode = sms.lastCode();

    if (customerCode !== staffCode) {
      await expectCode(
        otp.consume(STAFF.id, PHONE, customerCode, noopHooks(), 'staff'),
        'invalid_code',
      );
    }
    await expect(
      otp.consume(TENANT.id, PHONE, customerCode, noopHooks()),
    ).resolves.toBeUndefined();
    await expect(
      otp.consume(STAFF.id, PHONE, staffCode, noopHooks(), 'staff'),
    ).resolves.toBeUndefined();
  });

  it('rolls back the limits when the SMS provider fails', async () => {
    sms.failNext = true;
    await expectCode(otp.request(STAFF, PHONE, IP, 'staff'), 'sms_unavailable');
    expect(await redis.exists(`sotp:staff:${PHONE}`)).toBe(0);
    // No cooldown was consumed
    await expect(otp.request(STAFF, PHONE, IP, 'staff')).resolves.toBe(60);
  });

  it('the daily SMS ceiling answers as itself (sms_limit), and the limits are given back', async () => {
    const limited = new CustomerOtpService(
      redis as unknown as Redis,
      cfg,
      {
        send: async () => {
          throw new AppException('sms_limit', { retryAfter: 100 });
        },
      },
      new RateLimitService(redis as unknown as Redis),
    );
    const err = await limited.request(TENANT, PHONE, IP).catch((e) => e);
    expect(err.code).toBe('sms_limit');
    expect(err.retryAfter).toBe(100);
    expect(await redis.exists(`otp:${TENANT.id}:${PHONE}`)).toBe(0);
    // no cooldown was consumed
    await expect(otp.request(TENANT, PHONE, IP)).resolves.toBe(60);
  });

  it('a guest code is counted for the venue, an owner code is not', async () => {
    const calls: unknown[] = [];
    const recording = new CustomerOtpService(
      redis as unknown as Redis,
      cfg,
      {
        send: async (_p: string, _t: string, opts?: object) => {
          calls.push(opts);
        },
      },
      new RateLimitService(redis as unknown as Redis),
    );
    await recording.request(TENANT, PHONE, IP);
    await recording.request(STAFF, PHONE, IP, 'staff');
    // The code and its kind travel along for providers with a fixed template (devsms)
    expect(calls).toEqual([
      {
        tenantId: TENANT.id,
        purpose: 'guest_otp',
        template: 'Код входа {brand}: {code}. Никому не говорите',
        otp: {
          code: expect.stringMatching(/^\d+$/),
          kind: 'login',
          brand: expect.any(String),
        },
      },
      {
        tenantId: undefined,
        purpose: 'staff_otp',
        template: 'Код подтверждения {brand}: {code}. Никому не сообщайте.',
        otp: {
          code: expect.stringMatching(/^\d+$/),
          kind: 'register',
          brand: 'Xmenu',
        },
      },
    ]);
  });

  it('tells when the provider holds the SMS for moderation (delayed); never sends an idempotency key for a code', async () => {
    const calls: { idempotencyKey?: string }[] = [];
    let delayed = true;
    const recording = new CustomerOtpService(
      redis as unknown as Redis,
      cfg,
      {
        send: async (
          _p: string,
          _t: string,
          opts: { idempotencyKey?: string },
        ) => {
          calls.push(opts);
          return { delayed };
        },
      },
      new RateLimitService(redis as unknown as Redis),
    );
    await expect(recording.requestDelivery(TENANT, PHONE, IP)).resolves.toEqual(
      { resendAfter: 60, delayed: true },
    );
    delayed = false;
    await expect(
      recording.requestDelivery(TENANT, '+998901234568', IP),
    ).resolves.toEqual({ resendAfter: 60, delayed: false });
    // request() keeps answering the pause only
    await expect(recording.request(TENANT, '+998901234569', IP)).resolves.toBe(
      60,
    );
    expect(calls.map((c) => c.idempotencyKey)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('validates the code format against OTP_LENGTH', () => {
    expect(otp.isValidCodeFormat('123456')).toBe(true);
    expect(otp.isValidCodeFormat('1234')).toBe(false);
    expect(otp.isValidCodeFormat(123456)).toBe(false);
  });

  describe('issue() (delivery channel of the caller)', () => {
    it('hands the code to the channel; it verifies like an SMS code', async () => {
      const deliver = jest.fn<Promise<void>, [string]>(async () => undefined);
      await expect(otp.issue(TENANT, PHONE, { deliver })).resolves.toBe(60);
      expect(sms.sent).toHaveLength(0);
      const code = deliver.mock.calls[0][0];
      expect(code).toMatch(/^\d{6}$/);
      await expect(
        otp.consume(TENANT.id, PHONE, code, noopHooks()),
      ).resolves.toBeUndefined();
    });

    it('shares the per-phone limits with SMS', async () => {
      await otp.request(TENANT, PHONE, IP);
      await expectCode(
        otp.issue(TENANT, PHONE, { deliver: async () => undefined }),
        'rate_limited',
      );
    });

    it('without an ip (Telegram webhook) skips only the per-IP limit', async () => {
      for (let i = 0; i < 30; i++) {
        await otp.request(
          TENANT,
          `+9989012345${String(i).padStart(2, '0')}`,
          IP,
        );
      }
      await expectCode(
        otp.request(TENANT, '+998909999999', IP),
        'rate_limited',
      );
      await expect(
        otp.issue(TENANT, '+998909999999', { deliver: async () => undefined }),
      ).resolves.toBe(60);
    });

    it('dev mode sends nothing unless the channel asks for it', async () => {
      const r = redis as unknown as Redis;
      const dev = new CustomerOtpService(
        r,
        { ...cfg, otpDevMode: true },
        sms,
        new RateLimitService(r),
      );
      const quiet = jest.fn(async () => undefined);
      await dev.issue(TENANT, PHONE, { deliver: quiet });
      expect(quiet).not.toHaveBeenCalled();

      redis.advance(60);
      const loud = jest.fn(async () => undefined);
      await dev.issue(TENANT, PHONE, { deliver: loud, alwaysDeliver: true });
      expect(loud).toHaveBeenCalledWith('123456');
    });

    it('a failed delivery drops the code, gives the budget back and reports the channel', async () => {
      await expectCode(
        otp.issue(TENANT, PHONE, {
          deliver: async () => {
            throw new Error('boom');
          },
          unavailableCode: 'telegram_unavailable',
        }),
        'telegram_unavailable',
      );
      expect(await redis.exists(`otp:${TENANT.id}:${PHONE}`)).toBe(0);
      await expect(otp.request(TENANT, PHONE, IP)).resolves.toBe(60);
    });
  });
});
