import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { LiveEventBus } from 'src/modules/live/live-event-bus';
import {
  LIVE_STATUSES,
  type OrderStatusName,
} from 'src/modules/order/domain/order-state-machine';
import { RestaurantNotifierService } from 'src/modules/order/notifications/restaurant-notifier.service';
import {
  InvalidTransitionError,
  OrderTransitionService,
} from 'src/modules/order/services/order-transition.service';
import { decidePosStatus } from '../domain/pos-status-map';
import { iikoErrorText } from '../iiko/iiko-api.client';
import { POS_PROVIDER } from '../provider/pos-provider';
import type { PosOrderInfo, PosProvider } from '../provider/pos-provider';
import { PosKeyring } from './pos-keyring';
import { PosOrderService } from './pos-order.service';
import { isPosLive } from '../domain/pos-steps';
import {
  POS_SILENCE_LAST_MS,
  POS_SILENCE_MS,
  PosOrderQueue,
} from './pos-order.queue';

/** Who reported a status: the iiko webhook, or the one question after webhook silence */
export type PosStatusSource = 'webhook' | 'check';

/**
 * iiko statuses move Xmenu orders (docs/IIKO.md, "Путь заказа и статусы"): from the webhook and, when
 * iiko has been quiet about a sent order for 15 minutes, from one question about it (`silence`, a
 * second and last one an hour later). One handler for both; an event is taken into account once (the
 * last iiko status is swapped in one conditional update).
 */
