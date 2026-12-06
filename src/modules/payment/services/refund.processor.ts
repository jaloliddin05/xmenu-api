import { errorMessage } from 'src/infra/helper/error-text';
import { CustomerNotifierService } from 'src/modules/order/notifications/customer-notifier.service';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
  OnModuleInit,
} from '@nestjs/common';
import { order_payment } from '@prisma/client';
import { Job, Worker } from 'bullmq';
import { bullConnection } from 'src/infra/redis/bull-connection';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import {
  OrderQueueService,
  REFUND_QUEUE,
  REFUND_STALE_MS,
  RefundJob,
  refundBackoff,
} from 'src/modules/order/queue/order-queue.service';
import { RefundAlertService } from 'src/modules/order/notifications/refund-alert.service';
import { LiveOrderNotifier } from 'src/modules/live/live-order-notifier';
import { clickPaymentStatus, clickReversePayment } from './click-api';
import {
  ClickAnswer,
  ClickHttpResult,
  classifyClickAnswer,
  clickReversalTooLate,
  isReversed,
} from '../domain/click-refund';
import {
  RefundManualReason,
  refundedData,
  refundManualData,
} from '../domain/refund-state';
import { PaymentConfigService } from './payment-config.service';

/** How one refund attempt ended */
type Outcome =
  | { kind: 'refunded' }
  | { kind: 'manual'; reason: RefundManualReason }
  | { kind: 'transient'; reason: string };

/**
 * Refunds of paid orders that were cancelled (payment_status = refund_pending; docs/PAYMENTS.md, 4.2). Only
 * Click gets here: a Payme refund goes to a person at once (refund_manual, payme_cabinet), see
 * OrderTransitionService.
 *
 *  1. Last month's payment (by its time): Click will refuse it → refund_manual / provider_rejected, no call.
 *  2. GET status: already reversed (a repeat after a refund that went through) → refunded.
 *  3. DELETE reversal: done → refunded; refused on Click's terms → refund_manual / provider_rejected at once.
 *  4. Network errors, 5xx, unknown codes: retried 4 times over ~30 minutes (REFUND_RETRY_DELAYS_MS), then
 *     refund_manual / retries_exhausted.
 *  5. Any exception on the last attempt (keys that do not decrypt, the database) and a job that failed outside the
 *     handler (stalled) → refund_manual / retries_exhausted, never a job left in `failed` (4.2 p. 6).
 * The queue also carries the daily reminders of refunds that wait for a person (job name `reminder`) and the
 * sweeper (job name `sweep`, every REFUND_SWEEP_MS; 4.2 p. 8). Without queues (ORDER_QUEUES=off) a refund goes
 * to a person at once (OrderTransitionService), and the start of the process hands over what was left pending.
 */
