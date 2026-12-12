import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { bullConnection } from 'src/infra/redis/bull-connection';
import { errorMessage } from 'src/infra/helper/error-text';
import {
  GUEST_MESSAGE_ERASURE_QUEUE,
  GuestMessageErasureJob,
} from './guest-message-erasure.queue';
import {
  GuestMessageErasureRetry,
  GuestMessageErasureService,
} from './guest-message-erasure.service';

/**
 * One job at a time per process: the branch chat allows about 20 messages a minute, a burst after the retention run
 * would only collect flood errors. A failed attempt is retried by BullMQ (GUEST_MESSAGE_ERASURE_ATTEMPTS).
 */
@Injectable()
export class GuestMessageErasureProcessor
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger('GuestMessageErasure');
  private worker?: Worker<GuestMessageErasureJob>;

  constructor(private readonly erasure: GuestMessageErasureService) {}

  onModuleInit() {
    if (process.env.ORDER_QUEUES === 'off') return;
    this.worker = new Worker<GuestMessageErasureJob>(
      GUEST_MESSAGE_ERASURE_QUEUE,
      (job) => this.erasure.erase(job.data.orderId),
      { connection: bullConnection(), concurrency: 1 },
    );
    this.worker.on(
      'failed',
      (job: Job<GuestMessageErasureJob> | undefined, err: Error) => {
        const what = `Order ${job?.data?.orderId}: message erasure attempt ${job?.attemptsMade}`;
        if (err instanceof GuestMessageErasureRetry)
          this.logger.warn(`${what} will be retried: ${errorMessage(err)}`);
        else this.logger.error(`${what} failed: ${errorMessage(err)}`);
      },
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }
}
