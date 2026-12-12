import { Injectable, Logger } from '@nestjs/common';
import { errorMessage } from 'src/infra/helper/error-text';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { StaffPushService } from 'src/modules/push/staff-push.service';
import { OrderQueueService } from '../queue/order-queue.service';
import { OpsNotifierService } from './ops-notifier.service';
import { RestaurantNotifierService } from './restaurant-notifier.service';

/**
 * Refunds the platform ops chat hears of too: Click did not answer, or there was nothing to call (a paid order
 * without a paid payment row, the keys or the payment id; audit B-02). The other reasons are the venue's own
 * business (Payme cabinet, Click refused on its terms).
 */
const OPS_TEXT: Partial<Record<string, string>> = {
  retries_exhausted: 'Click refund failed after retries',
  provider_unknown:
    'Refund has nothing to call (no paid payment, provider keys or payment id)',
};

/**
 * A refund waits for a person (payment_status = refund_manual, docs/PAYMENTS.md, 4.5): the branch chat and the
 * staff web push hear it, then once a day while it still waits; the platform ops chat gets a copy when Click
 * retries ran out or there was nothing to call. Only the order number and the sum, never guest data. Never throws.
 */
@Injectable()
export class RefundAlertService {
  private readonly logger = new Logger('RefundAlert');

  constructor(
    private readonly prisma: PrismaService,
    private readonly restaurant: RestaurantNotifierService,
    private readonly staffPush: StaffPushService,
    private readonly ops: OpsNotifierService,
    private readonly queues: OrderQueueService,
  ) {}

  /** `reminder`: 0 when the refund starts waiting, then the number of the daily reminder. */
  async refundManual(orderId: string, reminder = 0): Promise<void> {
    const order = await this.prisma.customer_order.findUnique({
      where: { id: orderId },
      select: {
        number: true,
        total: true,
        version: true,
        payment_status: true,
        refund_manual_reason: true,
        organization: { select: { name: true } },
      },
    });
    // Marked returned (or Payme cancelled the payment) meanwhile: nothing to remind of
    if (order?.payment_status !== 'refund_manual') return;
    const reason = order.refund_manual_reason ?? 'provider_unknown';
    const steps: [string, () => Promise<unknown>][] = [
      [
        'chat',
        () =>
          this.restaurant.alertRefundManual(
            orderId,
            order.total,
            reason,
            reminder > 0,
          ),
      ],
      [
        'push',
        () =>
          this.staffPush.notify(
            orderId,
            'refund_manual',
            `${order.version}-r${reminder}`,
          ),
      ],
    ];
    const opsText = reminder === 0 ? OPS_TEXT[reason] : undefined;
    if (opsText)
      steps.push([
        'ops',
        () =>
          this.ops.alert(
            `${opsText}: venue "${order.organization.name}", order #${order.number}, ${order.total} UZS. The venue returns the money by hand.`,
          ),
      ]);
    steps.push([
      'reminder',
      () => this.queues.scheduleRefundReminder(orderId, reminder + 1),
    ]);
    for (const [label, step] of steps) {
      try {
        await step();
      } catch (e) {
        this.logger.error(
          `Order ${orderId}: refund ${label} failed: ${errorMessage(e)}`,
        );
      }
    }
  }
}
