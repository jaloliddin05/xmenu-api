import { Injectable, Optional } from '@nestjs/common';
import { organization as Organization, Prisma } from '@prisma/client';

import { PrismaService } from '../../_prisma/prisma.service';
import { CreateOrganizationDto } from '../dto';
import { FileService } from 'src/modules/file/file.service';
import UpdateOrganizationDto from '../dto/update-organization.dto';
import { parseOrganizationType } from '../models/organization.model';
import { RevalidateService } from 'src/modules/revalidate-queue/revalidate.service';
import { TenantService } from 'src/modules/tenant/tenant.service';
import { assertOwnTranslations } from 'src/modules/product/services/menu-ownership';
import { TelegramBotProfileService } from 'src/modules/telegram/telegram-bot-profile.service';
import { randomSlug, SLUG_MAX, slugify } from '../domain/slug';
import {
  PLATFORM_CHANNELS,
  PLATFORM_DELIVERY_SETTINGS,
  PLATFORM_ORDER_SETTINGS,
  PLATFORM_SETTINGS,
} from '../domain/platform-defaults';
import { parseTenantId } from 'src/modules/tenant/tenant-key';
import { AppException } from 'src/infra/errors/app-exception';
import { ACTIVE_STATUSES } from 'src/modules/order/domain/order-state-machine';
import { PosSyncQueue } from 'src/modules/pos/services/pos-sync.queue';
import { LiveEventBus } from 'src/modules/live/live-event-bus';
import { StaffSidDenylist } from 'src/modules/auth/session/staff-sid-denylist';

/** The user who signs the venue up and becomes its owner. */
export interface StaffOwner {
  id: string;
  phone: string;
  first_name: string | null;
  last_name: string | null;
}

