import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { Lang } from 'src/infra/http/request-helpers';
import {
  BranchStatus,
  branchStatus,
  evaluateOpenState,
  formatHours,
  hasSchedule,
  closesAtIso,
  opensAtIso,
  OpenState,
} from '../domain/branch-hours';
import { BranchWithSchedule, toSchedule } from './branch-schedule.mapper';
import { RevalidateService } from 'src/modules/revalidate-queue/revalidate.service';
import {
  CreateBranchDto,
  SetWorkingHoursDto,
  UpdateBranchDto,
  CreateHoursExceptionDto,
} from '../dto/branch.dto';
import { AppException } from 'src/infra/errors/app-exception';
import { DeliveryChangeNotifier } from 'src/modules/delivery/services/delivery-change.notifier';

const withSchedule = {
  working_hours: { orderBy: { weekday: 'asc' } },
  hours_exceptions: {
    // Faqat yaqin kunlar kerak: o'tgan istisnolar hisobga kirmaydi
    where: { date: { gte: new Date(Date.now() - 2 * 24 * 3600 * 1000) } },
  },
} as const;

/** GET /branches javobi (docs/BRANCHES_API.md). */
export interface BranchView {
  id: string;
  title: string;
  address: string;
  latitude: number;
  longitude: number;
  hours: string;
  phone: string | null;
  isOpen: boolean;
  /** ISO 8601 with the branch's UTC offset, e.g. 2026-11-11T09:00:00+05:00 */
  opensAt: string | null;
  /** Open: the end of the current interval (ISO 8601, branch offset); the client reads the list again then */
  closesAt: string | null;
  status: BranchStatus;
}

export function toBranchView(
  b: BranchWithSchedule,
  lang: Lang,
  now = new Date(),
): BranchView {
  const schedule = toSchedule(b);
  const state = evaluateOpenState(schedule, now);
  return {
    id: b.id,
    title: b.title,
    address: b.address,
    latitude: b.latitude,
    longitude: b.longitude,
    hours: formatHours(schedule.days, lang),
    phone: b.phone,
    isOpen: state.isOpen,
    opensAt: opensAtIso(state, schedule.timezone),
    closesAt: closesAtIso(state, schedule.timezone),
    status: branchStatus(schedule, state),
  };
}

