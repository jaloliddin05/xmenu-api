import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { AppException } from 'src/infra/errors/app-exception';
import {
  ACTIVE_STATUSES,
  SYSTEM_CANCEL_REASONS,
} from 'src/modules/order/domain/order-state-machine';

/** What an anonymization changed (or, in a dry run, would change). */
export interface AnonymizeGuestResult {
  customerId: string;
  dryRun: boolean;
  addresses: number;
  sessions: number;
  authEvents: number;
  orders: number;
  /** Logins (session families) whose access tokens may still be alive: they go on the denylist after the commit */
  sids: string[];
  /** Orders that were anonymized: their bot messages are edited after the commit */
  orderIds: string[];
}

/**
 * Personal data of a guest order. Items, sums, statuses and dates stay: the venue keeps them for its reports.
 * Every new column with personal data must be nulled here and get a retention period (CLAUDE.md, "Персональные данные").
 * cancel_reason and the event notes depend on their value, so clearOrderPii handles them with SQL.
 */
export const ORDER_PII_CLEARED = {
  phone: null,
  comment: null,
  address_snapshot: Prisma.DbNull,
  guest_telegram_id: null,
  guest_telegram_bot_id: null,
  // What the courier picked about the guest at the door, and the operator's note on a manual refund (free text)
  door_problem_reason: null,
  refund_note: null,
} satisfies Prisma.customer_orderUpdateManyMutationInput;

/** An order that still holds personal data (so a repeated run finds nothing to do). */
export const ORDER_HAS_PII: Prisma.customer_orderWhereInput = {
  OR: [
    { phone: { not: null } },
    { comment: { not: null } },
    { address_snapshot: { not: Prisma.DbNull } },
    { guest_telegram_id: { not: null } },
    { guest_telegram_bot_id: { not: null } },
    { door_problem_reason: { not: null } },
    { refund_note: { not: null } },
  ],
};

/** The guest row after anonymization: only the id stays (orders point at it). */
export const GUEST_PII_CLEARED = {
  phone: null,
  name: null,
  telegram_id: null,
  language: null,
  telegram_unreachable_at: null,
  telegram_unreachable_reason: null,
} satisfies Prisma.customerUpdateManyMutationInput;

/** REFUND_MANUAL_NOTE of order-refund.service.ts: the journal note is `<code>: <operator's text>` */
export const REFUND_MANUAL_NOTE_CODE = 'refund_manual_done';
/** POS_OVERRIDE_NOTE of order-transition.service.ts */
export const POS_OVERRIDE_NOTE_CODE = 'pos_override';

/**
 * Clears the personal data of these orders: the columns of ORDER_PII_CLEARED, the operator's free-text cancel reason
 * (codes of SYSTEM_CANCEL_REASONS stay), its copy in the journal (a restaurant cancel or return writes the reason as
 * the note), the text of a manual refund note (the code stays) and the iiko street and house. Idempotent.
 */
export async function clearOrderPii(
  tx: Prisma.TransactionClient,
  orderIds: string[],
): Promise<number> {
  if (orderIds.length === 0) return 0;
  const ids = Prisma.join(orderIds);
  // Free-text notes are told apart by the event (a restaurant cancel or return), not by the order's reason
  await tx.$executeRaw`
    UPDATE "order_status_event"
    SET "note" = CASE WHEN "note" LIKE ${`${REFUND_MANUAL_NOTE_CODE}:%`} THEN ${REFUND_MANUAL_NOTE_CODE} ELSE NULL END
    WHERE "order_id" IN (${ids})
      AND (
        "note" LIKE ${`${REFUND_MANUAL_NOTE_CODE}:%`}
        OR (
          "actor"::text = 'restaurant'
          AND "to_status"::text IN ('cancelled', 'returned_to_restaurant')
          AND "note" NOT IN (${Prisma.join([...SYSTEM_CANCEL_REASONS, POS_OVERRIDE_NOTE_CODE])})
        )
      )`;
  await tx.$executeRaw`
    UPDATE "customer_order" SET "cancel_reason" = NULL
    WHERE "id" IN (${ids})
      AND "cancel_reason" IS NOT NULL
      AND "cancel_reason" NOT IN (${Prisma.join([...SYSTEM_CANCEL_REASONS])})`;
  await tx.pos_order.updateMany({
    where: {
      order_id: { in: orderIds },
      OR: [{ street_id: { not: null } }, { house: { not: null } }],
    },
    data: { street_id: null, house: null },
  });
  const { count } = await tx.customer_order.updateMany({
    where: { id: { in: orderIds } },
    data: ORDER_PII_CLEARED,
  });
  return count;
}