const slugTaken = () =>
  new AppException('slug_taken', { message: 'Slug is already taken' });

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly fileService: FileService,
    private readonly revalidateService: RevalidateService,
    private readonly tenants: TenantService,
    private readonly botProfile: TelegramBotProfileService,
    private readonly posSync: PosSyncQueue,
    private readonly staffSids: StaffSidDenylist,
    @Optional() private readonly live?: LiveEventBus,
  ) {}

  /** Creates the venue with its owner row in organization_member (role owner, active). */
  /**
   * A venue was just registered (after the commit). Guest pages are cached without a time limit, so a visit to its
   * address before the registration (a cached "venue unavailable") is dropped now (docs/REVALIDATE.md).
   */
  async announceCreated(id: string): Promise<void> {
    try {
      await this.revalidateService.addRevalidationJob({
        tenantId: id,
        route: 'organization',
      });
    } catch {
      // the queue is down: the next change of the venue refreshes its pages
    }
  }

  async create(
    data: CreateOrganizationDto,
    owner: StaffOwner,
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx ?? this.prismaService;
    const existingOrg = (
      await db.organization_member.findUnique({
        where: { user_id: owner.id },
        include: { organization: true },
      })
    )?.organization;

    const type = parseOrganizationType(data.type as string);
    const slug = await this.generateUniqueSlug(data.name, existingOrg?.id, tx);

    // 🔁 agar organization allaqachon bor bo‘lsa — update qilamiz
    if (existingOrg) {
      const updatedOrg = await db.organization.update({
        where: { id: existingOrg.id },
        data: {
          ...data,
          slug,
          type,
          // A row left by the old signup flow may predate the settings tables
          settings: {
            upsert: { create: { ...PLATFORM_SETTINGS }, update: {} },
          },
          order_settings: {
            upsert: { create: { ...PLATFORM_ORDER_SETTINGS }, update: {} },
          },
          delivery_settings: {
            upsert: { create: { ...PLATFORM_DELIVERY_SETTINGS }, update: {} },
          },
        },
      });
      return updatedOrg;
    }

    // 🌍 organization yaratilganda 3 tilda translation create qilish
    const organization = await db.organization.create({
      data: {
        ...data,
        slug,
        type,
        members: {
          create: {
            user_id: owner.id,
            role: 'owner',
            status: 'active',
            phone: owner.phone,
            first_name: owner.first_name ?? '',
            last_name: owner.last_name,
            activated_at: new Date(),
          },
        },
        ...PLATFORM_CHANNELS,
        // Settings rows always exist; readers never substitute missing values (platform-defaults.ts)
        settings: { create: { ...PLATFORM_SETTINGS } },
        order_settings: { create: { ...PLATFORM_ORDER_SETTINGS } },
        delivery_settings: { create: { ...PLATFORM_DELIVERY_SETTINGS } },
        translations: {
          create: [
            {
              lang: 'uz',
              description: '',
            },
            {
              lang: 'en',
              description: '',
            },
            {
              lang: 'ru',
              description: '',
            },
          ],
        },
      },
      include: {
        translations: true,
      },
    });

    return organization;
  }

  /** An owner may only act on their own organization; any other id looks like it does not exist. */
  assertOwn(id: string, organizationId: string) {
    if (id !== organizationId)
      throw new AppException('not_found', {
        message: 'Organization not found',
      });
  }

  async findOne(id: string) {
    const isNumber = !isNaN(Number(id));
    let organization: Organization | null;

    if (isNumber) {
      organization = await this.prismaService.organization.findUnique({
        where: { int_id: Number(id) },
      });
    } else {
      organization = await this.prismaService.organization.findUnique({
        where: { id },
      });
    }

    if (!organization) {
      throw new AppException('not_found', {
        message: `Organization not found`,
      });
    }

    return organization;
  }

  /** Slug of an active venue by its id (QR redirect /organization/{id}); null for anything else. */
  async findActiveSlug(id: string): Promise<string | null> {
    const tenantId = parseTenantId(id);
    if (!tenantId) return null;
    const organization = await this.prismaService.organization.findFirst({
      where: { id: tenantId, is_active: true },
      select: { slug: true },
    });
    return organization?.slug ?? null;
  }

  async findById(id: string) {
    const organization = await this.prismaService.organization.findUnique({
      where: { id },
      include: {
        logo: true,
        banner: true,
      },
    });
    return organization;
  }

  async update(
    id: string,
    organizationId: string,
    data: UpdateOrganizationDto,
    logo?: Express.Multer.File,
    banner?: Express.Multer.File,
  ) {
    // Ownership first: nothing (not even the logo/banner files) is touched for someone else's venue
    this.assertOwn(id, organizationId);
    if (data.translations?.length) {
      const own = await this.prismaService.organization_translation.findMany({
        where: { organization_id: id },
        select: { id: true },
      });
      assertOwnTranslations(own, data.translations);
    }

    const files: { logo_id?: string; banner_id?: string } = {};

    // 1️⃣ logo va banner
    if (logo) {
      const newLogo = await this.updateImage(logo, id, 'logo');
      files.logo_id = newLogo.id;
    }

    if (banner) {
      const newBanner = await this.updateImage(banner, id, 'banner');
      files.banner_id = newBanner.id;
    }

    // 2️⃣ mavjud organization ni topamiz
    const existing = await this.prismaService.organization.findUnique({
      where: { id },
    });
    if (!existing)
      throw new AppException('not_found', {
        message: 'Organization not found',
      });

    // 3️⃣ type ni moslashtirish
    if (data.type) data.type = parseOrganizationType(data.type);

    // 6️⃣ translations ni yangilash
    if (data.translations?.length) {
      for (const t of data.translations) {
        await this.prismaService.organization_translation.update({
          where: { id: t.id },
          data: {
            lang: t.lang,
            description: t.description,
          },
        });
      }
    }

    delete data.translations;

    // 5️⃣ asosiy organization yangilash
    await this.prismaService.organization.update({
      where: { id },
      // `data` is the update DTO (it also types relations the owner API never sets here)
      data: { ...data, ...files } as Prisma.organizationUncheckedUpdateInput,
      include: { logo: true, banner: true },
    });
    // The name feeds the cached tenant (brand name in SMS)
    this.tenants.invalidate(id);

    await this.revalidateService.addRevalidationJob({
      tenantId: id,
      route: 'organization',
      slug: existing.slug,
      oldSlug: null,
    });

    // 7️⃣ yangilangan ma’lumotni qaytarish
    return await this.prismaService.organization.findUnique({
      where: { id },
      include: {
        logo: true,
        banner: true,
        translations: true,
      },
    });
  }

  /**
   * PUT /organization/:id/slug (a critical action, @StepUp): the public address changes. The same slug changes
   * nothing. Guest pages of both addresses are revalidated, and the Mini App menu button follows the new address.
   */
  async changeSlug(
    id: string,
    organizationId: string,
    slug: string,
  ): Promise<{ slug: string }> {
    this.assertOwn(id, organizationId);
    const existing = await this.prismaService.organization.findUnique({
      where: { id },
      select: { slug: true },
    });
    if (!existing)
      throw new AppException('not_found', {
        message: 'Organization not found',
      });
    if (slug === existing.slug) return { slug };
    if (await this.isSlugExists(slug, id)) throw slugTaken();

    try {
      await this.prismaService.organization.update({
        where: { id },
        data: { slug },
      });
    } catch (e) {
      // Two owners claiming the same slug at once: the unique index decides
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        throw slugTaken();
      throw e;
    }
    // The slug feeds the cached tenant (/tenant/by-slug)
    this.tenants.invalidate(id);
    await this.revalidateService.addRevalidationJob({
      tenantId: id,
      route: 'organization',
      slug,
      oldSlug: existing.slug,
    });
    // The Mini App menu button of the venue's bot points at the slug address; best effort, never throws
    void this.botProfile.syncMenuButton(id);
    return { slug };
  }

  /**
   * Deletes the venue with everything it owns (every relation to organization cascades). Refused with
   * 409 has_active_orders while an order is not final: the row lock conflicts with the key-share lock an
   * order insert takes, so no order can slip in between the count and the delete. The iiko schedulers are
   * removed after the commit, so a refusal or a rollback keeps them; a job firing in between finds no row.
   * Staff accounts (the owner, operators) left without a venue are deleted in the same transaction, so the
   * phone can sign up again; their logins end after the commit (sid denylist, streams closed).
   */
  async delete(id: string, organizationId: string) {
    this.assertOwn(id, organizationId);
    const integration = await this.prismaService.pos_integration.findUnique({
      where: { organization_id: id },
      select: { id: true },
    });
    const deleted = await this.prismaService.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "organization" WHERE "id" = ${id} FOR UPDATE`;
      if (locked.length === 0)
        throw new AppException('not_found', {
          message: 'Organization not found',
        });
      const activeOrders = await tx.customer_order.count({
        where: { organization_id: id, status: { in: [...ACTIVE_STATUSES] } },
      });
      if (activeOrders > 0)
        throw new AppException('has_active_orders', {
          details: { activeOrders },
        });
      const members = await tx.organization_member.findMany({
        where: { organization_id: id, user_id: { not: null } },
        select: { user_id: true },
      });
      const userIds = members.flatMap((m) => (m.user_id ? [m.user_id] : []));
      const deleted = await tx.organization.delete({ where: { id } });
      // Users with no membership left (their sessions and push subscriptions cascade)
      const orphans = await tx.user.findMany({
        where: { id: { in: userIds }, membership: null },
        select: {
          id: true,
          sessions: {
            where: { revoked_at: null },
            select: { family_id: true },
          },
        },
      });
      if (orphans.length > 0)
        await tx.user.deleteMany({
          where: { id: { in: orphans.map((u) => u.id) } },
        });
      const sids = [
        ...new Set(orphans.flatMap((u) => u.sessions.map((s) => s.family_id))),
      ];
      return { deleted, sids };
    });
    this.tenants.invalidate(id);
    // Logins of the deleted staff accounts stop at once; open streams of the venue (staff on other devices,
    // guests, storefronts) end with `bye org_deleted`
    await this.staffSids.deny(deleted.sids);
    await this.live?.closeOrg(id);
    if (integration) await this.posSync.unschedule(integration.id);
    return deleted.deleted;
  }

  async updateImage(
    file: Express.Multer.File,
    id: string,
    type: 'logo' | 'banner',
  ) {
    const data = await this.findById(id);
    const avatar = await this.fileService.updateFile(
      data?.[type]?.id || '',
      file,
    );
    return avatar;
  }

  async deleteImage(id: string, type: 'logo' | 'banner') {
    const data = await this.findById(id);
    if (data?.[type]?.url) {
      await this.fileService.removeFile(data?.[type].id);
    }
  }

  async isSlugExists(
    slug: string,
    excludeId?: string, // update paytida o‘zini hisobga olmaslik uchun
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const existing = await (tx ?? this.prismaService).organization.findFirst({
      where: {
        slug,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    return !!existing;
  }

  async generateUniqueSlug(
    name: string,
    excludeId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    // Room for a "-N" suffix within SLUG_MAX
    const baseSlug = slugify(name, SLUG_MAX - 4);
    let slug = baseSlug;
    let counter = 1;

    while (await this.isSlugExists(slug, excludeId, tx)) {
      slug = counter < 999 ? `${baseSlug}-${++counter}` : randomSlug();
    }

    return slug;
  }
}