@Injectable()
export class PosOrderStatusService {
  private readonly logger = new Logger('PosOrderStatus');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(POS_PROVIDER) private readonly provider: PosProvider,
    private readonly keyring: PosKeyring,
    private readonly orders: PosOrderService,
    private readonly transitions: OrderTransitionService,
    private readonly restaurant: RestaurantNotifierService,
    private readonly queue: PosOrderQueue,
    @Optional() private readonly live?: LiveEventBus,
  ) {}

  /** What iiko reported about one order of this integration. */
  async apply(
    integrationId: string,
    info: PosOrderInfo,
    source: PosStatusSource = 'webhook',
  ): Promise<void> {
    const row = await this.prisma.pos_order.findUnique({
      where: { order_id: info.id },
      include: {
        order: { select: { status: true, fulfillment: true } },
        integration: {
          select: {
            id: true,
            courier_mode: true,
            api_key_encrypted: true,
            external_org_id: true,
          },
        },
      },
    });
    if (!row || row.integration_id !== integrationId) return;
    // The silence check counts from the last webhook event about the order
    if (source === 'webhook')
      await this.prisma.pos_order.update({
        where: { id: row.id },
        data: { pos_event_at: new Date() },
      });
    if (row.state === 'sending') {
      await this.orders.creationReported(info);
      if (info.creation !== 'success') return;
    } else if (row.state !== 'sent') return;
    if (info.courierName && info.courierName !== row.courier_name)
      await this.prisma.pos_order.update({
        where: { id: row.id },
        data: { courier_name: info.courierName },
      });
    if (!info.status) return;
    // A delivery status step of an own courier (OnWay, Delivered) is ended by the status it asked for
    if (
      row.delivered_push === 'on_way_sent' ||
      row.delivered_push === 'delivered_sent'
    )
      await this.orders.deliveredReported(info.id, info.status);

    const order = {
      status: row.order.status as OrderStatusName,
      fulfillment: row.order.fulfillment,
    };
    const decision = decidePosStatus({
      status: info.status,
      previous: row.pos_status,
      order,
      courierMode: row.integration.courier_mode,
    });
    if (decision.repeat) {
      // A confirmation that failed released its claim: the next report of Unconfirmed (the check too) asks again
      if (info.status === 'Unconfirmed') await this.orders.confirm(row);
      return;
    }
    const note = `iiko:${info.status}`;

    if (decision.alert === 'conflict') {
      // The status goes back or contradicts the order: journal and alert, the last status seen stays
      await this.journal(info.id, order.status, `${note}:conflict`);
      await this.alert(info.id, { kind: 'conflict', posStatus: info.status });
      return;
    }
    const swapped = await this.prisma.pos_order.updateMany({
      where: { id: row.id, pos_status: row.pos_status },
      data: { pos_status: info.status },
    });
    if (!swapped.count) return; // another delivery of the same news got here first

    if (decision.confirm) await this.orders.confirm(row);
    if (decision.cancel) {
      await this.move(info.id, 'cancelled', note);
      await this.alert(info.id, { kind: 'cancelled' });
      return;
    }
    if (!decision.steps.length) {
      await this.journal(info.id, order.status, note);
      return;
    }
    for (const to of decision.steps)
      if (!(await this.move(info.id, to, note))) {
        await this.alert(info.id, { kind: 'conflict', posStatus: info.status });
        return;
      }
  }

  private async move(
    orderId: string,
    to: OrderStatusName,
    note: string,
  ): Promise<boolean> {
    try {
      await this.transitions.transition({
        orderId,
        to,
        actor: 'pos',
        note,
        ...(to === 'cancelled' ? { reason: 'pos_cancelled' } : {}),
      });
      return true;
    } catch (e) {
      if (!(e instanceof InvalidTransitionError)) throw e;
      await this.journal(orderId, e.from, `${note}:conflict`);
      return false;
    }
  }

  private journal(orderId: string, status: OrderStatusName, note: string) {
    return this.transitions.recordInTx(this.prisma, {
      orderId,
      status,
      actor: 'pos',
      note,
    });
  }

  private async alert(
    orderId: string,
    alert: Parameters<RestaurantNotifierService['alertPos']>[1],
  ) {
    try {
      await this.restaurant.alertPos(orderId, alert);
    } catch (e) {
      this.logger.warn(
        `alert ${alert.kind} of order ${orderId} not sent: ${iikoErrorText(e)}`,
      );
    }
  }

  /**
   * iiko has said nothing about a sent order for a while (job `silence`). A webhook event since puts the
   * question off to 15 minutes after it. Otherwise the status is asked once: a change iiko did not send
   * means its webhooks do not reach Xmenu, so the change is applied, the branch chat is told once and
   * the order is followed further; no change after the first question asks once more an hour later,
   * after the second nothing more (a long cook or a late pickup is quiet too).
   */
  async silence(orderId: string, stage: 1 | 2): Promise<void> {
    const row = await this.prisma.pos_order.findUnique({
      where: { order_id: orderId },
      select: {
        id: true,
        state: true,
        pos_status: true,
        pos_event_at: true,
        sent_at: true,
        alerted: true,
        integration_id: true,
        order: {
          select: {
            id: true,
            organization_id: true,
            branch_id: true,
            status: true,
            version: true,
          },
        },
        integration: {
          select: {
            id: true,
            status: true,
            api_key_encrypted: true,
            external_org_id: true,
          },
        },
      },
    });
    if (!row || row.state !== 'sent') return;
    if (!LIVE_STATUSES.includes(row.order.status as OrderStatusName)) return;
    const { integration } = row;
    if (!integration.external_org_id || !isPosLive(integration.status)) return;

    const now = Date.now();
    const heard = row.pos_event_at?.getTime() ?? 0;
    if (heard && now - heard < POS_SILENCE_MS) {
      await this.queue.silence(orderId, 1, heard + POS_SILENCE_MS - now, heard);
      return;
    }

    let info: PosOrderInfo | null = null;
    try {
      info =
        (
          await this.provider.orders(
            this.keyring.credentials(integration),
            integration.external_org_id,
            [orderId],
          )
        )[0] ?? null;
    } catch (e) {
      this.logger.warn(
        `status of order ${orderId} not asked: ${iikoErrorText(e)}`,
      );
    }
    const missed = Boolean(info?.status && info.status !== row.pos_status);
    if (info) await this.apply(row.integration_id, info, 'check');
    if (missed) {
      this.logger.warn(
        `iiko sent no webhook about order ${orderId}: ${row.pos_status ?? 'none'} -> ${info!.status} came by the check`,
      );
      const marked = await this.prisma.pos_order.updateMany({
        where: { id: row.id, NOT: { alerted: 'statuses_late' } },
        data: { alerted: 'statuses_late' },
      });
      if (marked.count) await this.alert(orderId, { kind: 'statuses_late' });
      await this.queue.silence(orderId, 1, POS_SILENCE_MS, now);
    } else if (stage === 1) {
      await this.queue.silence(orderId, 2, POS_SILENCE_LAST_MS, now);
    } else {
      // Quiet through both questions: the board puts the order among those needing the operator (pos_silent)
      await this.live?.order(row.order, 'order.attention', {
        code: 'pos_silent',
      });
    }
  }
}
