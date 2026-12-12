import { Inject, Injectable } from '@nestjs/common';
import { rateLimitKeyIp } from 'src/infra/http/request-helpers';
import type Redis from 'ioredis';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { REDIS } from 'src/infra/redis/redis.module';
import { CustomerRepository } from 'src/modules/customer/repositories/customer.repository';
import {
  CustomerService,
  CustomerUser,
} from 'src/modules/customer/services/customer.service';
import type { Tenant } from 'src/modules/tenant/tenant.service';
import {
  isValidPhone,
  normalizeCustomerName,
} from 'src/infra/helper/auth/customer-validators';
import { CUSTOMER_AUTH_CONFIG } from '../customer-auth.config';
import type { CustomerAuthConfig } from '../customer-auth.config';
import { CustomerOtpService } from './customer-otp.service';
import { CustomerSessionService, TokenPair } from './customer-session.service';
import { CustomerTokenService } from './customer-token.service';
import {
  CustomerAuthEventService,
  RequestCtx,
} from './customer-auth-event.service';
import { RateLimitService } from './rate-limit.service';
import { TelegramInitDataService } from './telegram-init-data.service';
import { AppException } from 'src/infra/errors/app-exception';
import { orderingProblem } from 'src/modules/organization/domain/publication';

type Customer = NonNullable<
  Awaited<ReturnType<CustomerRepository['findById']>>
>;

export type VerifyResult =
  | ({ isNewUser: false; user: CustomerUser } & TokenPair)
  | { isNewUser: true; registrationToken: string };

