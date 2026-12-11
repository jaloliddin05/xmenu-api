import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { delivery_zone } from '@prisma/client';
import { AppException } from 'src/infra/errors/app-exception';
import {
  fieldError,
  fieldErrorsException,
} from 'src/infra/validators/validation-errors';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import type { ZoneCandidate } from '../domain/delivery-choice';
import {
  MAX_ZONES_PER_BRANCH,
  parseRing,
  polygonProblems,
  storedPolygon,
  WHOLE_AREA_ZONE_NAME,
  zoneWarnings,
} from '../domain/delivery-zone-rules';
import {
  DeliveryZoneInputDto,
  DeliveryZonesViewDto,
  DeliveryZoneViewDto,
} from '../dto/delivery-zone.dto';
import { DeliveryAreaService } from './delivery-area.service';
import { DeliveryChangeNotifier } from './delivery-change.notifier';
import { pricesByZone } from './delivery-settings.service';

type Tx = Prisma.TransactionClient;

const ZONE_ORDER = [{ position: 'asc' }, { id: 'asc' }] as const;

/** A stored zone for the price choice; a broken polygon makes the zone serve nothing (never the whole area). */
export function toZoneCandidate(z: delivery_zone): ZoneCandidate | null {
  const polygon = z.polygon === null ? null : parseRing(z.polygon);
  if (z.polygon !== null && !polygon) return null;
  return {
    id: z.id,
    name: z.name,
    polygon,
    position: z.position,
    price: z.price,
    minOrderSum: z.min_order_sum,
    freeFromSum: z.free_from_sum,
    isActive: z.is_active,
  };
}

const toView = (z: delivery_zone): DeliveryZoneViewDto => ({
  id: z.id,
  name: z.name,
  polygon: z.polygon === null ? null : parseRing(z.polygon),
  position: z.position,
  price: z.price,
  minOrderSum: z.min_order_sum,
  freeFromSum: z.free_from_sum,
  isActive: z.is_active,
});

const noZoneForDelivery = () =>
  new AppException('delivery_enabled_without_zone', {
    message: 'Delivery of the branch needs at least one active zone',
  });

/**
 * Delivery zones of a branch (docs/DELIVERY.md, sections 2, 4, 9): the owner's list, create, change, delete and
 * order, and the zones for the price choice. Writes run under a lock of the branch row, which
 * BranchService.update takes too, so "delivery on with an active zone" always holds.
 */
