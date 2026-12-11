import { loadKitchenMode } from '../domain/kitchen';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Lang } from 'src/infra/http/request-helpers';
import type { CustomerPrincipal } from 'src/modules/auth/decorators/customer-route.decorator';
import { BranchService } from 'src/modules/branch/services/branch.service';
import { toAddressView } from 'src/modules/customer/services/customer-address.service';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { PaymentConfigService } from 'src/modules/payment/services/payment-config.service';
import { PaymentLinkService } from 'src/modules/payment/services/payment-link.service';
import { CreateOrderDto } from '../dto/create-order.dto';
import { choosePickupBranch } from '../domain/branch-choice';
import {
  computeTotals,
  hashOrderRequest,
  itemsSum,
} from '../domain/order-money';
import { priceLines, PricingProduct } from '../domain/order-pricing';
import {
  ACTIVE_STATUSES,
  customerCanCancel,
  FulfillmentName,
  OrderStatusName,
} from '../domain/order-state-machine';
import type { Tenant } from 'src/modules/tenant/tenant.service';
import { orderingProblem } from 'src/modules/organization/domain/publication';
import { MiniAppAccessService } from 'src/modules/auth/services/mini-app-access.service';
import {
  DeliveryChoiceResult,
  DeliveryQuoteService,
  quoteOf,
} from 'src/modules/delivery/services/delivery-quote.service';
import { fieldError } from 'src/infra/validators/validation-errors';
import { OrderSettingsService } from './order-settings.service';
import {
  deliveryPaymentMethods,
  isOnlineMethod,
  pickupPaymentMethods,
} from '../domain/delivery-payment';
import {
  InvalidTransitionError,
  OrderNotFoundError,
  OrderTransitionService,
} from './order-transition.service';
import { OrderWithItems, toOrderView } from './order-view';
import { orderSource } from '../notifications/guest-notification';
import { AppException } from 'src/infra/errors/app-exception';
import { isPosLive } from 'src/modules/pos/domain/pos-steps';
import {
  activeOrderLimit,
  customerOrderLimits,
  HOURLY_WINDOW_SECONDS,
  hourlyRetryAfter,
} from '../domain/order-limits';

export const ORDER_INCLUDE = {
  items: { include: { options: true } },
  branch: { select: { id: true, title: true, address: true } },
  courier: { select: { id: true, name: true, phone: true } },
  pos_order: { select: { courier_name: true } },
} satisfies Prisma.customer_orderInclude;

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

