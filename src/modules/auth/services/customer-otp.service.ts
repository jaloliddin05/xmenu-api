import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import { REDIS } from 'src/infra/redis/redis.module';
import { SMS_PROVIDER } from 'src/modules/sms/providers/sms-provider.interface';
import type {
  SmsProvider,
  SmsPurpose,
  SmsSendResult,
} from 'src/modules/sms/providers/sms-provider.interface';
import { CUSTOMER_AUTH_CONFIG } from '../customer-auth.config';
import type { CustomerAuthConfig } from '../customer-auth.config';
import { RateLimitService, RateRule } from './rate-limit.service';
import {
  AppException,
  platformMisconfigured,
} from 'src/infra/errors/app-exception';
import type { Lang } from 'src/infra/http/request-helpers';
import { isSmsConfigured } from 'src/modules/sms/sms.module';
import { smsBrand } from './sms-brand';

// Longer than the provider's own timeout (10 s, smsxabarnoma-sms.provider.ts): its answer decides, not this race
const SEND_TIMEOUT_MS = 12_000;

// attempts'ni oshiradi va saqlangan hash'ni qaytaradi (kalit yo'q bo'lsa nil)
export const BUMP_LUA = `
local h = redis.call('HGET', KEYS[1], 'h')
if not h then return nil end
local a = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
return {h, a}
`;

/**
 * Who the code is for. Each audience has its own keys and rate-limit counters, so a restaurant
 * owner who also orders as a customer does not burn one limit with the other.
 */
export type OtpScope = 'customer' | 'staff';

const KEY_PREFIX: Record<OtpScope, string> = { customer: 'otp', staff: 'sotp' };

/**
 * Every text fits one SMS part even with the longest venue name in Cyrillic (`smsBrand`, 30 characters): 70
 * characters in UCS-2, 160 in GSM-7 (sms-parts.spec.ts). The code appears once.
 */
export const SMS_TEXT: Record<
  OtpScope,
  Record<Lang, (brand: string, code: string) => string>
> = {
  customer: {
    uz: (brand, code) => `${brand}: kirish kodi ${code}. Hech kimga bermang`,
    ru: (brand, code) => `Код входа ${brand}: ${code}. Никому не говорите`,
    en: (brand, code) => `${brand} sign-in code: ${code}. Do not share it.`,
  },
  staff: {
    uz: (brand, code) =>
      `${brand} tasdiqlash kodi: ${code}. Hech kimga bermang.`,
    ru: (brand, code) =>
      `Код подтверждения ${brand}: ${code}. Никому не сообщайте.`,
    en: (brand, code) =>
      `${brand} confirmation code: ${code}. Do not share it with anyone.`,
  },
};

/** What issuing a code returns: the pause before a new one, and whether its SMS may arrive late (moderation). */
export interface OtpIssued {
  resendAfter: number;
  delayed: boolean;
}

export interface IssueOptions {
  ip?: string;
  scope?: OtpScope;
  /** Which flow asks for the code; its pause and per-phone limits are separate from the other flows. */
  purpose?: string;
  deliver: (code: string) => Promise<SmsSendResult | void>;
  /** Deliver even in OTP_DEV_MODE (the fixed dev code is otherwise never sent). */
  alwaysDeliver?: boolean;
  unavailableCode?: 'sms_unavailable' | 'telegram_unavailable';
}