@Injectable()
export class DeliveryZoneService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly area: DeliveryAreaService,
    private readonly changes: DeliveryChangeNotifier,
  ) {}

  async list(
    organizationId: string,
    branchId: string,
  ): Promise<DeliveryZonesViewDto> {
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, organization_id: organizationId },
      select: { id: true, delivery_enabled: true },
    });
    if (!branch)
      throw new AppException('not_found', { message: 'Branch not found' });
    const [zones, area] = await Promise.all([
      this.prisma.delivery_zone.findMany({
        where: { branch_id: branchId },
        orderBy: [...ZONE_ORDER],
      }),
      this.area.parts(organizationId),
    ]);
    const views = zones.map(toView);
    return {
      branchId,
      deliveryEnabled: branch.delivery_enabled,
      zones: views,
      warnings: zoneWarnings(views, area),
    };
  }

  async create(
    organizationId: string,
    branchId: string,
    dto: DeliveryZoneInputDto,
  ): Promise<DeliveryZonesViewDto> {
    assertPolygon(dto.polygon);
    await this.write(organizationId, branchId, async (tx, zones) => {
      if (zones.length >= MAX_ZONES_PER_BRANCH)
        throw new AppException('delivery_zone_limit', {
          message: `At most ${MAX_ZONES_PER_BRANCH} zones per branch`,
          details: { limit: MAX_ZONES_PER_BRANCH },
        });
      const data = zoneData(dto, zones.length + 1);
      await assertPriced(tx, organizationId, data, null);
      if (data.polygon === null) assertNoOtherWholeArea(zones, null);
      await tx.delivery_zone.create({
        data: {
          branch_id: branchId,
          ...data,
          polygon: data.polygon ?? Prisma.DbNull,
          position: zones.reduce((max, z) => Math.max(max, z.position), -1) + 1,
        },
      });
    });
    return this.list(organizationId, branchId);
  }

  async update(
    organizationId: string,
    branchId: string,
    zoneId: string,
    dto: DeliveryZoneInputDto,
  ): Promise<DeliveryZonesViewDto> {
    assertPolygon(dto.polygon);
    await this.write(organizationId, branchId, async (tx, zones, branch) => {
      const zone = zones.find((z) => z.id === zoneId);
      if (!zone)
        throw new AppException('not_found', { message: 'Zone not found' });
      const data = zoneData(dto, zones.indexOf(zone) + 1);
      await assertPriced(tx, organizationId, data, zoneId);
      if (data.polygon === null) assertNoOtherWholeArea(zones, zoneId);
      if (
        branch.delivery_enabled &&
        !data.is_active &&
        !zones.some((z) => z.id !== zoneId && z.is_active)
      )
        throw noZoneForDelivery();
      await tx.delivery_zone.update({
        where: { id: zoneId },
        data: { ...data, polygon: data.polygon ?? Prisma.DbNull },
      });
    });
    return this.list(organizationId, branchId);
  }

  async remove(
    organizationId: string,
    branchId: string,
    zoneId: string,
  ): Promise<DeliveryZonesViewDto> {
    await this.write(organizationId, branchId, async (tx, zones, branch) => {
      if (!zones.some((z) => z.id === zoneId))
        throw new AppException('not_found', { message: 'Zone not found' });
      if (
        branch.delivery_enabled &&
        !zones.some((z) => z.id !== zoneId && z.is_active)
      )
        throw noZoneForDelivery();
      await tx.delivery_zone.delete({ where: { id: zoneId } });
    });
    return this.list(organizationId, branchId);
  }

  /** New order of every zone of the branch: the first one wins where zones overlap. */
  async reorder(
    organizationId: string,
    branchId: string,
    ids: string[],
  ): Promise<DeliveryZonesViewDto> {
    await this.write(organizationId, branchId, async (tx, zones) => {
      const known = new Set(zones.map((z) => z.id));
      if (
        ids.length !== zones.length ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => known.has(id))
      )
        throw fieldError(
          'ids',
          'mismatch',
          'ids must list every zone of the branch once',
        );
      for (const [position, id] of ids.entries())
        await tx.delivery_zone.update({ where: { id }, data: { position } });
    });
    return this.list(organizationId, branchId);
  }

  /** Zones of every branch of the venue for the price choice, by branch. */
  async forPricing(
    organizationId: string,
  ): Promise<Map<string, ZoneCandidate[]>> {
    const rows = await this.prisma.delivery_zone.findMany({
      where: { branch: { organization_id: organizationId } },
      orderBy: [...ZONE_ORDER],
    });
    const byBranch = new Map<string, ZoneCandidate[]>();
    for (const row of rows) {
      const zone = toZoneCandidate(row);
      if (!zone) continue;
      byBranch.set(row.branch_id, [
        ...(byBranch.get(row.branch_id) ?? []),
        zone,
      ]);
    }
    return byBranch;
  }

  /**
   * One zone write: the branch row locked (another venue's branch → 404), its zones read under the lock, then
   * the change; after the commit the caches and guest pages follow (DeliveryChangeNotifier).
   */
  private async write(
    organizationId: string,
    branchId: string,
    change: (
      tx: Tx,
      zones: delivery_zone[],
      branch: { delivery_enabled: boolean },
    ) => Promise<void>,
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        // The venue row first, as DeliverySettingsService.replace does: the mode and the zone prices are
        // checked against each other under one lock, then the branch row (the order is the same everywhere)
        const venue = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM organization WHERE id = ${organizationId} FOR UPDATE`;
        if (venue.length === 0)
          throw new AppException('not_found', { message: 'Venue not found' });
        const locked = await tx.$queryRaw<{ delivery_enabled: boolean }[]>`
          SELECT delivery_enabled FROM branch
          WHERE id = ${branchId} AND organization_id = ${organizationId} FOR UPDATE`;
        if (locked.length === 0)
          throw new AppException('not_found', { message: 'Branch not found' });
        const zones = await tx.delivery_zone.findMany({
          where: { branch_id: branchId },
          orderBy: [...ZONE_ORDER],
        });
        await change(tx, zones, locked[0]);
      });
    } catch (e) {
      // The partial unique index keeps one whole-area zone per branch even if the check above raced
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        throw wholeAreaExists();
      throw e;
    }
    await this.changes.changed(organizationId);
  }
}

function assertPolygon(polygon: unknown) {
  const problems = polygonProblems(polygon);
  if (problems.length)
    throw fieldErrorsException('delivery_zone_invalid_polygon', problems);
}

const wholeAreaExists = () =>
  fieldErrorsException('delivery_zone_invalid_polygon', [
    {
      field: 'polygon',
      code: 'whole_area_exists',
      message: 'The branch already has a whole delivery area zone',
    },
  ]);

function assertNoOtherWholeArea(zones: delivery_zone[], except: string | null) {
  if (zones.some((z) => z.polygon === null && z.id !== except))
    throw wholeAreaExists();
}

/** Columns of a zone from the request; `number` names an unnamed drawn zone ("Зона N"). */
function zoneData(dto: DeliveryZoneInputDto, number: number) {
  const polygon = storedPolygon(dto.polygon);
  return {
    name:
      dto.name?.trim() ||
      (polygon === null ? WHOLE_AREA_ZONE_NAME : `Зона ${number}`),
    polygon,
    price: dto.price ?? null,
    min_order_sum: dto.minOrderSum || null,
    free_from_sum: dto.freeFromSum ?? null,
    is_active: dto.isActive ?? true,
  };
}

/** In a mode that prices by zone an active zone needs a price (zone_price_required). */
async function assertPriced(
  tx: Tx,
  organizationId: string,
  data: { price: number | null; is_active: boolean },
  zoneId: string | null,
) {
  if (data.price !== null || !data.is_active) return;
  const settings = await tx.delivery_settings.findUnique({
    where: { organization_id: organizationId },
    select: { pricing_mode: true },
  });
  if (settings && pricesByZone(settings.pricing_mode))
    throw new AppException('zone_price_required', {
      message: 'An active zone needs a price in this mode',
      details: { zoneIds: zoneId ? [zoneId] : [] },
    });
}
