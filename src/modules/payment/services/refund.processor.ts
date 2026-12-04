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
  REFUND_QUEUE,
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
 * The queue also carries the daily reminders of refunds that wait for a person (job name `reminder`).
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
    @Optional() private readonly live?: LiveOrderNotifier,
  ) {}

  /** The current moment (a spec replaces it) */
  protected now(): Date {
    return new Date();
  }

  onModuleInit() {
    if (process.env.ORDER_QUEUES === 'off') return;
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
    this.worker.on('failed', (job: Job<RefundJob> | undefined, err: Error) =>
      this.logger.warn(
        `Refund job ${job?.name} ${job?.data?.orderId} failed (${job?.attemptsMade}): ${errorMessage(err)}`,
      ),
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }

  async process(job: Job<RefundJob>): Promise<void> {
    if (job.name === 'reminder')
      return this.alerts.refundManual(job.data.orderId, job.data.reminder ?? 1);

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
    const cfg = await this.configs.getClick(organizationId);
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
