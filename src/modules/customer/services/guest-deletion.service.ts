import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/redis/redis.module';
import { errorMessage } from 'src/infra/helper/error-text';
import { customerAccessTtlSeconds } from 'src/modules/auth/customer-auth.config';
import { LiveEventBus } from 'src/modules/live/live-event-bus';
import { GuestMessageErasureQueue } from 'src/modules/privacy/guest-message-erasure.queue';
import {
  AnonymizeGuestResult,
  CustomerAnonymizerService,
} from './customer-anonymizer.service';
import { denyCustomerSid } from './customer-sid-denylist';

/**
 * DELETE /customers/me: anonymization in one transaction, then, after the commit, every login of the guest goes on the
 * denylist (the access token stops working at once, its event streams are closed) and the bot messages of the
 * anonymized orders are queued for editing. A failure after the commit is logged: the data is gone already.
 */
@Injectable()
export class GuestDeletionService {
  private readonly logger = new Logger('GuestDeletion');

  constructor(
    private readonly anonymizer: CustomerAnonymizerService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly erasure: GuestMessageErasureQueue,
    @Optional() private readonly live?: LiveEventBus,
  ) {}

  async deleteGuest(
    tenantId: string,
    customerId: string,
  ): Promise<AnonymizeGuestResult> {
    const r = await this.anonymizer.deleteGuest(tenantId, customerId);
    const ttl = customerAccessTtlSeconds();
    for (const sid of r.sids) {
      await denyCustomerSid(this.redis, sid, ttl);
      await this.live?.revoke('guest', sid);
    }
    await this.erasure
      .enqueue(r.orderIds)
      .catch((e: unknown) =>
        this.logger.warn(
          `guest ${customerId}: bot messages of ${r.orderIds.length} orders not queued for editing: ${errorMessage(e)}`,
        ),
      );
    return r;
  }
}
