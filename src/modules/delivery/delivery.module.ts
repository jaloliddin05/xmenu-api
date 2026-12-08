import { Module } from '@nestjs/common';
import { PrismaModule } from '../_prisma/prisma.module';
import { BranchModule } from '../branch/branch.module';
import { OrderCoreModule } from '../order/order-core.module';
import { RevalidateModule } from '../revalidate-queue/revalidate.module';
import { TenantModule } from '../tenant/tenant.module';
import { BranchDeliveryPricingController } from './controllers/branch-delivery-pricing.controller';
import { DeliveryAreaPublicController } from './controllers/delivery-area-public.controller';
import { DeliveryAreaController } from './controllers/delivery-area.controller';
import { DeliveryQuoteController } from './controllers/delivery-quote.controller';
import { DeliveryRegionsController } from './controllers/delivery-regions.controller';
import { DeliverySettingsController } from './controllers/delivery-settings.controller';
import { DeliveryZoneController } from './controllers/delivery-zone.controller';
import { RegionCatalog } from './regions/region-catalog';
import { DeliveryAreaService } from './services/delivery-area.service';
import { DeliveryChangeNotifier } from './services/delivery-change.notifier';
import { DeliveryPricingService } from './services/delivery-pricing.service';
import { DeliveryQuoteService } from './services/delivery-quote.service';
import { DeliverySettingsService } from './services/delivery-settings.service';
import { DeliveryZoneService } from './services/delivery-zone.service';

/**
 * Delivery pricing (docs/DELIVERY.md): the venue pricing settings and branch zones for the owner, the venue
 * delivery area and the region catalog, the delivery branch, zone and price for an address (cart quote and
 * POST /orders), the area for the guest map. Pure rules: delivery/domain. The wave 19 branch rules
 * (/branch/:id/delivery-pricing, branch/domain/delivery-pricing.ts) are deprecated and go in 23E.
 */
@Module({
  imports: [
    PrismaModule,
    TenantModule,
    BranchModule,
    OrderCoreModule,
    RevalidateModule,
  ],
  controllers: [
    BranchDeliveryPricingController,
    DeliveryQuoteController,
    DeliveryAreaPublicController,
    DeliveryAreaController,
    DeliveryRegionsController,
    DeliverySettingsController,
    DeliveryZoneController,
  ],
  providers: [
    DeliveryPricingService,
    DeliveryQuoteService,
    DeliveryAreaService,
    DeliverySettingsService,
    DeliveryZoneService,
    DeliveryChangeNotifier,
    RegionCatalog,
  ],
  exports: [DeliveryPricingService, DeliveryQuoteService, DeliveryAreaService],
})
export class DeliveryModule {}
