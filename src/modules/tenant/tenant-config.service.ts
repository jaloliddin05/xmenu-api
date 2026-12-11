import { Injectable, Logger } from '@nestjs/common';
import type { Lang } from 'src/infra/http/request-helpers';
import { publicFileUrl } from 'src/modules/menu/menu.mapper';
import { OrderSettingsService } from 'src/modules/order/services/order-settings.service';
import {
  deliveryPaymentKinds,
  deliveryPaymentMethods,
} from 'src/modules/order/domain/delivery-payment';
import { PaymentConfigService } from 'src/modules/payment/services/payment-config.service';
import { DeliveryAreaService } from 'src/modules/delivery/services/delivery-area.service';
import { parseRing } from 'src/modules/delivery/domain/delivery-zone-rules';
import type { Ring } from 'src/modules/delivery/domain/geometry';
import {
  resolveTheme,
  toSettingsView,
} from 'src/modules/organization/domain/organization-settings';
import {
  modeNeedsBot,
  orderingProblem,
} from 'src/modules/organization/domain/publication';
import type { OrderingProblem } from 'src/modules/organization/domain/publication';
import { GuestLoginService } from 'src/modules/guest-login/guest-login.service';
import { PrismaService } from '../_prisma/prisma.service';
import {
  DeliveryUnavailableReason,
  FulfillmentMode,
  TenantConfigDto,
  TenantFulfillmentDto,
} from './dto/tenant-config.dto';
import { resolveMapView } from './map-view';
import { PRIMARY_DOMAIN_SELECT, primaryDomainOf } from './primary-domain';
import type { LatLng } from 'src/modules/organization/domain/organization-settings';
import type { Tenant } from './tenant.service';
import { AppException } from 'src/infra/errors/app-exception';

/** Description in the response language, else in the venue's default language; blank counts as missing. */
export function pickDescription(
  translations: { lang: string; description: string }[],
  lang: Lang,
  fallback: Lang,
): string | null {
  for (const l of [lang, fallback]) {
    const text = translations.find((t) => t.lang === l)?.description.trim();
    if (text) return text;
  }
  return null;
}

/**
 * Modes a customer can actually order with (order.service.ts): none while ordering is off or not
 * published (domain/publication.ts), delivery also needs what the delivery choice needs
 * (delivery/domain/delivery-choice.ts): the venue delivery area and a branch with delivery on and an active zone.
 */
export function fulfillmentModes(
  branches: { delivery_enabled: boolean; accepts_pickup: boolean }[],
  deliveryPriced: boolean,
  ordering = true,
): FulfillmentMode[] {
  const modes: FulfillmentMode[] = [];
  if (!ordering) return modes;
  if (deliveryPriced && branches.some((b) => b.delivery_enabled))
    modes.push('delivery');
  if (branches.some((b) => b.accepts_pickup)) modes.push('pickup');
  return modes;
}

/**
 * Whether delivery can be ordered and, when not, the first reason in this order: no branch has delivery on,
 * ordering is off, not published, no venue delivery area or no active zone. Mirrors fulfillmentModes.
 */
export function deliveryStatus(
  branches: { delivery_enabled: boolean }[],
  deliveryPriced: boolean,
  problem: OrderingProblem | null,
): Pick<
  TenantFulfillmentDto,
  'deliveryOffered' | 'deliveryAvailable' | 'deliveryUnavailableReason'
> {
  const deliveryOffered = branches.some((b) => b.delivery_enabled);
  let reason: DeliveryUnavailableReason | null = null;
  if (!deliveryOffered) reason = 'not_offered';
  else if (problem === 'ordering_channel_disabled') reason = 'channel_disabled';
  else if (problem === 'ordering_not_published') reason = 'not_published';
  else if (!deliveryPriced) reason = 'not_configured';
  return {
    deliveryOffered,
    deliveryAvailable: reason === null,
    deliveryUnavailableReason: reason,
  };
}

/** Branch coordinates for the map; (0, 0) is what an empty map pin gives, not a real place. */
export function branchPoints(
  branches: { latitude?: number | null; longitude?: number | null }[],
): LatLng[] {
  const points: LatLng[] = [];
  for (const { latitude, longitude } of branches) {
    if (typeof latitude !== 'number' || typeof longitude !== 'number') continue;
    if (latitude === 0 && longitude === 0) continue;
    points.push([latitude, longitude]);
  }
  return points;
}

/**
 * Delivery zones for the map and its center (docs/DELIVERY.md, section 2): the drawn zones of the branches that
 * deliver, and the points the map fits. A "whole delivery area" zone (no polygon) is the venue area itself, so
 * its outer rings take part in the center.
 */
export function deliveryMapZones(
  branches: {
    delivery_enabled: boolean;
    zones: { polygon: unknown }[];
  }[],
  area: Ring[][] | null,
): { zones: Ring[]; points: [number, number][] } {
  const active = branches
    .filter((b) => b.delivery_enabled)
    .flatMap((b) => b.zones);
  const zones = active.flatMap((z) => {
    const ring = z.polygon === null ? null : parseRing(z.polygon);
    return ring ? [ring] : [];
  });
  const wholeArea = active.some((z) => z.polygon === null);
  const areaPoints =
    wholeArea && area ? area.flatMap((rings) => rings[0] ?? []) : [];
  return { zones, points: [...zones.flat(), ...areaPoints] };
}

