import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { bullConnection } from 'src/infra/redis/bull-connection';

export const GUEST_MESSAGE_ERASURE_QUEUE = 'guest-message-erasure';
/** Telegram flood limits (20 messages a minute in a group) are waited out by retries: 30 s, 1, 2, 4 ... minutes */
export const GUEST_MESSAGE_ERASURE_ATTEMPTS = 8;
export const GUEST_MESSAGE_ERASURE_BACKOFF_MS = 30_000;

export interface GuestMessageErasureJob {
  orderId: string;
}

/**
 * Puts one job per anonymized order: its bot messages with the guest's data (branch chat card, courier cards) are
 * edited to "guest data deleted" by GuestMessageErasureProcessor. Only the queue name connects the two, so account
 * deletion (CustomerModule), the retention job and the manual script enqueue without importing PrivacyModule.
 * With ORDER_QUEUES=off (local run without Redis) nothing is queued and the messages stay as they are.
 */
@Injectable()
export class GuestMessageErasureQueue implements OnModuleDestroy {
  private readonly logger = new Logger('GuestMessageErasure');
  readonly enabled = process.env.ORDER_QUEUES !== 'off';
  private queue?: Queue<GuestMessageErasureJob>;

  private get q(): Queue<GuestMessageErasureJob> {
    return (this.queue ??= new Queue<GuestMessageErasureJob>(
      GUEST_MESSAGE_ERASURE_QUEUE,
      {
        connection: bullConnection(),
        defaultJobOptions: {
          attempts: GUEST_MESSAGE_ERASURE_ATTEMPTS,
          backoff: {
            type: 'exponential',
            delay: GUEST_MESSAGE_ERASURE_BACKOFF_MS,
          },
          removeOnComplete: true,
          removeOnFail: 100,
        },
      },
    ));
  }

  /** Returns how many jobs were queued; one order is queued once at a time (job id by order). */
  async enqueue(orderIds: string[]): Promise<number> {
    if (orderIds.length === 0) return 0;
    if (!this.enabled) {
      this.logger.warn(
        `ORDER_QUEUES=off: bot messages of ${orderIds.length} anonymized orders are not edited`,
      );
      return 0;
    }
    await this.q.addBulk(
      orderIds.map((orderId) => ({
        name: 'erase',
        data: { orderId },
        opts: { jobId: `erase-${orderId}` },
      })),
    );
    return orderIds.length;
  }

  async onModuleDestroy() {
    await this.queue?.close();
  }
}