@Injectable()
export class OrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: OrderSettingsService,
    private readonly branches: BranchService,
    private readonly transitions: OrderTransitionService,
    private readonly payments: PaymentConfigService,
    private readonly links: PaymentLinkService,
    private readonly miniApp: MiniAppAccessService,
    private readonly delivery: DeliveryQuoteService,
  ) {}

  // ------------------------------------------------------------------ create

  /**
   * One guest in one venue (customer rows are per venue): at most activeOrderLimit unfinished orders (429
   * too_many_active_orders) and ORDER_HOURLY_LIMIT_PER_CUSTOMER placed in the last hour (429 rate_limited, retryAfter
   * until the oldest of them leaves the hour). Audit S-19.
   */
  private async assertCustomerLimits(
    tx: Prisma.TransactionClient,
    customerId: string,
    venueMaxActive: number,
    now: number,
  ): Promise<void> {
    const active = await tx.customer_order.count({
      where: { customer_id: customerId, status: { in: [...ACTIVE_STATUSES] } },
    });
    if (active >= activeOrderLimit(venueMaxActive)) {
      throw new AppException('too_many_active_orders', {
        message: 'Too many active orders',
        retryAfter: 60,
      });
    }
    const since = new Date(now - HOURLY_WINDOW_SECONDS * 1000);
    const recent = { customer_id: customerId, created_at: { gte: since } };
    const lastHour = await tx.customer_order.count({ where: recent });
    if (lastHour >= customerOrderLimits().hourly) {
      const oldest = await tx.customer_order.findFirst({
        where: recent,
        orderBy: { created_at: 'asc' },
        select: { created_at: true },
      });
      throw new AppException('rate_limited', {
        message: 'Too many orders in the last hour',
        retryAfter: oldest ? hourlyRetryAfter(oldest.created_at, now) : 60,
      });
    }
  }

  /**
   * POST /orders. Tartib: takror so'rovmi? → mijoz → kanal va nashr → narxlash (bazadan) → filial: olib
   * ketish — tanlangan, yetkazish — manzil bo'yicha eng yaqin (DeliveryQuoteService, savatdagi bilan bir xil) →
   * to'lov usuli → qaytim → yetkazish narxi va summa o'zgarmaganmi → minimum → faol buyurtmalar chegarasi →
   * yozish (bitta tranzaksiya). Birinchi topilgan muammo darhol xato qaytaradi.
   */
  async create(
    principal: CustomerPrincipal,
    dto: CreateOrderDto,
    idempotencyKey: string | undefined,
    lang: Lang,
    tenant: Pick<Tenant, 'currency' | 'defaultLanguage'>,
    initData?: string,
  ) {
    if (!idempotencyKey || !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new AppException('idempotency_key_required', {
        message:
          'Idempotency-Key header (8-128 chars: A-Z a-z 0-9 _ -) is required',
      });
    }
    const { tenantId: organizationId, customerId } = principal;
    const requestHash = hashOrderRequest(dto);

    // 1. Takror so'rov: xuddi shu kalit + xuddi shu tana → o'sha buyurtma. Boshqa tana → xato.
    const existing = await this.findByKey(customerId, idempotencyKey);
    if (existing) return this.replay(existing, requestHash, lang);

    // 2. Mijoz
    const customer = await this.prisma.customer.findFirst({
      where: {
        id: customerId,
        organization_id: organizationId,
        deleted_at: null,
      },
      select: { id: true, status: true },
    });
    if (!customer) throw new AppException('invalid_token');
    if (customer.status === 'blocked')
      throw new AppException('customer_blocked');

    // Ordering channel, publication and delivery mode, read fresh (not from the tenant cache): a pause applies at once
    const visit = await this.assertOrderingOpen(organizationId, initData);

    const settings = await this.settings.get(organizationId);
    const mode = dto.fulfillmentMode;

    // 3. Narxlash (faqat bazadagi narxlar): the delivery price and minimum depend on the subtotal
    const products = await this.loadProducts(
      organizationId,
      dto.items.map((i) => i.itemId),
    );
    const { lines, subtotal } = priceLines(
      dto.items,
      products,
      lang,
      tenant.defaultLanguage,
    );

    // Promo codes are not there yet: the discount is 0. One value feeds the delivery thresholds (step 4), the
    // totals and the minimum (step 7), so they always see the same items sum (docs/DELIVERY.md, section 5)
    const discount = 0;

    // 4. Filial, manzil va yetkazish narxi
    let branchId: string;
    let addressSnapshot: Prisma.InputJsonValue | undefined;
    let deliveryFee = 0;
    let minAmount = settings.minOrderPickup;
    // Delivery: the branch, zone and price the server chose (docs/DELIVERY.md, section 6), fixed in the order
    let choice: DeliveryChoiceResult | undefined;
    if (mode === 'delivery') {
      if (!dto.addressId)
        throw new AppException('validation_error', {
          message: 'addressId is required for delivery',
        });
      const address = await this.prisma.customer_address.findFirst({
        where: { id: dto.addressId, customer_id: customerId },
      });
      if (!address) throw new AppException('address_not_found');

      const point: [number, number] | null =
        address.latitude != null && address.longitude != null
          ? [address.latitude, address.longitude]
          : null;
      choice = await this.delivery.choose(
        organizationId,
        point,
        itemsSum(subtotal, discount),
      );
      branchId = choice.branch.id;
      deliveryFee = choice.price.fee;
      minAmount = choice.zone.minOrderSum ?? 0;
      addressSnapshot = toAddressView(
        address,
      ) as unknown as Prisma.InputJsonValue;
    } else {
      branchId = (await this.choosePickupBranch(organizationId, dto.branchId))
        .id;
    }
    // The POS stop list of the branch that will cook it (docs/API.md, "Интеграция с кассой (iiko)")
    await this.assertNotStopped(
      dto.items.map((item) => ({
        itemId: item.itemId,
        // the chosen size is an option of the size group, sent among the modifiers
        optionIds: (item.modifiers ?? []).flatMap((m) => m.optionIds),
      })),
      branchId,
    );
    // Prices of a venue with iiko change with every menu import: the guest confirms the total they saw,
    // a changed price answers price_changed (docs/IIKO.md, "Стоп-лист и цены")
    if (dto.expectedTotal == null && (await this.pricesFromPos(organizationId)))
      throw fieldError(
        'expectedTotal',
        'required',
        'expectedTotal is required: the venue takes prices from its POS',
      );

    // 5. Payment method: delivery offers what the venue switched on (cash and card need own couriers, online
    // needs keys); pickup: cash always, online with keys (order/domain/delivery-payment.ts)
    const online = isOnlineMethod(dto.paymentMethod);
    const providers = await this.payments.enabledProviders(organizationId);
    const allowed =
      mode === 'delivery'
        ? deliveryPaymentMethods(settings, providers)
        : pickupPaymentMethods(providers);
    if (!allowed.includes(dto.paymentMethod)) {
      throw new AppException('payment_method_unavailable', {
        message: 'This payment method is not available',
      });
    }

    const totals = computeTotals(subtotal, deliveryFee, discount);

    // 6. Qaytim: faqat naqd, jami summadan kam emas
    if (dto.cashChangeFrom != null) {
      if (dto.paymentMethod !== 'cash')
        throw fieldError(
          'cashChangeFrom',
          'cash_only',
          'cashChangeFrom is only for cash payment',
        );
      if (dto.cashChangeFrom < totals.total)
        throw fieldError(
          'cashChangeFrom',
          'below_total',
          'cashChangeFrom must not be less than the total',
        );
    }

    // 7. Mijoz ko'rgan narxlar bilan solishtirish: first the delivery fee (the settings or zones may have
    // changed while the guest was in the cart; the DTO requires expectedDeliveryFee for delivery), then the
    // total (menu prices)
    if (choice && dto.expectedDeliveryFee !== deliveryFee) {
      throw new AppException('delivery_fee_changed', {
        message: 'Delivery fee has changed',
        details: { ...quoteOf(choice), total: totals.total },
      });
    }
    if (dto.expectedTotal != null && dto.expectedTotal !== totals.total) {
      throw new AppException('price_changed', {
        message: 'Prices have changed',
        details: {
          items: lines.map((l, index) => ({ index, unitPrice: l.unitPrice })),
          subtotal: totals.subtotal,
          deliveryFee: totals.deliveryFee,
          total: totals.total,
        },
      });
    }

    const orderSum = itemsSum(totals.subtotal, totals.discount);
    if (orderSum < minAmount) {
      throw new AppException('min_order_not_reached', {
        message: 'Order is below the minimum amount',
        details: { minAmount, shortBy: minAmount - orderSum },
      });
    }

    // 8. Suiiste'moldan himoya: the per-guest limits are checked in the transaction below, under the venue row lock

    // 9. Yozish
    const now = Date.now();
    const status: OrderStatusName = online
      ? 'awaiting_payment'
      : 'pending_acceptance';
    const paymentExpiresAt = online
      ? new Date(now + settings.paymentTimeoutSeconds * 1000)
      : null;

    let order: OrderWithItems;
    try {
      order = (await this.prisma.$transaction(async (tx) => {
        const [{ order_seq: number }] = await tx.$queryRaw<
          { order_seq: number }[]
        >`
          UPDATE organization SET order_seq = order_seq + 1 WHERE id = ${organizationId} RETURNING order_seq`;
        // The UPDATE above locks the venue row: parallel orders of one guest are counted one after another
        await this.assertCustomerLimits(
          tx,
          customerId,
          settings.maxActiveOrders,
          now,
        );

        const created = await tx.customer_order.create({
          data: {
            number,
            organization_id: organizationId,
            customer_id: customerId,
            branch_id: branchId,
            status,
            fulfillment: mode,
            idempotency_key: idempotencyKey,
            request_hash: requestHash,
            ...orderSource(visit),
            phone: dto.phone,
            comment: dto.comment?.trim() || null,
            address_snapshot: addressSnapshot,
            payment_method: dto.paymentMethod,
            payment_status: online ? 'pending' : 'not_required',
            payment_expires_at: paymentExpiresAt,
            currency: tenant.currency,
            subtotal: totals.subtotal,
            delivery_fee: totals.deliveryFee,
            ...deliverySnapshot(choice),
            discount: totals.discount,
            total: totals.total,
            cash_change_from: dto.cashChangeFrom ?? null,
            placed_at: online ? null : new Date(now),
            items: {
              create: lines.map((l) => ({
                product_id: l.productId,
                name: l.name,
                image: l.image,
                weight: l.weight || null,
                base_price: l.basePrice,
                unit_price: l.unitPrice,
                quantity: l.quantity,
                position: l.position,
                options: {
                  create: l.options.map((o) => ({
                    group_id: o.groupId,
                    group_title: o.groupTitle,
                    option_id: o.optionId,
                    name: o.name,
                    price: o.price,
                    position: o.position,
                  })),
                },
              })),
            },
          },
          include: ORDER_INCLUDE,
        });

        await tx.order_status_event.create({
          data: {
            order_id: created.id,
            from_status: null,
            to_status: status,
            actor: 'customer',
            actor_id: customerId,
          },
        });
        return created;
      })) as OrderWithItems;
    } catch (e) {
      // Ikkita bir xil so'rov bir vaqtda: ikkinchisi unique (customer_id, idempotency_key) ga urilib shu yerga tushadi.
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const raced = await this.findByKey(customerId, idempotencyKey);
        if (raced) return this.replay(raced, requestHash, lang);
      }
      throw e;
    }

    // 10. Commit'dan keyin (fonda): restoranga xabar + eskalatsiya yoki to'lov muddati
    if (online) {
      this.transitions.dispatchEffects(order, [
        { type: 'payment_window', expiresAt: paymentExpiresAt! },
      ]);
    } else {
      this.transitions.dispatchEffects(order, [{ type: 'placed' }]);
    }

    return this.view(order, lang);
  }

  // -------------------------------------------------------------------- read

  async list(
    principal: CustomerPrincipal,
    opts: { activeOnly?: boolean },
    _lang: Lang,
  ) {
    const rows = await this.prisma.customer_order.findMany({
      where: {
        customer_id: principal.customerId,
        organization_id: principal.tenantId,
        ...(opts.activeOnly ? { status: { in: [...ACTIVE_STATUSES] } } : {}),
      },
      orderBy: { created_at: 'desc' },
      take: 50,
      include: ORDER_INCLUDE,
    });
    const { trackPreparation } = await loadKitchenMode(
      this.prisma,
      this.settings,
      principal.tenantId,
    );
    // Ro'yxatda to'lov havolasi qurilmaydi (har buyurtma uchun sozlamani ochish kerak bo'lardi).
    return rows.map((o) =>
      toOrderView(o as OrderWithItems, { trackPreparation }),
    );
  }

  async get(principal: CustomerPrincipal, id: string, lang: Lang) {
    let order = await this.findOwn(principal, id);

    // Navbat o'chgan bo'lsa ham to'lov muddati tugagan buyurtma o'z-o'zidan tuzatiladi.
    if (
      order.status === 'awaiting_payment' &&
      order.payment_expires_at &&
      order.payment_expires_at <= new Date()
    ) {
      try {
        await this.transitions.transition({
          orderId: id,
          to: 'payment_failed',
          actor: 'system',
          note: 'expired',
        });
        order = await this.findOwn(principal, id);
      } catch (e) {
        if (!(e instanceof InvalidTransitionError)) throw e; // to'lov aynan shu daqiqada o'tgan — qayta o'qiymiz
        order = await this.findOwn(principal, id);
      }
    }
    return this.view(order, lang);
  }

  // ----------------------------------------------------------------- actions

  async cancel(principal: CustomerPrincipal, id: string, lang: Lang) {
    const order = await this.findOwn(principal, id);
    if (order.status === 'cancelled') return this.view(order, lang); // ikki marta bekor qilish xato emas

    if (
      !customerCanCancel(
        order.status as OrderStatusName,
        order.fulfillment as FulfillmentName,
      )
    ) {
      throw new AppException('cancel_not_allowed', {
        message: 'The order can no longer be cancelled',
      });
    }
    try {
      await this.transitions.transition({
        orderId: id,
        to: 'cancelled',
        actor: 'customer',
        actorId: principal.customerId,
        reason: 'customer_cancelled',
      });
    } catch (e) {
      // Restoran/to'lov shu soniyada oldinroq o'tgan — bekor qilish endi mumkin emas.
      if (e instanceof InvalidTransitionError) {
        const fresh = await this.findOwn(principal, id);
        if (fresh.status === 'cancelled') return this.view(fresh, lang);
        throw new AppException('cancel_not_allowed', {
          message: 'The order can no longer be cancelled',
        });
      }
      throw e;
    }
    return this.view(await this.findOwn(principal, id), lang);
  }

  async retryPayment(principal: CustomerPrincipal, id: string, lang: Lang) {
    const order = await this.findOwn(principal, id);
    if (
      order.status !== 'payment_failed' ||
      !isOnlineMethod(order.payment_method)
    ) {
      throw new AppException('payment_not_retryable', {
        message: 'Payment cannot be retried now',
      });
    }
    if (
      !(await this.payments.enabledProviders(order.organization_id)).has(
        order.payment_method,
      )
    ) {
      throw new AppException('payment_method_unavailable', {
        message: 'This payment method is not available',
      });
    }

    const settings = await this.settings.get(order.organization_id);
    try {
      await this.transitions.transition({
        orderId: id,
        to: 'awaiting_payment',
        actor: 'customer',
        actorId: principal.customerId,
        paymentExpiresAt: new Date(
          Date.now() + settings.paymentTimeoutSeconds * 1000,
        ),
      });
    } catch (e) {
      if (e instanceof InvalidTransitionError)
        throw new AppException('payment_not_retryable', {
          message: 'Payment cannot be retried now',
        });
      throw e;
    }
    return this.view(await this.findOwn(principal, id), lang);
  }

  // ----------------------------------------------------------------- helpers

  private findByKey(customerId: string, key: string) {
    return this.prisma.customer_order.findUnique({
      where: {
        customer_id_idempotency_key: {
          customer_id: customerId,
          idempotency_key: key,
        },
      },
      include: ORDER_INCLUDE,
    });
  }

  private async replay(
    existing: NonNullable<Awaited<ReturnType<OrderService['findByKey']>>>,
    requestHash: string,
    lang: Lang,
  ) {
    if (existing.request_hash !== requestHash) {
      throw new AppException('idempotency_key_reused', {
        message: 'Idempotency-Key was already used with a different request',
      });
    }
    return this.view(existing as OrderWithItems, lang);
  }

  private async findOwn(
    principal: CustomerPrincipal,
    id: string,
  ): Promise<OrderWithItems> {
    // Boshqa mijoz yoki boshqa tenant buyurtmasi — "topilmadi" (mavjudligini sezdirmaymiz).
    const order = await this.prisma.customer_order.findFirst({
      where: {
        id,
        customer_id: principal.customerId,
        organization_id: principal.tenantId,
      },
      include: ORDER_INCLUDE,
    });
    if (!order)
      throw new AppException('order_not_found', { message: 'Order not found' });
    return order as OrderWithItems;
  }

  private async view(order: OrderWithItems, lang: Lang) {
    const paymentUrl =
      order.status === 'awaiting_payment'
        ? await this.links.buildUrl(order, lang)
        : null;

    let failReason: 'declined' | 'expired' | 'cancelled' | null = null;
    if (order.status === 'payment_failed') {
      const event = await this.prisma.order_status_event.findFirst({
        where: { order_id: order.id, to_status: 'payment_failed' },
        orderBy: { id: 'desc' },
      });
      failReason =
        event?.note === 'expired' || event?.note === 'cancelled'
          ? event.note
          : 'declined';
    }
    const { trackPreparation } = await loadKitchenMode(
      this.prisma,
      this.settings,
      order.organization_id,
    );
    return toOrderView(order, { paymentUrl, failReason, trackPreparation });
  }

  private loadProducts(
    organizationId: string,
    ids: string[],
  ): Promise<Map<string, PricingProduct>> {
    return this.prisma.product
      .findMany({
        where: {
          id: { in: [...new Set(ids)] },
          category: { organization_id: organizationId },
        },
        include: {
          translations: true,
          images: { orderBy: { created_at: 'asc' } },
          additional_product_groups: {
            orderBy: { created_at: 'asc' },
            include: {
              translations: true,
              additional_products: {
                orderBy: { created_at: 'asc' },
                include: { translations: true },
              },
            },
          },
          category: {
            select: {
              is_active: true,
              pos_link: { select: { hidden_in_pos: true } },
            },
          },
          pos_link: { select: { hidden_in_pos: true } },
        },
      })
      .then(
        (rows) =>
          new Map(
            rows.map((p) => {
              // Gone from the POS or hidden there: not orderable, like a hidden dish
              const hidden =
                p.pos_link?.hidden_in_pos || p.category.pos_link?.hidden_in_pos;
              const row = hidden ? { ...p, is_active: false } : p;
              return [p.id, row as unknown as PricingProduct];
            }),
          ),
      );
  }

  /** 409 item_unavailable (`reason: stop_list`) for dishes in the POS stop list of the branch. */
  private async pricesFromPos(organizationId: string): Promise<boolean> {
    const pos = await this.prisma.pos_integration.findUnique({
      where: { organization_id: organizationId },
      select: { status: true },
    });
    return isPosLive(pos?.status);
  }

  private async assertNotStopped(
    items: { itemId: string; optionIds?: string[] }[],
    branchId: string,
  ): Promise<void> {
    const stopped = await this.prisma.pos_stop_item.findMany({
      where: {
        branch_id: branchId,
        product_id: { in: [...new Set(items.map((i) => i.itemId))] },
        integration: { status: { in: ['active', 'needs_reconnect'] } },
      },
      select: { product_id: true, option_id: true },
    });
    if (!stopped.length) return;
    // A row without an option stops the dish; with one, that size of it (the "size" option)
    const dishes = new Set(
      stopped.filter((s) => !s.option_id).map((s) => s.product_id),
    );
    const sizes = new Set(
      stopped.filter((s) => s.option_id).map((s) => s.option_id!),
    );
    const refused = items.flatMap((item, index) =>
      dishes.has(item.itemId) ||
      (item.optionIds ?? []).some((id) => sizes.has(id))
        ? [{ index, itemId: item.itemId, reason: 'stop_list' }]
        : [],
    );
    if (!refused.length) return;
    throw new AppException('item_unavailable', {
      message: 'Some items are unavailable',
      details: { items: refused },
    });
  }

  private async assertOrderingOpen(organizationId: string, initData?: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        delivery_enabled: true,
        published_at: true,
        delivery_mode: true,
      },
    });
    const problem = org
      ? orderingProblem({
          deliveryEnabled: org.delivery_enabled,
          publishedAt: org.published_at,
        })
      : 'ordering_channel_disabled';
    if (problem === 'ordering_channel_disabled') {
      throw new AppException(problem, {
        message: 'The venue does not take online orders',
      });
    }
    if (problem)
      throw new AppException(problem, {
        message: 'The venue is not taking orders right now',
      });
    // Mode miniapp: only from the venue Mini App (docs/TELEGRAM_VERIFICATION.md). The checked visit
    // decides whether the guest gets notifications (notifications/guest-notification.ts)
    return this.miniApp.check(organizationId, initData, org!.delivery_mode);
  }

  private async choosePickupBranch(
    organizationId: string,
    requestedId: string | undefined,
  ) {
    return choosePickupBranch(
      await this.branches.listActiveWithState(organizationId),
      requestedId,
    );
  }
}

export { OrderNotFoundError };

/** The delivery price snapshot of the order (docs/DELIVERY.md, section 6); pickup leaves it null. */
function deliverySnapshot(choice: DeliveryChoiceResult | undefined) {
  if (!choice) return {};
  return {
    delivery_zone_id: choice.zone.id,
    zone_name: choice.zone.name,
    pricing_mode: choice.pricingMode,
    distance_m: choice.price.dM,
    delivery_fee_before_free: choice.price.feeBeforeFree,
    free_applied: choice.price.isFree,
  };
}
