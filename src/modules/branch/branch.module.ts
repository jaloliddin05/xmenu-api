import { Module } from '@nestjs/common';
import { PrismaModule } from '../_prisma/prisma.module';
import { TenantModule } from '../tenant/tenant.module';
import { RevalidateModule } from '../revalidate-queue/revalidate.module';
import { BranchAdminController } from './branch-admin.controller';
import { BranchController } from './branch.controller';
import { DeliveryChangeNotifier } from '../delivery/services/delivery-change.notifier';
import { BranchService } from './services/branch.service';

@Module({
  imports: [PrismaModule, TenantModule, RevalidateModule],
  controllers: [BranchController, BranchAdminController],
  // DeliveryChangeNotifier lives here: DeliveryModule imports this module, so the branch cannot import it back
  providers: [BranchService, DeliveryChangeNotifier],
  exports: [BranchService, DeliveryChangeNotifier],
})
export class BranchModule {}