/** Payment at delivery for the guest: kinds without provider names; cashOnDelivery is the cash one of them */
const deliveryPayment = (
  methods: ReturnType<typeof deliveryPaymentMethods>,
) => {
  const kinds = deliveryPaymentKinds(methods);
  return {
    deliveryPaymentMethods: kinds,
    cashOnDelivery: kinds.includes('cash'),
  };
};

@Injectable()
export class TenantConfigService {
  private readonly logger = new Logger(TenantConfigService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderSettings: OrderSettingsService,
    private readonly guestLogin: GuestLoginService,
    private readonly deliveryArea: DeliveryAreaService,
    private readonly payments: PaymentConfigService,
  ) {}

  async get(tenant: Tenant, lang: Lang): Promise<TenantConfigDto> {
    const [org, ordering, branches, area, providers] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: tenant.id },
        select: {
          id: true,
          slug: true,
          name: true,
          type: true,
          logo: { select: { url: true } },
          banner: { select: { url: true } },
          translations: { select: { lang: true, description: true } },
          settings: true,
          qr_enabled: true,
          delivery_enabled: true,
          delivery_mode: true,
          published_at: true,
          domains: PRIMARY_DOMAIN_SELECT,
          telegram_bot: { select: { username: true } },
        },
      }),
      this.orderSettings.get(tenant.id),
      this.prisma.branch.findMany({
        where: { organization_id: tenant.id, is_active: true },
        select: {
          delivery_enabled: true,
          accepts_pickup: true,
          latitude: true,
          longitude: true,
          zones: {
            where: { is_active: true },
            select: { polygon: true },
            orderBy: [{ position: 'asc' }, { id: 'asc' }],
          },
        },
      }),
      this.deliveryArea.parts(tenant.id),
      this.payments.enabledProviders(tenant.id),
    ]);
    if (!org) throw new AppException('tenant_not_found');
    if (!org.settings) {
      this.logger.error(
        `organization_settings row missing for organization ${tenant.id}`,
      );
      throw new AppException('settings_missing', {
        message: 'Venue settings are missing',
      });
    }

    const s = toSettingsView(org.settings);
    const problem = orderingProblem({
      deliveryEnabled: org.delivery_enabled,
      publishedAt: org.published_at,
    });
    const published = problem === null;
    // Same answer as GET /auth/customer/methods: a bot whose token cannot be decrypted is not offered
    const auth = await this.guestLogin.methods(tenant.id, published);
    // Same bot check as channels.auth: a bot that cannot serve guests offers no Mini App
    const miniApp = auth.telegram && modeNeedsBot(org.delivery_mode);
    // A branch delivers with delivery on and an active zone; nothing is served outside the venue area
    const delivering = branches.map((b) => ({
      ...b,
      delivery_enabled: b.delivery_enabled && b.zones.length > 0,
    }));
    const deliveryPriced = area !== null;
    const { zones: deliveryZones, points: zonePoints } = deliveryMapZones(
      delivering,
      area,
    );
    const modes = fulfillmentModes(delivering, deliveryPriced, published);
    const view = resolveMapView(
      { center: s.mapCenter, zoom: s.mapZoom },
      zonePoints.length ? zonePoints : null,
      branchPoints(branches),
    );
    return {
      id: org.id,
      slug: org.slug ?? '',
      name: org.name,
      primaryDomain: primaryDomainOf(org.domains),
      type: org.type,
      logoUrl: publicFileUrl(org.logo?.url),
      bannerUrl: publicFileUrl(org.banner?.url),
      description: pickDescription(org.translations, lang, s.defaultLanguage),
      foundedYear: s.foundedYear,
      theme: resolveTheme(s.theme),
      locale: {
        defaultLanguage: s.defaultLanguage,
        languages: s.languages,
        currency: s.currency,
      },
      contacts: {
        phone: s.supportPhone,
        telegramUsername: s.supportTelegram,
        workingHours: s.supportHours,
        address: s.address,
      },
      channels: {
        qr: org.qr_enabled,
        auth,
        delivery: {
          enabled: org.delivery_enabled,
          mode: org.delivery_mode,
          published,
          miniApp,
          botUsername: miniApp ? (org.telegram_bot?.username ?? null) : null,
        },
      },
      fulfillment: {
        modes,
        defaultMode: modes[0] ?? null,
        ...deliveryStatus(delivering, deliveryPriced, problem),
        courierMode: ordering.courierMode,
        ...deliveryPayment(deliveryPaymentMethods(ordering, providers)),
      },
      map: {
        center: view.center,
        centerSource: view.centerSource,
        zoom: view.zoom,
        city: s.city,
        bounds: s.mapBounds,
        deliveryZones,
      },
    };
  }
}
