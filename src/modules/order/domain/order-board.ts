import type { Prisma } from '@prisma/client';
import { tashkentDay } from 'src/modules/sms/sms-budget.service';
import { posSilent } from 'src/modules/pos/domain/pos-silence';
import { FINAL_STATUSES, type OrderStatusName } from './order-state-machine';

/**
 * The operator's order board (GET /order/board, docs/API.md, "Доска заказов"): live orders in a light form, what
 * needs the operator's attention and the acceptance deadline, all counted here so every screen shows the same.
 */

/** Why an order on the board needs the operator (several may hold at once). */
export const ATTENTION_CODES = [
  /** A delivery accepted, preparing or ready, nobody assigned */
  'no_courier',
  /** Ready with a courier, "picked up" not pressed for pickupReminderMinutes */
  'not_picked_up',
  /** On the way longer than onTheWayAlertMinutes */
  'long_on_the_way',
  /** The courier reported a problem at the door */
  'at_door',
  /** Back to ready after a courier's trip (cannot deliver, or the courier was disabled): assign another one */
  'courier_returned',
  /** The transfer to iiko is stuck: not sent, or a street to pick */
  'pos_needs_action',
  /** Sent to iiko, accepted or preparing, and iiko sent nothing through both silence checks: mark by hand */
  'pos_silent',
] as const;
export type AttentionCode = (typeof ATTENTION_CODES)[number];

export interface BoardThresholds {
  pickupReminderMinutes: number;
  onTheWayAlertMinutes: number;
  /** iiko delivers with its own couriers: the courier codes do not apply */
  posCouriers: boolean;
}

/** A journal entry: from → to at a moment (`recordInTx` entries have from = to). */
export interface BoardEvent {
  from_status: string | null;
  to_status: string;
  created_at: Date;
}

export interface BoardOrderFacts {
  status: OrderStatusName;
  fulfillment: 'delivery' | 'pickup';
  created_at: Date;
  courier_id: string | null;
  ready_at: Date | null;
  picked_up_at: Date | null;
  pos_state: string | null;
  /** The last iiko event about the order, or when it was sent there (null: not sent) */
  pos_heard_at: Date | null;
}

const MINUTE = 60_000;

/**
 * The entry that brought the order into its current status, newest first in `events`. Entries without a status
 * change (a courier assigned) are skipped. Null for an order without such an entry (data from before the journal).
 */
export function statusEntry(
  status: OrderStatusName,
  eventsNewestFirst: readonly BoardEvent[],
): BoardEvent | null {
  return (
    eventsNewestFirst.find(
      (e) => e.to_status === status && e.from_status !== e.to_status,
    ) ?? null
  );
}

/** Moment the order entered its current status; the creation time when the journal has no entry. */
export function statusSince(
  order: Pick<BoardOrderFacts, 'status' | 'created_at'>,
  eventsNewestFirst: readonly BoardEvent[],
): Date {
  return (
    statusEntry(order.status, eventsNewestFirst)?.created_at ?? order.created_at
  );
}

/**
 * When the order is cancelled for want of an answer: entering pending_acceptance plus the venue's timeout (an
 * online order waits for the payment first, so the creation time would be too early). Null in other statuses.
 */
export function acceptDeadlineAt(
  status: OrderStatusName,
  since: Date,
  acceptanceTimeoutSeconds: number,
): Date | null {
  if (status !== 'pending_acceptance') return null;
  return new Date(since.getTime() + acceptanceTimeoutSeconds * 1000);
}

/** The street line of the address only: no entrance, floor, flat, comment or phone. Null for pickup. */
export function shortAddress(snapshot: unknown): string | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const line = (snapshot as { address?: unknown }).address;
  return typeof line === 'string' && line.trim() ? line.trim() : null;
}

/** Up to this many positions are previewed on a card. */
export const ITEMS_PREVIEW = 4;

export function itemsSummary(
  items: readonly { name: string; quantity: number; position: number }[],
) {
  const sorted = [...items].sort((a, b) => a.position - b.position);
  return {
    itemsCount: sorted.reduce((n, i) => n + i.quantity, 0),
    itemsPreview: sorted
      .slice(0, ITEMS_PREVIEW)
      .map((i) => ({ name: i.name, quantity: i.quantity })),
  };
}

/**
 * What needs the operator, ported from the dashboard (orderAttention, posOrderNeedsAction). The courier codes
 * are for deliveries of venues whose couriers Xmenu manages (not iiko's).
 * `enteredFrom`: the status the order came into its current one from.
 */