@Injectable()
export class CustomerOtpService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CUSTOMER_AUTH_CONFIG) private readonly cfg: CustomerAuthConfig,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly rateLimit: RateLimitService,
  ) {}

  private otpKey(scope: OtpScope, subjectId: string, phone: string) {
    return `${KEY_PREFIX[scope]}:${subjectId}:${phone}`;
  }

  private hmac(
    scope: OtpScope,
    subjectId: string,
    phone: string,
    code: string,
  ): Buffer {
    // Customer input is unchanged so codes issued before this change stay valid
    const input =
      scope === 'customer'
        ? `${subjectId}:${phone}:${code}`
        : `${scope}:${subjectId}:${phone}:${code}`;
    return createHmac('sha256', this.cfg.otpHmacSecret).update(input).digest();
  }

  private generateCode(): string {
    if (this.cfg.otpDevMode) return '1234567890'.slice(0, this.cfg.otpLength);
    return randomInt(0, 10 ** this.cfg.otpLength)
      .toString()
      .padStart(this.cfg.otpLength, '0');
  }

  isValidCodeFormat(code: unknown): code is string {
    return (
      typeof code === 'string' &&
      new RegExp(`^\\d{${this.cfg.otpLength}}$`).test(code)
    );
  }

  /** otp/request: customers jadvaliga umuman tegmaydi. Qaytaradi: resendAfter (sekund). */
  async request(
    tenant: { id: string; brandName: string; defaultLanguage?: Lang },
    phone: string,
    ip: string,
    scope: OtpScope = 'customer',
    lang: Lang = tenant.defaultLanguage ?? 'ru',
    purpose?: string,
  ): Promise<number> {
    return (await this.requestDelivery(tenant, phone, ip, scope, lang, purpose))
      .resendAfter;
  }

  /** Like `request`, and tells whether the provider holds the SMS for moderation (`delayed`: it may come late). */
  async requestDelivery(
    tenant: { id: string; brandName: string; defaultLanguage?: Lang },
    phone: string,
    ip: string,
    scope: OtpScope = 'customer',
    lang: Lang = tenant.defaultLanguage ?? 'ru',
    purpose?: string,
  ): Promise<OtpIssued> {
    // The venue name reaches the SMS only cleaned (smsBrand): never free text from the platform's sender
    const text = SMS_TEXT[scope][lang];
    return this.requestWith(
      tenant,
      phone,
      ip,
      scope,
      purpose,
      (code) => text(smsBrand(tenant.brandName), code),
      {
        purpose: scope === 'customer' ? 'guest_otp' : 'staff_otp',
        template: text('{brand}', '{code}'),
      },
    );
  }

  /**
   * Same pause, limits, stored code and delivery as `request`, but the SMS carries `text` instead of the code: the
   * code is kept (hashed) and never sent, so nobody can enter it. Lets a flow treat a phone it must not reveal like
   * any other one.
   */
  async requestNotice(
    tenant: { id: string; brandName: string },
    phone: string,
    ip: string,
    scope: OtpScope,
    purpose: string,
    text: string,
  ): Promise<number> {
    return (
      await this.requestWith(tenant, phone, ip, scope, purpose, () => text, {
        purpose: 'staff_notice',
        template: text,
      })
    ).resendAfter;
  }

  private async requestWith(
    tenant: { id: string; brandName: string },
    phone: string,
    ip: string,
    scope: OtpScope,
    purpose: string | undefined,
    textFor: (code: string) => string,
    sms: { purpose: SmsPurpose; template: string },
  ): Promise<OtpIssued> {
    if (!this.cfg.otpDevMode && !isSmsConfigured())
      throw platformMisconfigured(
        'sms',
        'the SMS provider (SMS_PROVIDER) lacks its credentials',
      );
    return this.issueDelivery(tenant, phone, {
      ip,
      scope,
      purpose,
      // A guest code counts towards the venue's daily SMS ceiling; owner codes only towards the platform's.
      // Every code is a new message (no idempotency key): a resend is a new code.
      deliver: (code) =>
        this.sms.send(phone, textFor(code), {
          tenantId: scope === 'customer' ? tenant.id : undefined,
          purpose: sms.purpose,
          template: sms.template,
        }),
    });
  }

  /**
   * Creates a code (stored hashed, one-time, attempt-limited) and hands it to `deliver`.
   * SMS and Telegram share the same store and the same per-phone limits, so a phone cannot be
   * flooded by alternating channels. `ip` is optional: the Telegram webhook does not know it.
   */
  async issue(
    tenant: { id: string; brandName: string },
    phone: string,
    opts: IssueOptions,
  ): Promise<number> {
    return (await this.issueDelivery(tenant, phone, opts)).resendAfter;
  }

  /** `issue` that also tells whether the provider holds the SMS for moderation. */
  async issueDelivery(
    tenant: { id: string; brandName: string },
    phone: string,
    opts: IssueOptions,
  ): Promise<OtpIssued> {
    const scope = opts.scope ?? 'customer';
    // Telefon bo'yicha kalitlarda tenant YO'Q (tenant klientdan keladi — aylanib o'tib bo'lmasin)
    const p = KEY_PREFIX[scope];
    // Pause and per-phone limits are counted per purpose (sign-up, password reset) and never look at the account
    const phoneKey = opts.purpose ? `${opts.purpose}:${phone}` : phone;
    const limits = this.cfg.otpRateLimits;
    const rules: RateRule[] = [
      {
        key: `${p}:cd:${phoneKey}`,
        limit: 1,
        ttlSeconds: this.cfg.otpCooldownSeconds,
      },
      {
        key: `${p}:rl:phone:h:${phoneKey}`,
        limit: limits.phoneHourly,
        ttlSeconds: 3600,
      },
      {
        key: `${p}:rl:phone:d:${phoneKey}`,
        limit: limits.phoneDaily,
        ttlSeconds: 86400,
      },
    ];
    if (opts.ip !== undefined)
      rules.push({
        key: `${p}:rl:ip:${opts.ip}`,
        limit: limits.ipHourly,
        ttlSeconds: 3600,
      });
    await this.rateLimit.hit(rules);

    const key = this.otpKey(scope, tenant.id, phone);
    const code = this.generateCode();

    // Yangi kod eskisini almashtiradi
    await this.redis
      .multi()
      .del(key)
      .hset(
        key,
        'h',
        this.hmac(scope, tenant.id, phone, code).toString('hex'),
        'attempts',
        0,
      )
      .expire(key, this.cfg.otpTtlSeconds)
      .exec();

    let delayed = false;
    if (!this.cfg.otpDevMode || opts.alwaysDeliver) {
      try {
        const sent = await Promise.race([
          opts.deliver(code),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error('Code delivery timeout')),
              SEND_TIMEOUT_MS,
            ).unref(),
          ),
        ]);
        delayed = Boolean((sent as SmsSendResult | void)?.delayed);
      } catch (err) {
        await this.redis.del(key);
        await this.rateLimit.rollback(rules);
        // The daily SMS ceiling is its own answer (429, retryAfter), not a provider failure
        if (err instanceof AppException && err.code === 'sms_limit') throw err;
        throw new AppException(opts.unavailableCode ?? 'sms_unavailable', {
          message: 'Code delivery unavailable',
        });
      }
    }

    return { resendAfter: this.cfg.otpCooldownSeconds, delayed };
  }

  /**
   * Kodni tekshiradi. Muvaffaqiyatli bo'lsa kalit o'chiriladi (bir martalik).
   * Natija: 'ok'. Aks holda AppException; 'locked' holatni ham `onLocked` orqali bildiradi.
   */
  async consume(
    tenantId: string,
    phone: string,
    code: string,
    hooks: { onFailed: () => Promise<void>; onLocked: () => Promise<void> },
    scope: OtpScope = 'customer',
  ): Promise<void> {
    const key = this.otpKey(scope, tenantId, phone);
    const res = (await this.redis.eval(BUMP_LUA, 1, key)) as
      | [string, number]
      | null;
    if (!res) throw new AppException('code_expired');

    const [storedHex, attempts] = res;
    const expected = Buffer.from(storedHex, 'hex');
    const given = this.hmac(scope, tenantId, phone, code);
    const equal =
      expected.length === given.length && timingSafeEqual(expected, given);

    if (equal) {
      // DEL faqat bitta parallel so'rov uchun 1 qaytaradi -> kod faqat bir marta ishlaydi
      const removed = await this.redis.del(key);
      if (removed !== 1) throw new AppException('code_expired');
      return;
    }

    if (attempts >= this.cfg.otpMaxAttempts) {
      await this.redis.del(key);
      await hooks.onLocked();
      throw new AppException('too_many_attempts');
    }
    await hooks.onFailed();
    throw new AppException('invalid_code');
  }
}
