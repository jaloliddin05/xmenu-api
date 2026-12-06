import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import {
  PRIMARY_DOMAIN_SELECT,
  primaryDomainOf,
} from 'src/modules/tenant/primary-domain';
import {
  buildClickUrl,
  buildPaymeUrl,
  resolveReturnUrl,
  siteReturnUrl,
} from '../domain/payment-url';
import { PaymentConfigService } from './payment-config.service';

@Injectable()
export class PaymentLinkService {
  constructor(
    private readonly configs: PaymentConfigService,
    private readonly prisma: PrismaService,
  ) {}

  /** Naqd yoki provayder o'chirilgan bo'lsa null. */
  async buildUrl(
    order: {
      id: string;
      total: number;
      payment_method: string;
      organization_id: string;
      channel: string;
    },
    lang: 'ru' | 'uz' | 'en' = 'ru',
  ): Promise<string | null> {
    if (order.payment_method !== 'click' && order.payment_method !== 'payme')
      return null;
    const returnUrl = await this.returnUrl(order);
    if (order.payment_method === 'click') {
      const cfg = await this.configs.getClick(order.organization_id);
      return cfg ? buildClickUrl(cfg, order, returnUrl) : null;
    }
    const cfg = await this.configs.getPayme(order.organization_id);
    return cfg ? buildPaymeUrl(cfg, order, returnUrl, lang) : null;
  }

  /**
   * By the channel of the order (docs/PAYMENTS.md, F5): a site guest returns to the venue's site, a Mini App
   * guest to MINIAPP_RETURN_URL. Without a known site address, the Mini App one as before.
   */
  private async returnUrl(order: {
    id: string;
    organization_id: string;
    channel: string;
  }): Promise<string | undefined> {
    if (order.channel === 'site') {
      const venue = await this.prisma.organization.findUnique({
        where: { id: order.organization_id },
        select: { slug: true, domains: PRIMARY_DOMAIN_SELECT },
      });
      const url = venue?.slug
        ? siteReturnUrl(order.id, {
            slug: venue.slug,
            primaryDomain: primaryDomainOf(venue.domains),
          })
        : undefined;
      if (url) return url;
    }
    return resolveReturnUrl(order.id);
  }
}
