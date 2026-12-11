import { Prisma } from '@prisma/client';
import {
  PrivacyRetentionService,
  RETENTION_BATCH,
} from './privacy-retention.service';

const now = new Date('2026-11-22T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

type Where = { id?: { in: unknown[] }; customer_id?: { in: unknown[] } };

/** `rows(n)` returns n ids for the first call and then nothing, like a table that was cleaned. */
function table(counts: number[]) {
  const queue = [...counts];
  return {
    findMany: jest.fn(async () =>
      Array.from({ length: queue.shift() ?? 0 }, (_, i) => ({ id: `id${i}` })),
    ),
    // By id (retention) or by customer_id (anonymizeGuests: one row per guest here)
    deleteMany: jest.fn(async (a: { where: Where }) => ({
      count: (a.where.id ?? a.where.customer_id)?.in.length ?? 0,
    })),
    updateMany: jest.fn(async (a: { where: Where }) => ({
      count: (a.where.id ?? a.where.customer_id)?.in.length ?? 0,
    })),
  };
}

function setup(
  c: Partial<Record<string, number[]>> = {},
  opts: { erasure?: { enqueue: jest.Mock } } = {},
) {
  const guests = table(c.guests ?? []);
  const prisma = {
    // clearOrderPii and anonymizeGuests run in a transaction on the same tables
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    $executeRaw: jest.fn(async () => 0),
    pos_order: { updateMany: jest.fn(async () => ({ count: 0 })) },
    customer: {
      ...guests,
      // the re-check inside the transaction keeps the whole batch
      findMany: jest.fn(async (a: { where: { id?: { in: string[] } } }) =>
        a.where.id ? a.where.id.in.map((id) => ({ id })) : guests.findMany(),
      ),
    },
    customer_address: { deleteMany: jest.fn(async () => ({ count: 1 })) },
    customer_order: {
      ...table(c.orders ?? []),
      findMany: jest.fn(),
    },
    staff_auth_event: table(c.events ?? []),
    staff_session: table(c.sessions ?? []),
    customer_auth_event: table(c.guestEvents ?? []),
    customer_session: table(c.guestSessions ?? []),
    sms_message: table(c.smsMessages ?? []),
    application: table(c.applications ?? []),
    staff_push_subscription: table(c.pushSubscriptions ?? []),
  };
  // Retention reads orders by age; anonymizeGuests reads a guest's orders by customer_id (one order each here)
  const orderBatches = table(c.orders ?? []);
  prisma.customer_order.findMany.mockImplementation(
    async (a: { where: { customer_id?: { in: string[] } } }) =>
      a.where.customer_id
        ? a.where.customer_id.in.map((id) => ({ id: `order-of-${id}` }))
        : orderBatches.findMany(),
  );
  return {
    prisma,
    service: new PrivacyRetentionService(
      prisma as never,
      opts.erasure as never,
    ),
  };
}

describe('PrivacyRetentionService.run', () => {
  it('anonymizes old orders in any status that still hold personal data', async () => {
    const { prisma, service } = setup({ orders: [2] });
    const r = await service.run(now, { ORDER_PII_RETENTION_DAYS: '30' });

    expect(r.orders).toBe(2);
    const where = (
      prisma.customer_order.findMany.mock.calls[0] as unknown as [
        {
          where: {
            created_at: { lt: Date };
            status?: unknown;
            OR: unknown[];
          };
        },
      ]
    )[0].where;
    expect(where.created_at.lt.getTime()).toBe(now.getTime() - 30 * DAY);
    // An unfinished order keeps no personal data past the period either
    expect(where.status).toBeUndefined();
    expect(where.OR).toHaveLength(7);
    // cancel_reason, the journal and the iiko address go with it (clearOrderPii)
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(prisma.pos_order.updateMany).toHaveBeenCalledTimes(1);
    expect(
      (
        prisma.customer_order.updateMany.mock.calls[0] as unknown as [
          { data: { address_snapshot: unknown; phone: null } },
        ]
      )[0].data,
    ).toMatchObject({ phone: null, address_snapshot: Prisma.DbNull });
  });

  it('anonymizes guests with no sign-in and no order within the order period', async () => {
    const { prisma, service } = setup({ guests: [2] });
    const r = await service.run(now, { ORDER_PII_RETENTION_DAYS: '30' });

    expect(r.guests).toBe(2);
    const cutoff = new Date(now.getTime() - 30 * DAY);
    expect(
      (prisma.customer.findMany.mock.calls[0] as unknown[])[0],
    ).toMatchObject({
      where: {
        deleted_at: null,
        OR: [
          { last_login_at: { lt: cutoff } },
          { last_login_at: null, created_at: { lt: cutoff } },
        ],
        orders: { none: { created_at: { gte: cutoff } } },
      },
    });
    const update = (
      prisma.customer.updateMany.mock.calls[0] as unknown as [
        { where: unknown; data: Record<string, unknown> },
      ]
    )[0];
    expect(update.where).toEqual({ id: { in: ['id0', 'id1'] } });
    expect(update.data).toMatchObject({ phone: null, name: null });
    expect(update.data.deleted_at).toEqual(now);
    expect(prisma.customer_address.deleteMany).toHaveBeenCalledWith({
      where: { customer_id: { in: ['id0', 'id1'] } },
    });
  });

  it('queues the bot messages of every order it anonymized for editing', async () => {
    const erasure = { enqueue: jest.fn(async () => 1) };
    const { service } = setup({ orders: [2], guests: [1] }, { erasure });
    await service.run(now, {});
    expect(erasure.enqueue).toHaveBeenCalledWith(['id0', 'id1']);
    expect(erasure.enqueue).toHaveBeenCalledWith(['order-of-id0']);
  });

  it('a queue that is down does not stop the run', async () => {
    const erasure = {
      enqueue: jest.fn(async () => {
        throw new Error('redis down');
      }),
    };
    const { service } = setup({ orders: [1], events: [2] }, { erasure });
    const r = await service.run(now, {});
    expect(r).toMatchObject({ orders: 1, staffAuthEvents: 2 });
  });

  it('deletes old audit rows, expired sessions and old applications with the fixed boundaries', async () => {
    const { prisma, service } = setup({
      events: [3],
      sessions: [1],
      applications: [4],
    });
    const r = await service.run(now, {});
    expect(r).toMatchObject({
      staffAuthEvents: 3,
      staffSessions: 1,
      applications: 4,
    });
    const lt = (t: { findMany: jest.Mock }, field: string) =>
      (
        t.findMany.mock.calls[0][0] as { where: Record<string, { lt: Date }> }
      ).where[field].lt.getTime();
    expect(lt(prisma.staff_auth_event, 'created_at')).toBe(
      now.getTime() - 90 * DAY,
    );
    expect(lt(prisma.staff_session, 'expires_at')).toBe(
      now.getTime() - 7 * DAY,
    );
    expect(lt(prisma.application, 'created_at')).toBe(
      now.getTime() - 365 * DAY,
    );
  });

  it('deletes the guest sign-in log after 90 days and guest sessions 7 days after they expired', async () => {
    const { prisma, service } = setup({ guestEvents: [2], guestSessions: [5] });
    const r = await service.run(now, {});
    expect(r).toMatchObject({ customerAuthEvents: 2, customerSessions: 5 });
    const lt = (t: { findMany: jest.Mock }, field: string) =>
      (
        t.findMany.mock.calls[0][0] as { where: Record<string, { lt: Date }> }
      ).where[field].lt.getTime();
    expect(lt(prisma.customer_auth_event, 'created_at')).toBe(
      now.getTime() - 90 * DAY,
    );
    expect(lt(prisma.customer_session, 'expires_at')).toBe(
      now.getTime() - 7 * DAY,
    );
    expect(prisma.customer_session.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['id0', 'id1', 'id2', 'id3', 'id4'] } },
    });
  });

  it('deletes SMS delivery records after 90 days', async () => {
    const { prisma, service } = setup({ smsMessages: [4] });
    const r = await service.run(now, {});
    expect(r.smsMessages).toBe(4);
    expect(
      (
        prisma.sms_message.findMany.mock.calls[0] as unknown as [
          { where: { created_at: { lt: Date } } },
        ]
      )[0].where.created_at.lt.getTime(),
    ).toBe(now.getTime() - 90 * DAY);
    expect(prisma.sms_message.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['id0', 'id1', 'id2', 'id3'] } },
    });
  });

  it('deletes dead push subscriptions: 10 failures, or failing for over 30 days without a success', async () => {
    const { prisma, service } = setup({ pushSubscriptions: [3] });
    const r = await service.run(now, {});
    expect(r.pushSubscriptions).toBe(3);
    const cutoff = new Date(now.getTime() - 30 * DAY);
    expect(
      (prisma.staff_push_subscription.findMany.mock.calls[0] as unknown[])[0],
    ).toMatchObject({
      where: {
        OR: [
          { failure_count: { gte: 10 } },
          {
            failure_count: { gt: 0 },
            OR: [
              { last_success_at: { lt: cutoff } },
              { last_success_at: null, created_at: { lt: cutoff } },
            ],
          },
        ],
      },
    });
    expect(prisma.staff_push_subscription.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['id0', 'id1', 'id2'] } },
    });
  });

  it('works in batches until a batch comes back short', async () => {
    const { prisma, service } = setup({
      events: [RETENTION_BATCH, RETENTION_BATCH, 7],
    });
    const r = await service.run(now, {});
    expect(r.staffAuthEvents).toBe(RETENTION_BATCH * 2 + 7);
    expect(prisma.staff_auth_event.findMany).toHaveBeenCalledTimes(3);
    expect(prisma.staff_auth_event.deleteMany).toHaveBeenCalledTimes(3);
  });

  it('a second run on cleaned tables changes nothing', async () => {
    const { prisma, service } = setup();
    const r = await service.run(now, {});
    expect(r).toEqual({
      orders: 0,
      guests: 0,
      staffAuthEvents: 0,
      staffSessions: 0,
      customerAuthEvents: 0,
      customerSessions: 0,
      smsMessages: 0,
      applications: 0,
      pushSubscriptions: 0,
    });
    expect(prisma.customer_order.updateMany).not.toHaveBeenCalled();
    expect(prisma.staff_auth_event.deleteMany).not.toHaveBeenCalled();
  });

  it('logs one summary line', async () => {
    const { service } = setup({ orders: [1] });
    const log = jest
      .spyOn(
        (service as never as { logger: { log: () => void } }).logger,
        'log',
      )
      .mockImplementation(() => undefined);
    await service.run(now, {});
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toEqual([
      expect.stringContaining('orders anonymized=1'),
    ]);
    expect(log.mock.calls[0][0]).toContain('guests anonymized=0');
    expect(log.mock.calls[0][0]).toContain('push_subscription deleted=0');
    expect(log.mock.calls[0][0]).toContain('customer_session deleted=0');
    expect(log.mock.calls[0][0]).toContain('sms_message deleted=0');
  });
});
