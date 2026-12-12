import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { errorMessage } from 'src/infra/helper/error-text';
import {
  ORDER_HAS_PII,
  anonymizeGuests,
  clearOrderPii,
} from 'src/modules/customer/services/customer-anonymizer.service';
import { GuestMessageErasureQueue } from './guest-message-erasure.queue';
import {
  PUSH_SUBSCRIPTION_DEAD_FAILURES,
  retentionCutoffs,
} from './retention-cutoffs';

export const RETENTION_BATCH = 500;

export interface RetentionResult {
  orders: number;
  guests: number;
  staffAuthEvents: number;
  staffSessions: number;
  customerAuthEvents: number;
  customerSessions: number;
  smsMessages: number;
  applications: number;
  pushSubscriptions: number;
}

/**
 * Daily retention: anonymizes old orders and inactive guests, deletes old audit rows (staff and guests), expired
 * sessions, SMS delivery records, landing applications and dead push subscriptions. The bot messages of every order
 * it anonymizes are edited afterwards (GuestMessageErasureQueue).
 * In batches and idempotent: a repeated or interrupted run just finds less to do.
 */
@Injectable()
export class PrivacyRetentionService {
  private readonly logger = new Logger('PrivacyRetention');

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly erasure?: GuestMessageErasureQueue,
  ) {}

  async run(
    now = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<RetentionResult> {
    const cut = retentionCutoffs(now, env);
    const result: RetentionResult = {
      // Any status: an order that never reached a final status keeps no personal data past the period either
      orders: await this.inBatches(
        (take) =>
          this.prisma.customer_order.findMany({
            where: { created_at: { lt: cut.orders }, ...ORDER_HAS_PII },
            select: { id: true },
            take,
          }),
        async (ids) => {
          const count = await this.prisma.$transaction((tx) =>
            clearOrderPii(tx, ids),
          );
          await this.eraseMessages(ids);
          return { count };
        },
      ),
      // Neither a sign-in nor an order within the period: the guest is anonymized as on account deletion
      guests: await this.inBatches(
        (take) =>
          this.prisma.customer.findMany({
            where: inactiveGuest(cut.guests),
            select: { id: true },
            take,
          }),
        async (ids) => {
          const r = await this.prisma.$transaction(async (tx) => {
            // A guest who signed in or ordered since the batch was read stays
            const still = await tx.customer.findMany({
              where: { id: { in: ids }, ...inactiveGuest(cut.guests) },
              select: { id: true },
            });
            const left = still.map((c) => c.id);
            return {
              count: left.length,
              ...(await anonymizeGuests(tx, left, now)),
            };
          });
          await this.eraseMessages(r.orderIds);
          return { count: r.count };
        },
      ),
      staffAuthEvents: await this.inBatches(
        (take) =>
          this.prisma.staff_auth_event.findMany({
            where: { created_at: { lt: cut.staffAuthEvents } },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.staff_auth_event.deleteMany({
            where: { id: { in: ids } },
          }),
      ),
      staffSessions: await this.inBatches(
        (take) =>
          this.prisma.staff_session.findMany({
            where: { expires_at: { lt: cut.staffSessions } },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.staff_session.deleteMany({ where: { id: { in: ids } } }),
      ),
      customerAuthEvents: await this.inBatches(
        (take) =>
          this.prisma.customer_auth_event.findMany({
            where: { created_at: { lt: cut.customerAuthEvents } },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.customer_auth_event.deleteMany({
            where: { id: { in: ids } },
          }),
      ),
      customerSessions: await this.inBatches(
        (take) =>
          this.prisma.customer_session.findMany({
            where: { expires_at: { lt: cut.customerSessions } },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.customer_session.deleteMany({
            where: { id: { in: ids } },
          }),
      ),
      smsMessages: await this.inBatches(
        (take) =>
          this.prisma.sms_message.findMany({
            where: { created_at: { lt: cut.smsMessages } },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.sms_message.deleteMany({ where: { id: { in: ids } } }),
      ),
      applications: await this.inBatches(
        (take) =>
          this.prisma.application.findMany({
            where: { created_at: { lt: cut.applications } },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.application.deleteMany({ where: { id: { in: ids } } }),
      ),
      // A browser that keeps failing: too many failures in a row, or failing with no success for a month
      // (a subscription that never succeeded counts from its creation)
      pushSubscriptions: await this.inBatches(
        (take) =>
          this.prisma.staff_push_subscription.findMany({
            where: {
              OR: [
                { failure_count: { gte: PUSH_SUBSCRIPTION_DEAD_FAILURES } },
                {
                  failure_count: { gt: 0 },
                  OR: [
                    { last_success_at: { lt: cut.pushSubscriptions } },
                    {
                      last_success_at: null,
                      created_at: { lt: cut.pushSubscriptions },
                    },
                  ],
                },
              ],
            },
            select: { id: true },
            take,
          }),
        (ids) =>
          this.prisma.staff_push_subscription.deleteMany({
            where: { id: { in: ids } },
          }),
      ),
    };
    this.logger.log(
      `retention: orders anonymized=${result.orders} guests anonymized=${result.guests} staff_auth_event deleted=${result.staffAuthEvents} ` +
        `staff_session deleted=${result.staffSessions} customer_auth_event deleted=${result.customerAuthEvents} ` +
        `customer_session deleted=${result.customerSessions} sms_message deleted=${result.smsMessages} ` +
        `application deleted=${result.applications} ` +
        `push_subscription deleted=${result.pushSubscriptions}`,
    );
    return result;
  }

  /** Best effort: the rows are already anonymized, a queue that is down must not stop the rest of the run. */
  private async eraseMessages(orderIds: string[]): Promise<void> {
    if (!this.erasure || orderIds.length === 0) return;
    await this.erasure
      .enqueue(orderIds)
      .catch((e: unknown) =>
        this.logger.warn(
          `bot messages of ${orderIds.length} orders not queued for editing: ${errorMessage(e)}`,
        ),
      );
  }

  /** Repeats find + act until a batch comes back short; returns how many rows were handled. */
  private async inBatches<I extends string | bigint>(
    find: (take: number) => Promise<{ id: I }[]>,
    act: (ids: I[]) => Promise<{ count: number }>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await find(RETENTION_BATCH);
      if (rows.length === 0) break;
      const { count } = await act(rows.map((r) => r.id));
      total += count;
      if (rows.length < RETENTION_BATCH) break;
    }
    return total;
  }
}

/** A live guest with no sign-in (or, never signed in, no creation) and no order since the cutoff. */
function inactiveGuest(cutoff: Date): Prisma.customerWhereInput {
  return {
    deleted_at: null,
    OR: [
      { last_login_at: { lt: cutoff } },
      { last_login_at: null, created_at: { lt: cutoff } },
    ],
    orders: { none: { created_at: { gte: cutoff } } },
  };
}
