import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from 'src/infra/redis/bull-connection';
import { errorMessage } from 'src/infra/helper/error-text';
import { resolveSmsProviderName } from './sms-config';
import { SmsDailyService } from './sms-daily.service';

export const SMS_DAILY_QUEUE = 'sms-daily';
export const SMS_DAILY_SCHEDULER_ID = 'sms-daily';
/** Every day at 09:00 Tashkent time: a low balance is seen at the start of the working day */
export const SMS_DAILY_PATTERN = '0 9 * * *';
export const SMS_DAILY_TZ = 'Asia/Tashkent';

/**
 * Like privacy-retention.queue.ts: the scheduler is upserted on every start, so several processes never double it.
 * With ORDER_QUEUES=off (local run without Redis) nothing is scheduled.
 */
@Injectable()
export class SmsDailyQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SmsDaily');
  readonly enabled = process.env.ORDER_QUEUES !== 'off';
  private queue?: Queue;
  private worker?: Worker;

  constructor(private readonly daily: SmsDailyService) {}

  private get q(): Queue {
    return (this.queue ??= new Queue(SMS_DAILY_QUEUE, {
      connection: bullConnection(),
      defaultJobOptions: { removeOnComplete: true, removeOnFail: 30 },
    }));
  }

  onModuleInit() {
    if (!this.enabled) return;
    this.worker = new Worker(
      SMS_DAILY_QUEUE,
      async () => {
        await this.daily.run(new Date(), resolveSmsProviderName());
      },
      { connection: bullConnection(), concurrency: 1 },
    );
    this.worker.on('failed', (_job, e) =>
      this.logger.warn(`sms daily failed: ${errorMessage(e)}`),
    );
    void this.schedule().catch((e: unknown) =>
      this.logger.warn(`sms daily not scheduled: ${errorMessage(e)}`),
    );
  }

  async schedule(): Promise<void> {
    await this.q.upsertJobScheduler(
      SMS_DAILY_SCHEDULER_ID,
      { pattern: SMS_DAILY_PATTERN, tz: SMS_DAILY_TZ },
      { name: 'run', data: {} },
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
