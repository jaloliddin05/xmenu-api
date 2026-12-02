import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { bullConnection } from 'src/infra/redis/bull-connection';
import { errorMessage } from 'src/infra/helper/error-text';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { PosMenuImportService } from './pos-menu-import.service';
import { POS_SILENCE_MS, PosOrderQueue } from './pos-order.queue';
import { LIVE_STATUSES } from 'src/modules/order/domain/order-state-machine';
import { PosStopListService } from './pos-stop-list.service';
import { isPosLive } from '../domain/pos-steps';
import { LiveEventBus } from 'src/modules/live/live-event-bus';

export const POS_SYNC_QUEUE = 'pos-sync';
/**
 * The safety import of the menu: once a night, after the retention job (03:00) and the backup (03:30).
 * iiko announces no menu change (docs/IIKO.md), the import also runs on the owner's button and at once
 * when iiko refuses a price of an order (pos_rejected_price); an unchanged menu writes nothing.
 */
export const MENU_IMPORT_PATTERN = '0 4 * * *';
export const MENU_IMPORT_TZ = 'Asia/Tashkent';

export type PosSyncJobName = 'menu' | 'stop-list';
export interface PosSyncJob {
  integrationId: string;
  /** The nightly import: an external menu equal to the last imported one is not written again */
  nightly?: boolean;
}

const schedulerId = (integrationId: string) => `pos-menu-${integrationId}`;

/**
 * Menu imports and stop list refreshes run here (one pending menu import per integration). Every
 * working integration has a scheduler that imports its menu once a night (MENU_IMPORT_PATTERN). With
 * ORDER_QUEUES=off (local run without Redis) the work runs in the calling request.
 */
@Injectable()
export class PosSyncQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('PosSync');
  readonly enabled = process.env.ORDER_QUEUES !== 'off';
  private queue?: Queue<PosSyncJob>;
  private worker?: Worker<PosSyncJob>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly menu: PosMenuImportService,
    private readonly stopList: PosStopListService,
    private readonly orders: PosOrderQueue,
    @Optional() private readonly live?: LiveEventBus,
  ) {}

  private get q(): Queue<PosSyncJob> {
    return (this.queue ??= new Queue<PosSyncJob>(POS_SYNC_QUEUE, {
      connection: bullConnection(),
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: 100,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
      },
    }));
  }

  onModuleInit() {
    if (!this.enabled) return;
    this.worker = new Worker<PosSyncJob>(
      POS_SYNC_QUEUE,
      (job) =>
        this.run(job.name as PosSyncJobName, job.data.integrationId, {
          nightly: job.data.nightly === true,
        }),
      // One job at a time: a scheduled and a requested import of the same venue must not interleave
      { connection: bullConnection(), concurrency: 1 },
    );
    this.worker.on('failed', (job, e) =>
      this.logger.warn(
        `${job?.name} of integration ${job?.data.integrationId} failed: ${errorMessage(e)}`,
      ),
    );
    void this.rescheduleAll().catch((e: unknown) =>
      this.logger.warn(`pos schedules not updated: ${errorMessage(e)}`),
    );
  }

  /**
   * At start: the nightly import of every working integration (it replaces the 30-minute scheduler of
   * an older version under the same id), the 5-minute status poll schedulers of an older version are
   * removed, and each sent unfinished order gets its silence check again (jobs lost with Redis data;
   * a job still waiting has the same id and stays one).
   */
  async rescheduleAll(): Promise<void> {
    const live = await this.prisma.pos_integration.findMany({
      where: { status: { in: ['active', 'needs_reconnect'] } },
      select: { id: true },
    });
    for (const { id } of live) await this.scheduleNightly(id);
    const removed = await this.orders.removeLegacyPollSchedulers();
    if (removed) this.logger.log(`status poll schedulers removed: ${removed}`);
    const sent = await this.prisma.pos_order.findMany({
      where: {
        state: 'sent',
        integration_id: { in: live.map((i) => i.id) },
        order: { status: { in: [...LIVE_STATUSES] } },
      },
      select: { order_id: true, pos_event_at: true, sent_at: true },
    });
    const now = Date.now();
    for (const o of sent) {
      const base = (o.pos_event_at ?? o.sent_at)?.getTime() ?? now;
      await this.orders.silence(
        o.order_id,
        1,
        base + POS_SILENCE_MS - now,
        base,
      );
    }
  }

  private scheduleNightly(integrationId: string) {
    return this.q.upsertJobScheduler(
      schedulerId(integrationId),
      { pattern: MENU_IMPORT_PATTERN, tz: MENU_IMPORT_TZ },
      { name: 'menu', data: { integrationId, nightly: true } },
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }

  /** Runs one job now (the worker, and the request itself when queues are off). */
  async run(
    name: PosSyncJobName,
    integrationId: string,
    { nightly = false }: { nightly?: boolean } = {},
  ): Promise<void> {
    if (name === 'stop-list') {
      try {
        return await this.stopList.refresh(integrationId);
      } finally {
        // The iiko screen shows the time of the stop list; the guests get content.changed from the menu revalidation
        const row = await this.prisma.pos_integration.findUnique({
          where: { id: integrationId },
          select: { organization_id: true },
        });
        if (row) await this.live?.orgChanged(row.organization_id, ['pos']);
      }
    }
    const row = await this.prisma.pos_integration.findUnique({
      where: { id: integrationId },
    });
    // Removed or not enabled yet: a leftover scheduled job does nothing
    if (!row || !isPosLive(row.status)) return;
    try {
      await this.menu.import(row, { skipUnchanged: nightly });
      await this.stopList.refresh(integrationId);
    } finally {
      // The iiko screen and the menu show the result (or the import error) when it is there, without a timer
      await this.live?.orgChanged(row.organization_id, ['pos', 'menu']);
    }
  }

  async enqueue(name: PosSyncJobName, integrationId: string): Promise<void> {
    if (!this.enabled) return this.run(name, integrationId);
    // A pending menu import absorbs repeated requests. A stop list job is never collapsed: a signal
    // arriving while a refresh runs must refresh again
    await this.q.add(
      name,
      { integrationId },
      // Fixed id so that requests collapse; a job that used up its attempts is dropped, or it would keep the id
      // taken and every later request of the owner would be ignored
      name === 'menu'
        ? { jobId: `pos-menu-now-${integrationId}`, removeOnFail: true }
        : {},
    );
  }

  /** The nightly menu import of an integration that starts working. */
  async schedule(integrationId: string): Promise<void> {
    if (!this.enabled) return;
    await this.scheduleNightly(integrationId);
  }

  async unschedule(integrationId: string): Promise<void> {
    if (!this.enabled) return;
    await this.q.removeJobScheduler(schedulerId(integrationId));
  }
}
