import { isOnlineMethod } from '../domain/delivery-payment';
import type {
  customer_order,
  customer_order_item,
  customer_order_item_option,
} from '@prisma/client';

export type OrderWithItems = customer_order & {
  items: (customer_order_item & { options: customer_order_item_option[] })[];
  branch: { id: string; title: string; address: string };
  courier?: { id: string; name: string; phone: string } | null;
  /** iiko couriers: the courier named by iiko (docs/IIKO.md, "Курьеры") */
  pos_order?: { courier_name: string | null } | null;
};

/** The guest sees the courier's name (never the phone) while the courier has the order. */
const GUEST_SEES_COURIER = new Set(['on_the_way', 'problem_at_door']);

export interface OrderViewOptions {
  /** Faqat awaiting_payment holatida beriladi (to'lov havolasi) */
  paymentUrl?: string | null;
  failReason?: 'declined' | 'expired' | 'cancelled' | null;
  /** The venue's kitchen queue in effect (order/domain/kitchen.ts): a delivery shows "preparing" */
  trackPreparation?: boolean;
}

/**
 * Buyurtma → JSON (docs/ORDERS_API.md "Объект заказа"). Barcha pozitsiyalar,
 * manzil va filial — buyurtma vaqtidagi snapshot.
 */
export function toOrderView(
  order: OrderWithItems,
  opts: OrderViewOptions = {},
) {
  const online = isOnlineMethod(order.payment_method);

  return {
    id: order.id,
    number: order.number,
    status: order.status,
    fulfillmentMode: order.fulfillment,
    createdAt: order.created_at.toISOString(),
    branchId: order.branch_id,
    branch: {
      id: order.branch.id,
      title: order.branch.title,
      address: order.branch.address,
    },
    address: order.address_snapshot ?? null,
    phone: order.phone,
    comment: order.comment ?? '',
    paymentMethod: order.payment_method,
    // A refund that waits for a person is "returning" to the guest too (docs/PAYMENTS.md, 4.4); the staff view
    // carries the real status
    paymentStatus:
      order.payment_status === 'refund_manual'
        ? 'refund_pending'
        : order.payment_status,
    refundedAt:
      order.payment_status === 'refunded'
        ? (order.refunded_at?.toISOString() ?? null)
        : null,
    payment: online
      ? {
          url:
            order.status === 'awaiting_payment'
              ? (opts.paymentUrl ?? null)
              : null,
          expiresAt: order.payment_expires_at
            ? order.payment_expires_at.toISOString()
            : null,
          failReason:
            order.status === 'payment_failed'
              ? (opts.failReason ?? 'declined')
              : null,
        }
      : null,
    items: [...order.items]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({
        itemId: item.product_id ?? item.id,
        name: item.name,
        image: item.image,
        weight: item.weight ?? '',
        currency: order.currency,
        quantity: item.quantity,
        unitPrice: item.unit_price,
        modifiers: groupModifiers(item.options),
      })),
    currency: order.currency,
    subtotal: order.subtotal,
    deliveryFee: order.delivery_fee,
    discount: order.discount,
    total: order.total,
    cashChangeFrom: order.cash_change_from,
    cancelledBy:
      order.cancelled_by && order.cancelled_by !== 'payment'
        ? order.cancelled_by
        : null,
    cancelReason: order.cancel_reason,
    courier: GUEST_SEES_COURIER.has(order.status)
      ? order.courier
        ? { name: order.courier.name }
        : order.pos_order?.courier_name
          ? { name: order.pos_order.courier_name }
          : null
      : null,
    // The timeline shows "preparing": always for pickup; for delivery with the kitchen queue (or when the order is
    // in it already, though the venue turned the queue off meanwhile)
    trackPreparation:
      order.fulfillment !== 'delivery' ||
      order.status === 'preparing' ||
      opts.trackPreparation === true,
    // At the door: no_answer is shown to the guest ("the courier cannot reach you"); refused goes to the operator
    doorProblem: order.door_problem,
    // "Handed to the delivery service <name>" (the cost is for the staff only)
    externalService:
      order.status === 'handed_to_external' ? order.external_service : null,
  };
}

export type OrderView = ReturnType<typeof toOrderView>;

function groupModifiers(options: customer_order_item_option[]) {
  const groups = new Map<
    string,
    {
      groupId: string;
      groupTitle: string;
      options: { id: string; name: string; price: number }[];
    }
  >();
  for (const o of [...options].sort((a, b) => a.position - b.position)) {
    const key = o.group_id ?? o.group_title;
    let g = groups.get(key);
    if (!g) {
      g = { groupId: o.group_id ?? '', groupTitle: o.group_title, options: [] };
      groups.set(key, g);
    }
    g.options.push({ id: o.option_id ?? o.id, name: o.name, price: o.price });
  }
  return [...groups.values()];
}

/** States of the transfer of an order to iiko (pos_order.state) */
export const POS_ORDER_STATES = [
  'queued',
  'sending',
  'sent',
  'failed',
  'needs_street',
  'manual',
] as const;

/** What the staff sees about an order in iiko (docs/API.md, "Передача заказа в iiko"). */
export const toPosView = (row: {
  state: string;
  error: string | null;
  pos_number: string | null;
  pos_status: string | null;
  courier_name: string | null;
  attempts: number;
  sent_at: Date | null;
  manual_at: Date | null;
  delivered_push: string;
}) => ({
  state: row.state,
  error: row.error,
  posNumber: row.pos_number,
  posStatus: row.pos_status,
  courierName: row.courier_name,
  attempts: row.attempts,
  sentAt: row.sent_at?.toISOString() ?? null,
  manualAt: row.manual_at?.toISOString() ?? null,
  deliveredPush: row.delivered_push,
});
