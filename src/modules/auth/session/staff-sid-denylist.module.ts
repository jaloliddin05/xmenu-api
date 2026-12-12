import { Module } from '@nestjs/common';
import { StaffSidDenylist } from './staff-sid-denylist';

/** The staff login denylist alone (Redis and live events are global), for modules AuthModule depends on. */
@Module({
  providers: [StaffSidDenylist],
  exports: [StaffSidDenylist],
})
export class StaffSidDenylistModule {}
