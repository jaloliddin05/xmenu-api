import { paidAtDoor } from '../domain/delivery-payment';
import { Injectable } from '@nestjs/common';
import { PosOrderState, Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import {
  FINAL_STATUSES,
  nextRestaurantStatus,
  OrderStatusName,
} from '../domain/order-state-machine';
import {
  finishedAt,
  finishedSinceWhere,
  tashkentDayStart,
} from '../domain/order-board';
import {
  InvalidTransitionError,
  OrderNotFoundError,
  PosControlledError,
  OrderTransitionService,
} from './order-transition.service';
import { OrderWithItems, toOrderView, toPosView } from './order-view';
import { OrderSettingsService } from './order-settings.service';
import {
  DeliveryTimerSettings,
  doorWaitEndsAt,
} from '../domain/delivery-timers';
import { AppException } from 'src/infra/errors/app-exception';
import { fieldError } from 'src/infra/validators/validation-errors';
import { posReminders } from './pos-reminders';
import { loadKitchenMode } from '../domain/kitchen';

const INCLUDE = {
  items: { include: { options: true } },
  branch: { select: { id: true, title: true, address: true } },
  customer: { select: { id: true, name: true, phone: true } },
  courier: { select: { id: true, name: true, phone: true } },
  pos_order: true,
  events: { orderBy: { id: 'asc' } },
} satisfies Prisma.customer_orderInclude;

/** How the guest paid a cash order on handing over (docs/PAYMENTS.md, section 5) */
export type SettledWithName = 'cash' | 'card';

export type RestaurantAction =
  | { type: 'accept' }
  /** refund: false keeps the payment of an order cancelled after accepting (docs/PAYMENTS.md, 4.1) */
  | { type: 'reject'; reason?: string; refund?: boolean }
  | { type: 'next'; settledWith?: SettledWithName }
  /** returned_to_restaurant of a paid order: refund true returns the money, reason is required (PAYMENTS.md, 4.1) */
  | {
      type: 'set';
      status: OrderStatusName;
      settledWith?: SettledWithName;
      refund?: boolean;
      reason?: string;
    };

type StaffOrderRow = Prisma.customer_orderGetPayload<{
  include: typeof INCLUDE;
}>;

/** Who did a step of the history: the name of the staff member or courier and the staff role */
interface EventActor {
  name: string;
  role: 'owner' | 'operator' | null;
}

const actorKey = (actor: string, id: string) => `${actor}:${id}`;

export interface ActionResult {
  /** false — buyurtma allaqachon shu holatda/o'tib bo'lgan (takror bosish, Telegram'da ikki xodim) */
  changed: boolean;
  status: OrderStatusName;
}

/**
 * Restoran tomoni: panel (API) va Telegram tugmalari BIR XIL joydan o'tadi —
 * ikkalasi ham OrderTransitionService orqali, shuning uchun qoidalar, audit va
 * poyga himoyasi ikkala yo'lda bir xil.
 */
@Injectable()
export class OrderStaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: OrderTransitionService,
    private readonly settings: OrderSettingsService,
  ) {}

  /**
   * Names for the history (W13-13): restaurant steps carry the staff user id (a member of this venue, a disabled
   * operator included), courier steps the courier id; one query per kind for all the orders. Ids of another
   * venue or not found stay without a name.
   */
  private async eventActors(
    organizationId: string,
    orders: readonly StaffOrderRow[],
  ): Promise<Map<string, EventActor>> {
    const ids = (actor: string) => [
      ...new Set(
        orders.flatMap((o) =>
          o.events
            .filter((e) => e.actor === actor && e.actor_id)
            .map((e) => e.actor_id as string),
        ),
      ),
    ];
    const staffIds = ids('restaurant');
    const courierIds = ids('courier');
    const [members, couriers] = await Promise.all([
      staffIds.length
        ? this.prisma.organization_member.findMany({
            where: {
              organization_id: organizationId,
              user_id: { in: staffIds },
            },
            select: {
              user_id: true,
              first_name: true,
              last_name: true,
              role: true,
            },
          })
        : [],
      courierIds.length
        ? this.prisma.courier.findMany({
            where: { organization_id: organizationId, id: { in: courierIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    const out = new Map<string, EventActor>();
    for (const m of members)
      if (m.user_id)
        out.set(actorKey('restaurant', m.user_id), {
          name: [m.first_name, m.last_name].filter(Boolean).join(' '),
          role: m.role,
        });
    for (const c of couriers)
      out.set(actorKey('courier', c.id), { name: c.name, role: null });
    return out;
  }

  private toStaffView(
    order: StaffOrderRow,
    timers: DeliveryTimerSettings,
    actors: ReadonlyMap<string, EventActor>,
  ) {
    const doorEnds = doorWaitEndsAt(order, timers);
    return {
      ...toOrderView(order as unknown as OrderWithItems),
      customer: {
        id: order.customer.id,
        name: order.customer.name,
        phone: order.customer.phone,
      },
      // The operator sees the whole courier, the guest only the name (toOrderView)
      courier: order.courier,
      courierAssignedAt: order.courier_assigned_at?.toISOString() ?? null,
      finishedAt:
        finishedAt(
          { ...order, status: order.status as OrderStatusName },
          [...order.events].reverse(),
        )?.toISOString() ?? null,
      doorProblemReason: order.door_problem_reason,
      readyAt: order.ready_at?.toISOString() ?? null,
      pickedUpAt: order.picked_up_at?.toISOString() ?? null,
      doorWaitEndsAt: doorEnds?.toISOString() ?? null,
      cashCollected: order.cash_collected,
      // Payment and refund as they are (docs/PAYMENTS.md, sections 3 and 5)
      paymentStatus: order.payment_status,
      settledWith: order.settled_with,
      refund: {
        manualReason: order.refund_manual_reason,
        source: order.refund_source,
        refundedAt: order.refunded_at?.toISOString() ?? null,
        refundedByStaffId: order.refunded_by_staff_id,
        note: order.refund_note,
        providerConfirmedAt:
          order.refund_provider_confirmed_at?.toISOString() ?? null,
      },
      // The order in iiko (docs/API.md, "Передача заказа в iiko"); null when the branch has no iiko
      pos: order.pos_order ? toPosView(order.pos_order) : null,
      external:
        order.external_service && order.external_handed_at
          ? {
              service: order.external_service,
              cost: order.external_cost ?? 0,
              handedAt: order.external_handed_at.toISOString(),
              cashReceived: order.external_cash_received,
              paymentMarkPending:
                order.status === 'handed_to_external' &&
                paidAtDoor(order.payment_method) &&
                order.external_cash_received === null,
            }
          : null,
      events: order.events.map((e) => {
        const who = e.actor_id
          ? actors.get(actorKey(e.actor, e.actor_id))
          : undefined;
        return {
          from: e.from_status,
          to: e.to_status,
          actor: e.actor,
          actorId: e.actor_id,
          actorName: who?.name ?? null,
          actorRole: who?.role ?? null,
          note: e.note,
          at: e.created_at.toISOString(),
        };
      }),
    };
  }

  async list(
    organizationId: string,
    q: {
      statuses?: OrderStatusName[];
      branchId?: string;
      courierId?: string;
      /** Delivery orders waiting for a courier (accepted or ready, nobody assigned) */
      unassigned?: boolean;
      /** Orders in this state of the transfer to iiko (failed, needs_street, ...) */
      posStates?: string[];
      /** Only orders finished today (Asia/Tashkent), each final status by its own moment */
      finished?: 'today';
      cursor?: string;
      limit?: number;
    },
  ) {
    const limit = Math.min(Math.max(Math.trunc(q.limit ?? 30) || 30, 1), 100);
    const timers = await this.settings.get(organizationId);
    const rows = await this.prisma.customer_order.findMany({
      where: {
        organization_id: organizationId,
        ...(q.finished
          ? finishedSinceWhere(
              tashkentDayStart(new Date()),
              q.statuses?.length ? q.statuses : FINAL_STATUSES,
            )
          : q.statuses?.length
            ? { status: { in: q.statuses } }
            : {}),
        ...(q.branchId ? { branch_id: q.branchId } : {}),
        ...(q.courierId ? { courier_id: q.courierId } : {}),
        ...(q.unassigned
          ? {
              fulfillment: 'delivery' as const,
              courier_id: null,
              status: {
                in: ['accepted', 'preparing', 'ready'] as OrderStatusName[],
              },
            }
          : {}),
        ...(q.posStates?.length
          ? {
              pos_order: {
                state: { in: q.posStates as PosOrderState[] },
              },
            }
          : {}),
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: INCLUDE,
    });
    const page = rows.slice(0, limit);
    const [actors, pos] = await Promise.all([
      this.eventActors(organizationId, page),
      posReminders(this.prisma, organizationId),
    ]);
    return {
      items: page.map((o) => this.toStaffView(o, timers, actors)),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
      // The operator does not read /order-settings: the list carries the timer thresholds for the highlight
      reminders: {
        pickupReminderMinutes: timers.pickupReminderMinutes,
        onTheWayAlertMinutes: timers.onTheWayAlertMinutes,
        doorWaitMinutes: timers.doorWaitMinutes,
        ...pos,
      },
    };
  }

  async get(organizationId: string, id: string) {
    const order = await this.prisma.customer_order.findFirst({
      where: { id, organization_id: organizationId },
      include: INCLUDE,
    });
    if (!order)
      throw new AppException('not_found', { message: 'Order not found' });
    const [timers, actors] = await Promise.all([
      this.settings.get(organizationId),
      this.eventActors(organizationId, [order]),
    ]);
    return this.toStaffView(order, timers, actors);
  }

  /**
   * Panel uchun: natijada yangilangan buyurtma. Ruxsat etilmagan o'tish — 409. With `expectedStatus` (the board)
   * the order must still be in it, and a repeat of the same action is a conflict too, not a quiet 200.
   */
  async act(
    organizationId: string,
    id: string,
    action: RestaurantAction,
    actorId: string,
    expectedStatus?: OrderStatusName,
    override = false,
  ) {
    const result = await this.perform(
      organizationId,
      id,
      action,
      actorId,
      expectedStatus,
      override,
    );
    // iiko leads the order's kitchen steps: the operator confirms a manual mark (override)
    if (!result.changed && result.posControlled) {
      throw new AppException('pos_status_managed', {
        details: { status: result.status },
      });
    }
    if (!result.changed && result.conflict) {
      throw new AppException('order_status_conflict', {
        details: { status: result.status },
      });
    }
    return this.get(organizationId, id);
  }

  /**
   * Telegram tugmasi uchun: takror bosish xato emas (changed=false). `organizationId`
   * berilsa buyurtma o'sha tenantga tegishli bo'lishi shart. `expectedStatus` (the status a Telegram button
   * was drawn for): the target is counted from it and the order moves only while it is still in it, so a
   * repeated delivery or a second press of "next" never takes one more step. "next" follows the venue's kitchen
   * queue (order/domain/kitchen.ts); override marks a kitchen step of an order iiko leads.
   */
  async perform(
    organizationId: string | null,
    id: string,
    action: RestaurantAction,
    actorId: string,
    expectedStatus?: OrderStatusName,
    override = false,
  ): Promise<ActionResult & { conflict: boolean; posControlled?: boolean }> {
    const order = await this.prisma.customer_order.findFirst({
      where: {
        id,
        ...(organizationId ? { organization_id: organizationId } : {}),
      },
      select: {
        status: true,
        fulfillment: true,
        organization_id: true,
        payment_status: true,
      },
    });
    if (!order)
      throw new AppException('not_found', { message: 'Order not found' });

    const current = order.status as OrderStatusName;
    // A paid order cancelled after accepting: the reason is required (docs/PAYMENTS.md, 4.1)
    if (
      action.type === 'reject' &&
      !action.reason?.trim() &&
      order.payment_status === 'paid' &&
      current !== 'pending_acceptance'
    )
      throw fieldError(
        'reason',
        'required',
        'The reason is required to cancel a paid order',
      );
    if (
      action.type === 'set' &&
      action.status === 'returned_to_restaurant' &&
      !action.reason?.trim() &&
      order.payment_status === 'paid'
    )
      throw fieldError(
        'reason',
        'required',
        'The reason is required to return a paid order',
      );
    if (expectedStatus && current !== expectedStatus)
      return { changed: false, status: current, conflict: true };
    const from = expectedStatus ?? current;
    const trackPreparation =
      action.type === 'next'
        ? (
            await loadKitchenMode(
              this.prisma,
              this.settings,
              order.organization_id,
            )
          ).trackPreparation
        : false;
    const to = this.target(action, from, order.fulfillment, trackPreparation);
    if (!to) return { changed: false, status: from, conflict: true };

    const input = {
      orderId: id,
      actor: 'restaurant' as const,
      actorId,
      expectedFrom: expectedStatus,
      reason:
        action.type === 'reject'
          ? (action.reason ?? 'declined')
          : action.type === 'set' && action.status === 'returned_to_restaurant'
            ? action.reason?.trim() || undefined
            : undefined,
      refund:
        action.type === 'reject' ||
        (action.type === 'set' && action.status === 'returned_to_restaurant')
          ? action.refund
          : undefined,
      settledWith:
        action.type === 'next' || action.type === 'set'
          ? action.settledWith
          : undefined,
      override,
    };
    try {
      // A pickup marked ready straight from accepted passes preparing in the same transaction
      if (
        action.type === 'set' &&
        to === 'ready' &&
        from === 'accepted' &&
        order.fulfillment === 'pickup'
      )
        await this.transitions.transitionChain(
          { ...input, expectedFrom: from },
          ['preparing', 'ready'],
        );
      else await this.transitions.transition({ ...input, to });
      return { changed: true, status: to, conflict: false };
    } catch (e) {
      if (e instanceof OrderNotFoundError)
        throw new AppException('not_found', { message: 'Order not found' });
      if (e instanceof PosControlledError)
        return {
          changed: false,
          status: e.from,
          conflict: true,
          posControlled: true,
        };
      if (e instanceof InvalidTransitionError) {
        // Allaqachon shu holatda — takror bosish; boshqa holatda — haqiqiy konflikt. With an expected status
        // the caller saw a state that is gone: a conflict even when someone else did the same thing.
        return {
          changed: false,
          status: e.from,
          conflict: expectedStatus !== undefined || e.from !== to,
        };
      }
      throw e;
    }
  }

  private target(
    action: RestaurantAction,
    from: OrderStatusName,
    fulfillment: string,
    trackPreparation: boolean,
  ): OrderStatusName | null {
    switch (action.type) {
      case 'accept':
        return 'accepted';
      case 'reject':
        return 'cancelled';
      case 'set':
        return action.status;
      case 'next':
        return nextRestaurantStatus(
          from,
          fulfillment as 'delivery' | 'pickup',
          trackPreparation,
        );
    }
  }
}