export function attention(
  order: BoardOrderFacts,
  enteredFrom: string | null,
  thresholds: BoardThresholds,
  now: Date,
): AttentionCode[] {
  const out: AttentionCode[] = [];
  if (order.pos_state === 'failed' || order.pos_state === 'needs_street')
    out.push('pos_needs_action');
  if (
    order.pos_state === 'sent' &&
    (order.status === 'accepted' || order.status === 'preparing') &&
    posSilent(order.pos_heard_at, now)
  )
    out.push('pos_silent');
  if (order.fulfillment !== 'delivery' || thresholds.posCouriers) return out;

  const minutesSince = (d: Date | null) =>
    d ? (now.getTime() - d.getTime()) / MINUTE : null;
  switch (order.status) {
    case 'problem_at_door':
      out.push('at_door');
      break;
    case 'on_the_way': {
      const m = minutesSince(order.picked_up_at);
      if (m !== null && m >= thresholds.onTheWayAlertMinutes)
        out.push('long_on_the_way');
      break;
    }
    case 'ready':
      if (order.courier_id) {
        const m = minutesSince(order.ready_at);
        if (m !== null && m >= thresholds.pickupReminderMinutes)
          out.push('not_picked_up');
      } else {
        out.push('no_courier');
        if (enteredFrom === 'on_the_way' || enteredFrom === 'problem_at_door')
          out.push('courier_returned');
      }
      break;
    case 'accepted':
    case 'preparing':
      if (!order.courier_id) out.push('no_courier');
      break;
  }
  return out;
}

/** The longest in its status first; the order number settles a tie. */
export const byStatusSince = (
  a: { statusSince: string; number: number },
  b: { statusSince: string; number: number },
) => a.statusSince.localeCompare(b.statusSince) || a.number - b.number;

/** Start of the current calendar day in Tashkent. */
export function tashkentDayStart(now: Date): Date {
  return new Date(`${tashkentDay(now.getTime())}T00:00:00+05:00`);
}

/** The column holding the moment of each final status; returned_to_restaurant has none, only the journal. */
const FINISH_COLUMN = {
  completed: 'completed_at',
  cancelled: 'cancelled_at',
  handed_to_external: 'external_handed_at',
} as const;

export interface FinishedFacts {
  status: OrderStatusName;
  completed_at: Date | null;
  cancelled_at: Date | null;
  external_handed_at: Date | null;
}

/**
 * When the order reached its final status (GET /order, `finishedAt`): the status column, otherwise the journal entry
 * (returned_to_restaurant). Null for an order that is not finished.
 */
export function finishedAt(
  order: FinishedFacts,
  eventsNewestFirst: readonly BoardEvent[],
): Date | null {
  if (!FINAL_STATUSES.includes(order.status)) return null;
  const column =
    order.status in FINISH_COLUMN
      ? order[FINISH_COLUMN[order.status as keyof typeof FINISH_COLUMN]]
      : null;
  return (
    column ?? statusEntry(order.status, eventsNewestFirst)?.created_at ?? null
  );
}

/**
 * Orders that reached one of `statuses` (final ones only) at or after `since`, each status by its own moment
 * (GET /order?finished=today, the board's today.finishedCount).
 */
export function finishedSinceWhere(
  since: Date,
  statuses: readonly OrderStatusName[] = FINAL_STATUSES,
): Prisma.customer_orderWhereInput {
  const finals = statuses.filter((s) => FINAL_STATUSES.includes(s));
  return {
    OR: finals.map((status) =>
      status in FINISH_COLUMN
        ? {
            status,
            [FINISH_COLUMN[status as keyof typeof FINISH_COLUMN]]: {
              gte: since,
            },
          }
        : {
            status,
            events: {
              some: { to_status: status, created_at: { gte: since } },
            },
          },
    ),
  };
}

/**
 * Place of each accepted order in the kitchen queue (1 = accepted first), with the venue's kitchen queue on. The
 * acceptance time decides; the id settles a tie.
 */
export function queuePositions(
  accepted: readonly { id: string; acceptedAt: Date }[],
): Map<string, number> {
  const sorted = [...accepted].sort(
    (a, b) =>
      a.acceptedAt.getTime() - b.acceptedAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return new Map(sorted.map((o, i) => [o.id, i + 1]));
}