@Injectable()
export class RefundProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Refund');
  private worker?: Worker;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configs: PaymentConfigService,
    private readonly alerts: RefundAlertService,
    private readonly guest: CustomerNotifierService,
    private readonly queues: OrderQueueService,
    @Optional() private readonly live?: LiveOrderNotifier,
  ) {}

  /** The current moment (a spec replaces it) */
  protected now(): Date {
    return new Date();
  }

  async onModuleInit() {
    if (process.env.ORDER_QUEUES === 'off') {
      // No queue will ever run them: every refund still pending goes to a person
      await this.sweep(this.now(), true).catch((e) =>
        this.logger.error(`Refund sweep on start failed: ${errorMessage(e)}`),
      );
      return;
    }
    this.worker = new Worker<RefundJob>(
      REFUND_QUEUE,
      (job) => this.process(job),
      {
        connection: bullConnection(),
        concurrency: 2,
        settings: {
          backoffStrategy: (attemptsMade: number) =>
            refundBackoff(attemptsMade),
        },
      },
    );
    this.worker.on(
      'failed',
      (job: Job<RefundJob> | undefined, err: Error) =>
        void this.onFailed(job, err),
    );
    await this.queues.scheduleRefundSweep();
  }

  /**
   * A failed attempt. The last one (the handler gave up, or BullMQ failed a stalled job without calling it) leaves
   * the refund to a person; the handler's own last attempt has done that already, the conditional write makes the
   * second call a no-op.
   */
  private async onFailed(job: Job<RefundJob> | undefined, err: Error) {
    this.logger.warn(
      `Refund job ${job?.name} ${job?.data?.orderId} failed (${job?.attemptsMade}): ${errorMessage(err)}`,
    );
    if (job?.name !== 'refund' || !job.data?.orderId) return;
    if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
    try {
      await this.leaveToPerson(job.data.orderId, 'retries_exhausted');
    } catch (e) {
      this.logger.error(
        `Order ${job.data.orderId}: refund left pending after the last attempt (${errorMessage(e)}); the sweeper takes it`,
      );
    }
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }

  async process(job: Job<RefundJob>): Promise<void> {
    if (job.name === 'reminder')
      return this.alerts.refundManual(job.data.orderId, job.data.reminder ?? 1);
    if (job.name === 'sweep') return void (await this.sweep(this.now()));

    try {
      await this.refundOrder(job);
    } catch (e) {
      const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (!last) throw e;
      this.logger.error(
        `Order ${job.data.orderId}: refund failed on the last attempt (${errorMessage(e)}), left to a person`,
      );
      // May throw too (the database is down): the job fails, onFailed and then the sweeper try again
      await this.leaveToPerson(job.data.orderId, 'retries_exhausted');
    }
  }

  /**
   * refund_pending orders older than REFUND_STALE_MS whose job is gone (lost with Redis, failed): queued again once
   * (refund_requeued_at), the second time left to a person. `all` (no queues): every pending refund to a person.
   */
  async sweep(now: Date, all = false): Promise<number> {
    const noQueues = process.env.ORDER_QUEUES === 'off';
    const stale = await this.prisma.customer_order.findMany({
      where: {
        payment_status: 'refund_pending',
        ...(all
          ? {}
          : {
              OR: [
                { refund_requested_at: null },
                {
                  refund_requested_at: {
                    lt: new Date(now.getTime() - REFUND_STALE_MS),
                  },
                },
              ],
            }),
      },
      select: { id: true, refund_requeued_at: true },
      take: 200,
    });
    let handed = 0;
    for (const order of stale) {
      try {
        if (!noQueues && (await this.queues.refundJobLive(order.id))) continue;
        if (!noQueues && !order.refund_requeued_at) {
          const marked = await this.prisma.customer_order.updateMany({
            where: {
              id: order.id,
              payment_status: 'refund_pending',
              refund_requeued_at: null,
            },
            data: { refund_requeued_at: this.now() },
          });
          if (!marked.count) continue;
          this.logger.warn(
            `Order ${order.id}: refund job was lost, queued again`,
          );
          await this.queues.requeueRefund(order.id);
          continue;
        }
        if (await this.leaveToPerson(order.id, 'retries_exhausted')) handed++;
      } catch (e) {
        this.logger.error(
          `Refund sweep, order ${order.id}: ${errorMessage(e)}`,
        );
      }
    }
    if (handed)
      this.logger.error(
        `Refund sweep: ${handed} pending refund(s) without a job left to a person`,
      );
    return handed;
  }

  /** refund_pending → refund_manual, then the venue hears it. False when the refund was settled meanwhile. */
  async leaveToPerson(
    orderId: string,
    reason: RefundManualReason,
  ): Promise<boolean> {
    const done = await this.prisma.customer_order.updateMany({
      where: { id: orderId, payment_status: 'refund_pending' },
      data: refundManualData(reason),
    });
    if (!done.count) return false;
    await this.live?.changed(orderId);
    await this.alerts.refundManual(orderId);
    return true;
  }

  private async refundOrder(job: Job<RefundJob>): Promise<void> {
    const order = await this.prisma.customer_order.findUnique({
      where: { id: job.data.orderId },
      include: { payments: { where: { status: 'paid' } } },
    });
    if (!order || order.payment_status !== 'refund_pending') return; // settled meanwhile

    let outcome = await this.refund(order.organization_id, order.payments);
    if (outcome.kind === 'transient') {
      const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (!last)
        throw new Error(
          `Refund of order ${order.id} will be retried: ${outcome.reason}`,
        );
      this.logger.error(
        `Order ${order.id}: refund retries exhausted (${outcome.reason}), left to a person`,
      );
      outcome = { kind: 'manual', reason: 'retries_exhausted' };
    }

    const done = await this.prisma.customer_order.updateMany({
      where: { id: order.id, payment_status: 'refund_pending' },
      data:
        outcome.kind === 'refunded'
          ? refundedData(this.now())
          : refundManualData(outcome.reason),
    });
    if (!done.count) return;
    // The board and the guest see the payment status (docs/API.md, "События (SSE)")
    await this.live?.changed(order.id);
    if (outcome.kind === 'manual') {
      await this.alerts.refundManual(order.id);
      return;
    }
    // The refund is done: a failed notification must not retry it (the order is no longer refund_pending)
    try {
      await this.guest.notifyRefunded(order.id);
    } catch (e) {
      this.logger.error(
        `Order ${order.id}: refund notification failed: ${errorMessage(e)}`,
      );
    }
  }

  /** Every paid payment of the order back to the guest; the first one that cannot be stops the rest. */
  private async refund(
    organizationId: string,
    payments: order_payment[],
  ): Promise<Outcome> {
    // A paid order without a paid payment row: nothing to call
    if (!payments.length) return { kind: 'manual', reason: 'provider_unknown' };
    for (const payment of payments) {
      const outcome: Outcome =
        payment.provider === 'click'
          ? await this.refundClick(organizationId, payment)
          : { kind: 'manual', reason: 'payme_cabinet' };
      if (outcome.kind !== 'refunded') return outcome;
      await this.prisma.order_payment.update({
        where: { id: payment.id },
        data: { status: 'refunded', refunded_at: this.now() },
      });
    }
    return { kind: 'refunded' };
  }

  private async refundClick(
    organizationId: string,
    payment: order_payment,
  ): Promise<Outcome> {
    // The keys of a provider switched off later still return its payments (4.2 p. 7)
    const cfg = await this.configs.getClick(organizationId, {
      disabledToo: true,
    });
    if (!cfg || !payment.provider_payment_id)
      return { kind: 'manual', reason: 'provider_unknown' };
    if (
      clickReversalTooLate(
        payment.performed_at ?? payment.created_at,
        this.now(),
      )
    )
      return { kind: 'manual', reason: 'provider_rejected' };

    const status = this.read(
      payment,
      'status',
      await clickPaymentStatus(cfg, payment.provider_payment_id),
    );
    if (isReversed(status)) return { kind: 'refunded' };
    if (status.kind === 'rejected')
      return { kind: 'manual', reason: 'provider_rejected' };
    if (status.kind === 'transient')
      return { kind: 'transient', reason: `status: ${status.reason}` };

    const reversal = this.read(
      payment,
      'reversal',
      await clickReversePayment(cfg, payment.provider_payment_id),
    );
    if (reversal.kind === 'ok') return { kind: 'refunded' };
    if (reversal.kind === 'rejected')
      return { kind: 'manual', reason: 'provider_rejected' };
    return { kind: 'transient', reason: `reversal: ${reversal.reason}` };
  }

  /** Classifies an answer; anything but success goes to the log whole (Click's body carries no keys) */
  private read(
    payment: order_payment,
    action: string,
    result: ClickHttpResult,
  ): ClickAnswer {
    const answer = classifyClickAnswer(result);
    if (answer.kind !== 'ok')
      this.logger.warn(
        `Click ${action} of payment ${payment.id}: ${answer.kind}, HTTP ${result.httpStatus ?? '-'} ${result.error ?? ''} body ${JSON.stringify(result.body)?.slice(0, 2000)}`,
      );
    return answer;
  }
}
