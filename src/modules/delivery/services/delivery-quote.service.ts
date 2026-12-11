import { Injectable } from '@nestjs/common';
import { AppException } from 'src/infra/errors/app-exception';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import {
  distanceKm,
  LatLng,
  priceDelivery,
} from 'src/modules/branch/domain/delivery-pricing';
import { BranchService } from 'src/modules/branch/services/branch.service';
import { branchRateFor } from 'src/modules/order/domain/branch-choice';
import { OrderSettingsService } from 'src/modules/order/services/order-settings.service';
import { orderingProblem } from 'src/modules/organization/domain/publication';
import { chooseDelivery, ZoneCandidate } from '../domain/delivery-choice';
import {
  DeliveryFee,
  deliveryFee,
  DeliveryPricingMode,
} from '../domain/delivery-fee';
import {
  DeliveryPriceCheckDto,
  DeliveryQuoteDto,
  QUOTE_REASONS,
  QuoteReason,
} from '../dto/delivery-pricing.dto';
import { DeliveryAreaService } from './delivery-area.service';
import { DeliveryPricingService } from './delivery-pricing.service';
import {
  DeliverySettingsService,
  pricesByZone,
} from './delivery-settings.service';
import { DeliveryZoneService } from './delivery-zone.service';

export interface DeliveryChoiceResult {
  branch: { id: string; title: string; address: string };
  zone: ZoneCandidate;
  pricingMode: DeliveryPricingMode;
  price: DeliveryFee;
}

const km = (value: number) => Math.round(value * 100) / 100;

/**
 * The delivery branch, zone and price for an address (docs/DELIVERY.md, sections 4-6): one path for the cart
 * quote (GET /delivery/quote) and POST /orders, so the guest sees the price the order is placed with.
 */
@Injectable()
export class DeliveryQuoteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branches: BranchService,
    private readonly settings: OrderSettingsService,
    private readonly pricing: DeliveryPricingService,
    private readonly area: DeliveryAreaService,
    private readonly deliverySettings: DeliverySettingsService,
    private readonly zones: DeliveryZoneService,
  ) {}

  /**
   * Branch, zone and price for an order; throws the reason (delivery-choice.ts) when no branch can deliver
   * there now. The minimum is not checked here: price.shortfall tells the caller.
   * @param itemsSum items after discounts, without delivery (order-money.ts itemsSum)
   */
  async choose(
    organizationId: string,
    address: LatLng | null,
    itemsSum: number,
  ): Promise<DeliveryChoiceResult> {
    const [all, zones, area, settings] = await Promise.all([
      this.branches.listActiveWithState(organizationId),
      this.zones.forPricing(organizationId),
      this.area.parts(organizationId),
      this.deliverySettings.get(organizationId),
    ]);
    const { candidate, zone, rawM } = chooseDelivery(
      all.map((c) => ({ ...c, zones: zones.get(c.branch.id) ?? [] })),
      address,
      area,
      pricesByZone(settings.pricingMode),
    );
    const { id, title, address: branchAddress } = candidate.branch;
    return {
      branch: { id, title, address: branchAddress },
      zone,
      pricingMode: settings.pricingMode,
      price: deliveryFee({ settings, zone, rawM, itemsSum }),
    };
  }

  /** GET /delivery/quote: never throws for a reason the guest should see, it is returned as `reason`. */
  async quote(
    organizationId: string,
    address: LatLng,
    itemsSum: number,
  ): Promise<DeliveryQuoteDto> {
    // Read fresh like POST /orders: a paused channel shows at once
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { delivery_enabled: true, published_at: true },
    });
    if (!org) throw new AppException('tenant_not_found');
    const problem = orderingProblem({
      deliveryEnabled: org.delivery_enabled,
      publishedAt: org.published_at,
    });
    if (problem) return unavailable(problem);

    let choice: DeliveryChoiceResult;
    try {
      choice = await this.choose(organizationId, address, itemsSum);
    } catch (e) {
      if (e instanceof AppException && isQuoteReason(e.code)) {
        const opensAt = e.details?.opensAt;
        return unavailable(
          e.code,
          typeof opensAt === 'string' ? opensAt : null,
        );
      }
      throw e;
    }
    const q = quoteOf(choice);
    return {
      available: q.shortfall === 0,
      reason: q.shortfall === 0 ? null : 'min_order_not_reached',
      ...q,
      nextOpenAt: null,
    };
  }

  /**
   * Deprecated (wave 19, dropped in 23E): GET /branch/:id/delivery-pricing/check, what this branch charged by
   * the wave 19 rules. Delivery v2 has POST /organization/:id/delivery-settings/check.
   */
  async check(
    organizationId: string,
    branchId: string,
    address: LatLng,
    subtotal: number,
  ): Promise<DeliveryPriceCheckDto> {
    const [branch, settings, area] = await Promise.all([
      this.pricing.ownBranch(organizationId, branchId),
      this.settings.get(organizationId),
      this.area.forPricing(organizationId),
    ]);
    const from: LatLng = [branch.latitude, branch.longitude];
    const { inArea, rate } = branchRateFor(branch.rules, from, address, area);
    // A branch that takes no delivery covers nothing, whatever its rules say (as for the guest).
    if (!branch.accepts_delivery || !rate) {
      return {
        covered: false,
        inArea,
        reason: branch.accepts_delivery
          ? 'out_of_delivery_zone'
          : 'fulfillment_unavailable',
        rule: null,
        zoneIndex: null,
        distanceKm: km(distanceKm(from, address)),
        deliveryFee: null,
        freeFrom: null,
        minOrder: null,
        shortBy: 0,
      };
    }
    const price = priceDelivery(
      branch.rules,
      rate,
      subtotal,
      settings.deliveryPriceStep,
      area?.defaultRule ?? null,
    );
    return {
      covered: true,
      inArea,
      reason: null,
      rule: rate.rule,
      zoneIndex: price.zoneIndex,
      distanceKm: km(price.distanceKm),
      deliveryFee: price.deliveryFee,
      freeFrom: price.freeFrom,
      minOrder: price.minOrder,
      shortBy: price.shortBy,
    };
  }
}

const isQuoteReason = (code: string): code is QuoteReason =>
  (QUOTE_REASONS as readonly string[]).includes(code);

/** The quote fields of a choice: GET /delivery/quote and the details of 409 delivery_fee_changed. */
export function quoteOf({ branch, zone, price }: DeliveryChoiceResult) {
  return {
    branchId: branch.id,
    zoneId: zone.id,
    distanceM: price.dM,
    fee: price.fee,
    feeBeforeFree: price.feeBeforeFree,
    isFree: price.isFree,
    freeFromSum: zone.freeFromSum,
    freeRemaining: price.freeRemaining,
    minOrderSum: zone.minOrderSum,
    shortfall: price.shortfall,
  };
}

function unavailable(
  reason: QuoteReason,
  nextOpenAt: string | null = null,
): DeliveryQuoteDto {
  return {
    available: false,
    reason,
    branchId: null,
    zoneId: null,
    distanceM: null,
    fee: null,
    feeBeforeFree: null,
    isFree: null,
    freeFromSum: null,
    freeRemaining: null,
    minOrderSum: null,
    shortfall: null,
    nextOpenAt,
  };
}