@Injectable()
export class BranchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly revalidate: RevalidateService,
    private readonly deliveryChanges: DeliveryChangeNotifier,
  ) {}

  /** Branch list, hours and open state are shown by the delivery site. */
  private async changed<T>(organizationId: string, result: T): Promise<T> {
    await this.revalidate.addRevalidationJob({
      tenantId: organizationId,
      route: 'branches',
    });
    return result;
  }

  /** Mijoz uchun: faqat faol filiallar, admin belgilagan tartibda. */
  async listPublic(organizationId: string, lang: Lang): Promise<BranchView[]> {
    const rows = await this.prisma.branch.findMany({
      where: { organization_id: organizationId, is_active: true },
      include: withSchedule,
      orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
    });
    const now = new Date();
    return rows.map((b) => toBranchView(b, lang, now));
  }

  /** Buyurtma uchun: filial + hozirgi ochiq/yopiqligi (GET /branches bilan BIR XIL funksiya). */
  async findActiveWithState(organizationId: string, branchId: string) {
    const b = await this.prisma.branch.findFirst({
      where: { id: branchId, organization_id: organizationId, is_active: true },
      include: withSchedule,
    });
    if (!b) return null;
    const state: OpenState = evaluateOpenState(toSchedule(b), new Date());
    return { branch: b, state };
  }

  /** Barcha faol filiallar + ochiq/yopiqligi (buyurtma uchun filial tanlash). */
  async listActiveWithState(organizationId: string) {
    const rows = await this.prisma.branch.findMany({
      where: { organization_id: organizationId, is_active: true },
      include: withSchedule,
      orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
    });
    const now = new Date();
    return rows.map((branch) => {
      const schedule = toSchedule(branch);
      const state = evaluateOpenState(schedule, now);
      return {
        branch,
        scheduled: hasSchedule(schedule),
        state,
        // The same form as GET /branches: branch_closed reports it as is
        opensAt: opensAtIso(state, schedule.timezone),
      };
    });
  }

  // ---------------------------------------------------------- xodimlar

  async listAdmin(organizationId: string) {
    const rows = await this.prisma.branch.findMany({
      where: { organization_id: organizationId },
      include: {
        working_hours: { orderBy: { weekday: 'asc' } },
        hours_exceptions: { orderBy: { date: 'asc' } },
      },
      orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }],
    });
    return rows;
  }

  async create(organizationId: string, dto: CreateBranchDto) {
    // A new branch has no zones yet: delivery is switched on after the first zone
    if (dto.deliveryEnabled) throw noZoneForDelivery();
    const branch = await this.prisma.branch.create({
      data: {
        organization_id: organizationId,
        title: dto.title,
        address: dto.address,
        latitude: dto.latitude,
        longitude: dto.longitude,
        phone: dto.phone,
        timezone: dto.timezone,
        sort_order: dto.sortOrder,
        accepts_pickup: dto.acceptsPickup,
      },
    });
    return this.changed(organizationId, branch);
  }

  async update(organizationId: string, id: string, dto: UpdateBranchDto) {
    const before = await this.requireOwn(organizationId, id);
    const branch = await this.prisma.$transaction(async (tx) => {
      if (dto.deliveryEnabled) {
        // Under the branch row lock the zone writes take too (DeliveryZoneService): the last active zone cannot
        // go away while delivery is being switched on
        await tx.$queryRaw`SELECT id FROM branch WHERE id = ${id} FOR UPDATE`;
        const active = await tx.delivery_zone.count({
          where: { branch_id: id, is_active: true },
        });
        if (active === 0) throw noZoneForDelivery();
      }
      return tx.branch.update({
        where: { id },
        data: {
          title: dto.title,
          address: dto.address,
          latitude: dto.latitude,
          longitude: dto.longitude,
          phone: dto.phone,
          timezone: dto.timezone,
          sort_order: dto.sortOrder,
          is_active: dto.isActive,
          accepts_pickup: dto.acceptsPickup,
          delivery_enabled: dto.deliveryEnabled,
        },
      });
    });
    // Delivery from the branch on or off changes what the guest sites offer (tenant cache, config, branches)
    if (
      dto.deliveryEnabled !== undefined &&
      dto.deliveryEnabled !== before.delivery_enabled
    )
      await this.deliveryChanges.changed(organizationId);
    return this.changed(organizationId, branch);
  }

  /** Haftalik jadvalni to'liq almashtiradi (PUT semantikasi). */
  async setWorkingHours(
    organizationId: string,
    id: string,
    dto: SetWorkingHoursDto,
  ) {
    await this.requireOwn(organizationId, id);
    await this.prisma.$transaction([
      this.prisma.branch_working_hours.deleteMany({ where: { branch_id: id } }),
      this.prisma.branch_working_hours.createMany({
        data: dto.days.map((d) => ({
          branch_id: id,
          weekday: d.weekday,
          opens_at: d.opensAt ?? '00:00',
          closes_at: d.closesAt ?? '00:00',
          is_24h: d.is24h ?? false,
          is_closed: d.isClosed ?? false,
        })),
      }),
    ]);
    return this.changed(
      organizationId,
      await this.prisma.branch_working_hours.findMany({
        where: { branch_id: id },
        orderBy: { weekday: 'asc' },
      }),
    );
  }

  async addException(
    organizationId: string,
    id: string,
    dto: CreateHoursExceptionDto,
  ) {
    await this.requireOwn(organizationId, id);
    const date = new Date(`${dto.date}T00:00:00Z`);
    const exception = await this.prisma.branch_hours_exception.upsert({
      where: { branch_id_date: { branch_id: id, date } },
      create: {
        branch_id: id,
        date,
        opens_at: dto.opensAt,
        closes_at: dto.closesAt,
        is_24h: dto.is24h ?? false,
        is_closed: dto.isClosed ?? false,
        note: dto.note,
      },
      update: {
        opens_at: dto.opensAt,
        closes_at: dto.closesAt,
        is_24h: dto.is24h ?? false,
        is_closed: dto.isClosed ?? false,
        note: dto.note,
      },
    });
    return this.changed(organizationId, exception);
  }

  async removeException(
    organizationId: string,
    id: string,
    exceptionId: string,
  ) {
    await this.requireOwn(organizationId, id);
    await this.prisma.branch_hours_exception.deleteMany({
      where: { id: exceptionId, branch_id: id },
    });
    await this.changed(organizationId, undefined);
  }

  /**
   * Buyurtmasi bor filial o'chirilmaydi (buyurtmalar unga ishora qiladi) — faqat
   * yashiriladi (is_active=false). Buyurtmasiz filial to'liq o'chadi.
   */
  async remove(
    organizationId: string,
    id: string,
  ): Promise<{ deleted: boolean }> {
    await this.requireOwn(organizationId, id);
    const orders = await this.prisma.customer_order.count({
      where: { branch_id: id },
    });
    if (orders > 0) {
      await this.prisma.branch.update({
        where: { id },
        data: { is_active: false },
      });
      return this.changed(organizationId, { deleted: false });
    }
    await this.prisma.branch.delete({ where: { id } });
    return this.changed(organizationId, { deleted: true });
  }

  private async requireOwn(organizationId: string, id: string) {
    const b = await this.prisma.branch.findFirst({
      where: { id, organization_id: organizationId },
      select: { id: true, delivery_enabled: true },
    });
    if (!b)
      throw new AppException('not_found', { message: 'Branch not found' });
    return b;
  }
}

const noZoneForDelivery = () =>
  new AppException('delivery_enabled_without_zone', {
    message: 'Delivery needs at least one active zone of the branch',
  });
