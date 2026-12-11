import { Injectable } from '@nestjs/common';
import type { delivery_settings } from '@prisma/client';
import { AppException } from 'src/infra/errors/app-exception';
import { fieldError } from 'src/infra/validators/validation-errors';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import {
  DeliveryFee,
  deliveryFee,
  DeliveryPricing,
  DeliveryPricingMode,
  ZONE_PRICED_MODES,
} from '../domain/delivery-fee';
import {
  DeliveryFeeCheckDto,
  DeliverySettingsDto,
  DeliverySettingsViewDto,
} from '../dto/delivery-settings.dto';
import { DeliveryChangeNotifier } from './delivery-change.notifier';

const toPricing = (row: delivery_settings): DeliveryPricing => ({
  pricingMode: row.pricing_mode,
  fixedPrice: row.fixed_price,
  basePrice: row.base_price,
  includedKm: row.included_km,
  perKmPrice: row.per_km_price,
  roundingStep: row.rounding_step,
  distanceCoeffPermille: row.distance_coeff_permille,
});

/** Active zones of the venue without a price: they block the modes that price by zone. */
export async function unpricedActiveZones(
  db: Pick<PrismaService, 'delivery_zone'>,
  organizationId: string,
): Promise<string[]> {
  const rows = await db.delivery_zone.findMany({
    where: {
      branch: { organization_id: organizationId },
      is_active: true,
      price: null,
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.id);
}

export const pricesByZone = (mode: DeliveryPricingMode) =>
  ZONE_PRICED_MODES.includes(mode);

/**
 * Delivery pricing of the venue (docs/DELIVERY.md, sections 2-3, 9): GET/PUT
 * /organization/:id/delivery-settings, the price calculator, and the settings for the price of an order.
 */
@Injectable()
export class DeliverySettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changes: DeliveryChangeNotifier,
  ) {}

  /** The stored settings; a missing row is a data error (created at signup), never substituted. */
  async get(organizationId: string): Promise<DeliveryPricing> {
    const row = await this.prisma.delivery_settings.findUnique({
      where: { organization_id: organizationId },
    });
    if (!row)
      throw new AppException('settings_missing', {
        message: 'Delivery settings are missing',
        cause: `delivery_settings row missing for ${organizationId}`,
      });
    return toPricing(row);
  }

  async view(organizationId: string): Promise<DeliverySettingsViewDto> {
    return this.get(organizationId);
  }

  /**
   * Replaces the settings. A mode that prices by zone needs a price on every active zone (zone_price_required
   * lists them). Under a lock of the venue row: a zone saved meanwhile is seen.
   */
  async replace(
    organizationId: string,
    dto: DeliverySettingsDto,
  ): Promise<DeliverySettingsViewDto> {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM organization WHERE id = ${organizationId} FOR UPDATE`;
      if (locked.length === 0)
        throw new AppException('not_found', { message: 'Venue not found' });
      if (pricesByZone(dto.pricingMode)) {
        const zoneIds = await unpricedActiveZones(tx, organizationId);
        if (zoneIds.length > 0)
          throw new AppException('zone_price_required', {
            message: 'Every active zone needs a price in this mode',
            details: { zoneIds },
          });
      }
      const data = {
        pricing_mode: dto.pricingMode,
        fixed_price: dto.fixedPrice,
        base_price: dto.basePrice,
        included_km: dto.includedKm,
        per_km_price: dto.perKmPrice,
        rounding_step: dto.roundingStep,
        distance_coeff_permille: dto.distanceCoeffPermille,
      };
      const updated = await tx.delivery_settings.updateMany({
        where: { organization_id: organizationId },
        data,
      });
      if (updated.count === 0)
        throw new AppException('settings_missing', {
          message: 'Delivery settings are missing',
          cause: `delivery_settings row missing for ${organizationId}`,
        });
    });
    await this.changes.changed(organizationId);
    return this.view(organizationId);
  }

  /** The calculator: the price of a delivery by distance and items sum, with every step of the formula. */
  async check(
    organizationId: string,
    dto: DeliveryFeeCheckDto,
  ): Promise<DeliveryFee> {
    const settings = dto.settings ?? (await this.get(organizationId));
    // A zone price is a required input of these modes: the calculator never turns a missing one into 0
    if (pricesByZone(settings.pricingMode) && dto.zone?.price == null)
      throw fieldError(
        'zone.price',
        'required',
        'The zone price is required in this mode',
      );
    return deliveryFee({
      settings,
      zone: {
        price: dto.zone?.price ?? null,
        minOrderSum: dto.zone?.minOrderSum || null,
        freeFromSum: dto.zone?.freeFromSum ?? null,
      },
      rawM: dto.distanceM,
      itemsSum: dto.itemsSum,
    });
  }
}