@Injectable()
export class CustomerAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomerRepository,
    private readonly customerService: CustomerService,
    private readonly otp: CustomerOtpService,
    private readonly sessions: CustomerSessionService,
    private readonly tokens: CustomerTokenService,
    private readonly events: CustomerAuthEventService,
    private readonly rateLimit: RateLimitService,
    private readonly telegram: TelegramInitDataService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CUSTOMER_AUTH_CONFIG) private readonly cfg: CustomerAuthConfig,
  ) {}

  // ================= POST otp/request =================

  async requestOtp(
    tenant: Tenant,
    phone: string,
    ctx: RequestCtx,
  ): Promise<{
    resendAfter: number;
    codeLength: number;
    deliveryDelayed: boolean;
  }> {
    if (!isValidPhone(phone)) throw new AppException('invalid_phone');
    await this.assertTakesGuests(tenant.id);

    try {
      const { resendAfter, delayed } = await this.otp.requestDelivery(
        tenant,
        phone,
        rateLimitKeyIp(ctx.ip),
        'customer',
        ctx.lang,
      );
      await this.events.log('otp_requested', ctx, {
        tenantId: tenant.id,
        phone,
      });
      return {
        resendAfter,
        codeLength: this.cfg.otpLength,
        deliveryDelayed: delayed,
      };
    } catch (err) {
      if (err instanceof AppException && err.code === 'sms_unavailable') {
        await this.events.log('otp_send_failed', ctx, {
          tenantId: tenant.id,
          phone,
        });
      }
      throw err;
    }
  }

  /**
   * SMS codes go only to guests of a venue that takes orders (delivery channel on and published): the SMS carries
   * the venue name from the platform's sender, so a venue that never went live cannot send it to anyone (audit S-06).
   * Read from the database, like POST /orders; an inactive venue is already refused by TenantGuard.
   */
  private async assertTakesGuests(organizationId: string): Promise<void> {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { delivery_enabled: true, published_at: true },
    });
    const problem = org
      ? orderingProblem({
          deliveryEnabled: org.delivery_enabled,
          publishedAt: org.published_at,
        })
      : 'ordering_channel_disabled';
    if (problem)
      throw new AppException(problem, {
        message: 'The venue does not take guests yet',
      });
  }

  // ================= POST otp/verify =================

  async verifyOtp(
    tenant: Tenant,
    dto: { phone: string; code: string; initData?: string },
    ctx: RequestCtx,
  ): Promise<VerifyResult> {
    const { phone, code } = dto;
    if (!isValidPhone(phone)) throw new AppException('invalid_phone');
    // Format xato bo'lsa urinish sarflanmaydi
    if (!this.otp.isValidCodeFormat(code))
      throw new AppException('invalid_code');

    await this.rateLimit.hit([
      {
        key: `verify:rl:${phone}:${rateLimitKeyIp(ctx.ip)}`,
        limit: 10,
        ttlSeconds: 900,
      },
      {
        key: `verify:rl:ip:${rateLimitKeyIp(ctx.ip)}`,
        limit: 60,
        ttlSeconds: 900,
      },
    ]);

    await this.otp.consume(tenant.id, phone, code, {
      onFailed: () =>
        this.events.log('otp_failed', ctx, { tenantId: tenant.id, phone }),
      onLocked: () =>
        this.events.log('otp_locked', ctx, { tenantId: tenant.id, phone }),
    });
    await this.events.log('otp_verified', ctx, { tenantId: tenant.id, phone });

    return this.completeVerifiedPhone(tenant, phone, ctx, {
      initData: dto.initData,
    });
  }

  /**
   * The phone is proven (SMS code, Telegram code or Telegram contact): log the customer in,
   * or hand out a one-time registration token for a new phone. Shared by every verification channel.
   */
  async completeVerifiedPhone(
    tenant: Tenant,
    phone: string,
    ctx: RequestCtx,
    link?: { initData?: string; telegramId?: string },
  ): Promise<VerifyResult> {
    const customer = await this.customers.findByPhone(tenant.id, phone);

    if (!customer) {
      // Hech narsa yaratilmaydi: faqat bir martalik registration token beriladi
      // A Telegram user who proved the phone (Mini App) travels in the token and is linked on register
      return {
        isNewUser: true,
        registrationToken: this.tokens.signRegistration(
          phone,
          tenant.id,
          link?.telegramId,
        ),
      };
    }

    this.assertActive(customer, tenant, ctx, 'otp_verify');
    if (link?.telegramId) {
      await this.linkTelegramId(tenant.id, customer.id, link.telegramId);
    } else if (link?.initData) {
      await this.tryLinkTelegram(tenant.id, customer.id, link.initData);
    }

    const pair = await this.login(customer, tenant, ctx);
    return {
      isNewUser: false,
      ...pair,
      user: this.customerService.toUser(customer),
    };
  }

  // ================= POST register =================

  async register(
    tenant: Tenant,
    dto: { registrationToken: string; name: string; initData?: string },
    ctx: RequestCtx,
  ): Promise<TokenPair & { user: CustomerUser }> {
    await this.rateLimit.hit([
      {
        key: `reg:rl:ip:${rateLimitKeyIp(ctx.ip)}`,
        limit: 20,
        ttlSeconds: 3600,
      },
    ]);

    const claims = this.tokens.verifyRegistration(
      dto.registrationToken,
      tenant.id,
    );

    const name = normalizeCustomerName(dto.name);
    if (!name) throw new AppException('invalid_name');

    // Bir martalik: token "yoqiladi"
    const burned = await this.redis.set(
      `reg:used:${claims.jti}`,
      '1',
      'EX',
      600,
      'NX',
    );
    if (burned !== 'OK') throw new AppException('registration_expired');

    const telegramId =
      claims.tg ??
      (dto.initData
        ? await this.safeTelegramId(tenant.id, dto.initData)
        : null);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const taken = telegramId
          ? await this.customers.findByTelegramId(tenant.id, telegramId)
          : null;
        const customer = await this.customers.create(
          tenant.id,
          {
            phone: claims.phone,
            name,
            language: ctx.lang ?? null,
            telegram_id: taken ? null : telegramId,
            last_login_at: new Date(),
          },
          tx,
        );
        const pair = await this.sessions.createSession(
          tx,
          customer.id,
          tenant.id,
          ctx,
        );
        return { ...pair, user: this.customerService.toUser(customer) };
      });
      await this.events.log('registered', ctx, {
        tenantId: tenant.id,
        customerId: result.user.id,
        phone: claims.phone,
      });
      return result;
    } catch (err) {
      if (
        !(
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        )
      )
        throw err;

      // Parallel ikkinchi token shu raqamga mijoz yaratib bo'lgan: raqam ikki marta kod bilan
      // tasdiqlangan, shuning uchun mavjud mijozga kiramiz. Ism ustiga yozilmaydi.
      const existing = await this.customers.findByPhone(
        tenant.id,
        claims.phone,
      );
      if (!existing) throw err;
      this.assertActive(existing, tenant, ctx, 'register');
      const pair = await this.login(existing, tenant, ctx);
      return { ...pair, user: this.customerService.toUser(existing) };
    }
  }

  // ================= POST refresh / logout / me =================

  async refresh(
    tenant: Tenant,
    refreshToken: string,
    ctx: RequestCtx,
  ): Promise<TokenPair> {
    await this.rateLimit.hit([
      {
        key: `refresh:rl:ip:${rateLimitKeyIp(ctx.ip)}`,
        limit: 60,
        ttlSeconds: 60,
      },
    ]);
    return this.sessions.refresh(refreshToken, tenant.id, ctx);
  }

  async logout(
    tenant: Tenant,
    refreshToken: string | undefined,
    ctx: RequestCtx,
  ): Promise<void> {
    await this.sessions.logout(refreshToken, tenant.id, ctx);
  }

  async me(tenantId: string, customerId: string): Promise<CustomerUser> {
    const customer = await this.customers.findById(tenantId, customerId);
    if (!customer) throw new AppException('invalid_token');
    if (customer.status === 'blocked')
      throw new AppException('customer_blocked');
    return this.customerService.toUser(customer);
  }

  // ================= Telegram strategiyasi =================

  /** Telegram initData orqali kirish: faqat allaqachon ulangan mijoz uchun. */
  async telegramLogin(
    tenant: Tenant,
    initData: string,
    ctx: RequestCtx,
  ): Promise<VerifyResult | { isNewUser: true; requiresPhone: true }> {
    const tgUser = await this.telegram.verifyForTenant(tenant.id, initData);
    const customer = await this.customers.findByTelegramId(
      tenant.id,
      String(tgUser.id),
    );

    if (!customer) {
      // Yangi: telefon OTP orqali tasdiqlanishi shart (otp/request -> otp/verify -> register + initData)
      return { isNewUser: true, requiresPhone: true };
    }
    this.assertActive(customer, tenant, ctx, 'telegram');
    const pair = await this.login(customer, tenant, ctx);
    return {
      isNewUser: false,
      ...pair,
      user: this.customerService.toUser(customer),
    };
  }

  // ================= yordamchilar =================

  private assertActive(
    customer: Customer,
    tenant: Tenant,
    ctx: RequestCtx,
    via: string,
  ) {
    if (customer.status === 'blocked') {
      void this.events.log('customer_blocked_attempt', ctx, {
        tenantId: tenant.id,
        customerId: customer.id,
        phone: customer.phone,
        meta: { via },
      });
      throw new AppException('customer_blocked');
    }
  }

  private async login(
    customer: Customer,
    tenant: Tenant,
    ctx: RequestCtx,
  ): Promise<TokenPair> {
    const pair = await this.prisma.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id: customer.id },
        data: {
          last_login_at: new Date(),
          // The first sign-in fixes the language; later changes only via PATCH /customers/me
          ...(!customer.language && ctx.lang ? { language: ctx.lang } : {}),
        },
      });
      return this.sessions.createSession(tx, customer.id, tenant.id, ctx);
    });
    await this.events.log('login', ctx, {
      tenantId: tenant.id,
      customerId: customer.id,
      phone: customer.phone,
    });
    return pair;
  }

  private async safeTelegramId(
    tenantId: string,
    initData: string,
  ): Promise<string | null> {
    try {
      return String(
        (await this.telegram.verifyForTenant(tenantId, initData)).id,
      );
    } catch {
      return null; // noto'g'ri initData telefon orqali kirishni to'sib qo'ymasin
    }
  }

  private async tryLinkTelegram(
    tenantId: string,
    customerId: string,
    initData: string,
  ) {
    const telegramId = await this.safeTelegramId(tenantId, initData);
    if (!telegramId) return;
    await this.linkTelegramId(tenantId, customerId, telegramId);
  }

  private async linkTelegramId(
    tenantId: string,
    customerId: string,
    telegramId: string,
  ) {
    const owner = await this.customers.findByTelegramId(tenantId, telegramId);
    if (owner) return; // allaqachon band (shu yoki boshqa mijozga)
    await this.customers
      .update(tenantId, customerId, { telegram_id: telegramId })
      .catch(() => undefined);
  }
}
