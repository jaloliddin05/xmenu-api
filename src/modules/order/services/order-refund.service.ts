import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppException } from 'src/infra/errors/app-exception';
import { errorMessage } from 'src/infra/helper/error-text';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { LiveOrderNotifier } from 'src/modules/live/live-order-notifier';
import { refundedData } from 'src/modules/payment/domain/refund-state';
import { OrderStatusName } from '../domain/order-state-machine';
import { CustomerNotifierService } from '../notifications/customer-notifier.service';
import { OrderTransitionService } from './order-transition.service';

/** Journal note of a refund a person marked returned by hand */
export const REFUND_MANUAL_NOTE = 'refund_manual_done';

/**
 * Refunds that wait for a person (payment_status = refund_manual; docs/PAYMENTS.md, 4.5): the list of the
 * venue ("Нужен возврат") and the mark "the money was returned by hand" (refunded, refund_source = manual).
 */
@Injectable()
export class OrderRefundService {
  private readonly logger = new Logger('OrderRefund');

  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: OrderTransitionService,
    private readonly customer: CustomerNotifierService,
    @Optional() private readonly live?: LiveOrderNotifier,
  ) {}

  /** Orders of the venue whose refund waits for a person, the oldest first; no guest data. */
  async list(organizationId: string) {
    const rows = await this.prisma.customer_order.findMany({
      where: {
        organization_id: organizationId,
        payment_status: 'refund_manual',
      },
      orderBy: [{ cancelled_at: 'asc' }, { created_at: 'asc' }],
      select: {
        id: true,
        number: true,
        status: true,
        total: true,
        currency: true,
        payment_method: true,
        refund_manual_reason: true,
        branch_id: true,
        cancelled_at: true,
        created_at: true,
      },
    });
    return {
      count: rows.length,
      items: rows.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        total: o.total,
        currency: o.currency,
        paymentMethod: o.payment_method,
        refundManualReason: o.refund_manual_reason,
        branchId: o.branch_id,
        cancelledAt: o.cancelled_at?.toISOString() ?? null,
        createdAt: o.created_at.toISOString(),
      })),
    };
  }

  /**
   * The venue returned the money itself: refund_manual → refunded (manual), who and when, the note in the
   * order and the journal. Another venue's order: 404; a refund that does not wait for a person: 409.
   */
  async markManual(
    organizationId: string,
    orderId: string,
    staffId: string,
    note?: string,
  ): Promise<void> {
    const text = note?.trim() || null;
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.customer_order.findFirst({
        where: { id: orderId, organization_id: organizationId },
        select: { status: true, payment_status: true },
      });
      if (!order)
        throw new AppException('not_found', { message: 'Order not found' });
      const done = await tx.customer_order.updateMany({
        where: { id: orderId, payment_status: 'refund_manual' },
        data: refundedData(new Date(), { staffId, note: text }),
      });
      if (!done.count)
        throw new AppException('refund_not_manual', {
          details: { paymentStatus: order.payment_status },
        });
      await this.transitions.recordInTx(tx, {
        orderId,
        status: order.status as OrderStatusName,
        actor: 'restaurant',
        actorId: staffId,
        note: text ? `${REFUND_MANUAL_NOTE}: ${text}` : REFUND_MANUAL_NOTE,
      });
    });
    await this.live?.changed(orderId);
    try {
      await this.customer.notifyRefunded(orderId);
    } catch (e) {
      this.logger.error(
        `Order ${orderId}: refund notification failed: ${errorMessage(e)}`,
      );
    }
  }
}
