import { HEADERS_METADATA } from '@nestjs/common/constants';
import { BranchController } from 'src/modules/branch/branch.controller';
import { DeliveryAreaPublicController } from 'src/modules/delivery/controllers/delivery-area-public.controller';
import { MenuController } from 'src/modules/menu/menu.controller';
import { CheckoutConfigController } from 'src/modules/order/controllers/checkout-config.controller';
import { TenantConfigController } from 'src/modules/tenant/tenant-config.controller';
import { LIVE_PUBLIC_CACHE_CONTROL } from './cache-control';

describe('public reads refreshed by live events', () => {
  // A browser that holds one of these as fresh would show the old menu after content.changed (WAVE20-CHECK W20C-08)
  it.each<[string, object]>([
    ['GET /menu', MenuController.prototype.get],
    ['GET /branches', BranchController.prototype.list],
    ['GET /checkout-config', CheckoutConfigController.prototype.get],
    ['GET /tenant/config', TenantConfigController.prototype.get],
    ['GET /delivery/area', DeliveryAreaPublicController.prototype.get],
  ])('%s is revalidated by the browser on every read', (_route, handler) => {
    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as {
      name: string;
      value: string;
    }[];
    expect(headers).toContainEqual({
      name: 'Cache-Control',
      value: LIVE_PUBLIC_CACHE_CONTROL,
    });
    expect(LIVE_PUBLIC_CACHE_CONTROL).toBe('public, no-cache');
  });
});