/**
 * Anonymizes these guests: the rows keep only their ids (deleted_at is set, so the same phone signs up as a new
 * guest), addresses and sessions are deleted, the sign-in log loses phone, IP and User-Agent, the orders lose the
 * personal data. Shared by account deletion and the retention of inactive guests.
 */
export async function anonymizeGuests(
  tx: Prisma.TransactionClient,
  customerIds: string[],
  now = new Date(),
): Promise<Omit<AnonymizeGuestResult, 'customerId' | 'dryRun' | 'sids'>> {
  if (customerIds.length === 0)
    return {
      addresses: 0,
      sessions: 0,
      authEvents: 0,
      orders: 0,
      orderIds: [],
    };
  const mine = { customer_id: { in: customerIds } };
  await tx.customer.updateMany({
    where: { id: { in: customerIds } },
    data: { ...GUEST_PII_CLEARED, deleted_at: now },
  });
  const addresses = await tx.customer_address.deleteMany({ where: mine });
  const sessions = await tx.customer_session.deleteMany({ where: mine });
  const authEvents = await tx.customer_auth_event.updateMany({
    where: { ...mine, ...EVENT_HAS_PII },
    data: EVENT_PII_CLEARED,
  });
  const orderIds = (
    await tx.customer_order.findMany({
      where: { ...mine, ...ORDER_HAS_PII },
      select: { id: true },
    })
  ).map((o) => o.id);
  const orders = await clearOrderPii(tx, orderIds);
  return {
    addresses: addresses.count,
    sessions: sessions.count,
    authEvents: authEvents.count,
    orders,
    orderIds,
  };
}

/**
 * Shared by DELETE /customers/me, the retention job and the manual script: one place that knows which columns
 * hold a guest's personal data.
 */
@Injectable()
export class CustomerAnonymizerService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Account deletion: the guest row keeps only its id (orders point at it), everything personal is removed.
   * Refused while an order is unfinished, so a courier or the kitchen never works on an order without a phone.
   * The caller revokes the returned sids and edits the bot messages of the returned orders after the commit
   * (GuestDeletionService).
   */
  async deleteGuest(
    tenantId: string,
    customerId: string,
    opts: { dryRun?: boolean } = {},
  ): Promise<AnonymizeGuestResult> {
    const dryRun = opts.dryRun ?? false;
    return this.prisma.$transaction(async (tx) => {
      // Serializes with a concurrent login or order of the same guest
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "customer"
        WHERE "id" = ${customerId} AND "organization_id" = ${tenantId} AND "deleted_at" IS NULL
        FOR UPDATE`;
      if (locked.length === 0)
        throw new AppException('not_found', { message: 'Customer not found' });

      const activeOrders = await tx.customer_order.count({
        where: {
          customer_id: customerId,
          status: { in: [...ACTIVE_STATUSES] },
        },
      });
      if (activeOrders > 0)
        throw new AppException('has_active_orders', {
          details: { activeOrders },
        });

      if (dryRun) {
        const [addresses, sessions, authEvents, orders] = await Promise.all([
          tx.customer_address.count({ where: { customer_id: customerId } }),
          tx.customer_session.count({ where: { customer_id: customerId } }),
          tx.customer_auth_event.count({
            where: { customer_id: customerId, ...EVENT_HAS_PII },
          }),
          tx.customer_order.count({
            where: {
              customer_id: customerId,
              organization_id: tenantId,
              ...ORDER_HAS_PII,
            },
          }),
        ]);
        return {
          customerId,
          dryRun,
          addresses,
          sessions,
          authEvents,
          orders,
          sids: [],
          orderIds: [],
        };
      }

      // An access token lives at most as long as its login's refresh row: expired logins have none alive
      const families = await tx.customer_session.findMany({
        where: { customer_id: customerId, expires_at: { gt: new Date() } },
        distinct: ['family_id'],
        select: { family_id: true },
      });
      const r = await anonymizeGuests(tx, [customerId]);
      return {
        customerId,
        dryRun,
        ...r,
        sids: families.map((f) => f.family_id),
      };
    });
  }

  /** Finds a live guest by the phone the venue knows; null if there is none. */
  async findGuestId(tenantId: string, phone: string): Promise<string | null> {
    const row = await this.prisma.customer.findFirst({
      where: { organization_id: tenantId, phone, deleted_at: null },
      select: { id: true },
    });
    return row?.id ?? null;
  }
}

const EVENT_HAS_PII: Prisma.customer_auth_eventWhereInput = {
  OR: [
    { phone_masked: { not: null } },
    { ip: { not: null } },
    { user_agent: { not: null } },
  ],
};

const EVENT_PII_CLEARED = {
  phone_masked: null,
  ip: null,
  user_agent: null,
} satisfies Prisma.customer_auth_eventUpdateManyMutationInput;
