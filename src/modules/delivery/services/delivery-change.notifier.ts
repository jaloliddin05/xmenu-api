import { Injectable } from '@nestjs/common';
import { RevalidateService } from 'src/modules/revalidate-queue/revalidate.service';
import { TenantService } from 'src/modules/tenant/tenant.service';

/**
 * After a delivery write (settings, zones, the venue area): the tenant cache of every API process is dropped
 * and the guest pages are rebuilt, the QR menu and the delivery site (route organization) and the site's
 * branch data (route branches). The staff event itself comes from LiveMutationInterceptor.
 */
@Injectable()
export class DeliveryChangeNotifier {
  constructor(
    private readonly tenants: TenantService,
    private readonly revalidate: RevalidateService,
  ) {}

  async changed(organizationId: string): Promise<void> {
    this.tenants.invalidate(organizationId);
    await this.revalidate.addRevalidationJob({
      tenantId: organizationId,
      route: 'organization',
    });
    await this.revalidate.addRevalidationJob({
      tenantId: organizationId,
      route: 'branches',
    });
  }
}
