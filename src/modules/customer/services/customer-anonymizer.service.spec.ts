import { Prisma } from '@prisma/client';
import { AppException } from 'src/infra/errors/app-exception';
import {
  PAYMENT_EXPIRED_REASON,
  SYSTEM_CANCEL_REASONS,
} from 'src/modules/order/domain/order-state-machine';
import { REFUND_MANUAL_NOTE } from 'src/modules/order/services/order-refund.service';
import { POS_OVERRIDE_NOTE } from 'src/modules/order/services/order-transition.service';
import {
  CustomerAnonymizerService,
  ORDER_HAS_PII,
  ORDER_PII_CLEARED,
  POS_OVERRIDE_NOTE_CODE,
  REFUND_MANUAL_NOTE_CODE,
  clearOrderPii,
} from './customer-anonymizer.service';

/** The SQL text of a tagged $executeRaw call (strings, ...values) with its parameters flattened. */
const sqlOf = (call: unknown[]) => {
  const q = Prisma.sql(
    call[0] as TemplateStringsArray,
    ...(call.slice(1) as Prisma.Sql[]),
  );
  return { text: q.sql.replace(/\s+/g, ' '), values: q.values };
};

function setup(opts: { found?: boolean; active?: number } = {}) {
  const tx = {
    $queryRaw: jest.fn(async () =>
      opts.found === false ? [] : [{ id: 'c1' }],
    ),
    $executeRaw: jest.fn(async () => 1),
    customer: { updateMany: jest.fn(async () => ({ count: 1 })) },
    customer_order: {
      count: jest.fn(async (args: { where: { status?: unknown } }) =>
        args.where.status ? (opts.active ?? 0) : 3,
      ),
      findMany: jest.fn(async () => [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }]),
      updateMany: jest.fn(async () => ({ count: 3 })),
    },
    pos_order: { updateMany: jest.fn(async () => ({ count: 1 })) },
    customer_address: {
      count: jest.fn(async () => 2),
      deleteMany: jest.fn(async () => ({ count: 2 })),
    },
    customer_session: {
      count: jest.fn(async () => 4),
      findMany: jest.fn(async () => [
        { family_id: 'fam-1' },
        { family_id: 'fam-2' },
      ]),
      deleteMany: jest.fn(async () => ({ count: 4 })),
    },
    customer_auth_event: {
      count: jest.fn(async () => 5),
      updateMany: jest.fn(async () => ({ count: 5 })),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  };
  return { tx, service: new CustomerAnonymizerService(prisma as never) };
}

describe('CustomerAnonymizerService.deleteGuest', () => {
  it('nulls the guest, removes addresses and sessions, anonymizes orders and events', async () => {
    const { tx, service } = setup();
    const r = await service.deleteGuest('t1', 'c1');

    expect(r).toEqual({
      customerId: 'c1',
      dryRun: false,
      addresses: 2,
      sessions: 4,
      authEvents: 5,
      orders: 3,
      sids: ['fam-1', 'fam-2'],
      orderIds: ['o1', 'o2', 'o3'],
    });
    const data = (
      tx.customer.updateMany.mock.calls[0] as unknown as [
        { where: unknown; data: Record<string, unknown> },
      ]
    )[0];
    expect(data.where).toEqual({ id: { in: ['c1'] } });
    expect(data.data).toMatchObject({
      phone: null,
      name: null,
      telegram_id: null,
      language: null,
      telegram_unreachable_at: null,
      telegram_unreachable_reason: null,
    });
    expect(data.data.deleted_at).toBeInstanceOf(Date);
    expect(tx.customer_address.deleteMany).toHaveBeenCalledWith({
      where: { customer_id: { in: ['c1'] } },
    });
    expect(tx.customer_session.deleteMany).toHaveBeenCalledWith({
      where: { customer_id: { in: ['c1'] } },
    });
    expect(tx.customer_order.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['o1', 'o2', 'o3'] } },
      data: ORDER_PII_CLEARED,
    });
  });

  it('collects the logins that may still have a live access token before the sessions are deleted', async () => {
    const { tx, service } = setup();
    await service.deleteGuest('t1', 'c1');
    const args = (
      tx.customer_session.findMany.mock.calls[0] as unknown as [
        { where: { expires_at: { gt: Date } }; distinct: string[] },
      ]
    )[0];
    expect(args.distinct).toEqual(['family_id']);
    expect(args.where.expires_at.gt).toBeInstanceOf(Date);
    expect(
      tx.customer_session.findMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.customer_session.deleteMany.mock.invocationCallOrder[0]);
  });

  it('refuses with has_active_orders while an order is unfinished and writes nothing', async () => {
    const { tx, service } = setup({ active: 2 });
    const err = await service.deleteGuest('t1', 'c1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).code).toBe('has_active_orders');
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
    expect(tx.customer_order.updateMany).not.toHaveBeenCalled();
    expect(tx.customer_address.deleteMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('a missing or already deleted guest is not_found', async () => {
    const { service } = setup({ found: false });
    const err = await service.deleteGuest('t1', 'c1').catch((e: unknown) => e);
    expect((err as AppException).code).toBe('not_found');
  });

  it('a dry run reports the counts and writes nothing', async () => {
    const { tx, service } = setup();
    const r = await service.deleteGuest('t1', 'c1', { dryRun: true });
    expect(r).toMatchObject({
      dryRun: true,
      addresses: 2,
      sessions: 4,
      authEvents: 5,
      orders: 3,
      sids: [],
      orderIds: [],
    });
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
    expect(tx.customer_order.updateMany).not.toHaveBeenCalled();
    expect(tx.customer_address.deleteMany).not.toHaveBeenCalled();
    expect(tx.customer_session.deleteMany).not.toHaveBeenCalled();
    expect(tx.customer_auth_event.updateMany).not.toHaveBeenCalled();
    expect(tx.pos_order.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('only orders that still hold personal data are anonymized (a second run finds nothing)', async () => {
    const { tx, service } = setup();
    tx.customer_order.findMany.mockResolvedValueOnce([]);
    const r = await service.deleteGuest('t1', 'c1');
    expect(r.orders).toBe(0);
    expect(r.orderIds).toEqual([]);
    expect(tx.customer_order.updateMany).not.toHaveBeenCalled();
    const where = (
      tx.customer_order.findMany.mock.calls[0] as unknown as [
        { where: { OR: unknown[] } },
      ]
    )[0].where;
    expect(where.OR).toEqual(ORDER_HAS_PII.OR);
  });
});

describe('order columns with personal data', () => {
  it('ORDER_PII_CLEARED nulls every personal column and nothing that reports use', () => {
    expect(Object.keys(ORDER_PII_CLEARED).sort()).toEqual([
      'address_snapshot',
      'comment',
      'door_problem_reason',
      'guest_telegram_bot_id',
      'guest_telegram_id',
      'phone',
      'refund_note',
    ]);
    expect(ORDER_PII_CLEARED.address_snapshot).toBe(Prisma.DbNull);
  });

  it.each([
    'phone',
    'comment',
    'address_snapshot',
    'guest_telegram_id',
    'guest_telegram_bot_id',
    'door_problem_reason',
    'refund_note',
  ])('an order with %s set still counts as holding personal data', (col) => {
    const cols = (ORDER_HAS_PII.OR as Record<string, unknown>[]).map(
      (c) => Object.keys(c)[0],
    );
    expect(cols).toContain(col);
  });

  it('the note codes match the constants of the order services', () => {
    expect(REFUND_MANUAL_NOTE_CODE).toBe(REFUND_MANUAL_NOTE);
    expect(POS_OVERRIDE_NOTE_CODE).toBe(POS_OVERRIDE_NOTE);
    expect(SYSTEM_CANCEL_REASONS).toContain(PAYMENT_EXPIRED_REASON);
  });
});

describe('clearOrderPii', () => {
  function tx() {
    return {
      $executeRaw: jest.fn(async () => 1),
      pos_order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      customer_order: { updateMany: jest.fn(async () => ({ count: 2 })) },
    };
  }

  it('does nothing without orders', async () => {
    const t = tx();
    expect(await clearOrderPii(t as never, [])).toBe(0);
    expect(t.$executeRaw).not.toHaveBeenCalled();
    expect(t.customer_order.updateMany).not.toHaveBeenCalled();
  });

  it('nulls the columns of ORDER_PII_CLEARED (door_problem_reason, refund_note and the rest)', async () => {
    const t = tx();
    expect(await clearOrderPii(t as never, ['o1', 'o2'])).toBe(2);
    expect(t.customer_order.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['o1', 'o2'] } },
      data: ORDER_PII_CLEARED,
    });
  });

  it('nulls the iiko street and house of the orders', async () => {
    const t = tx();
    await clearOrderPii(t as never, ['o1']);
    expect(t.pos_order.updateMany).toHaveBeenCalledWith({
      where: {
        order_id: { in: ['o1'] },
        OR: [{ street_id: { not: null } }, { house: { not: null } }],
      },
      data: { street_id: null, house: null },
    });
  });

  it('nulls a free-text cancel_reason and keeps the platform codes', async () => {
    const t = tx();
    await clearOrderPii(t as never, ['o1']);
    const { text, values } = sqlOf(t.$executeRaw.mock.calls[1]);
    expect(text).toContain(
      'UPDATE "customer_order" SET "cancel_reason" = NULL',
    );
    expect(text).toContain('"cancel_reason" NOT IN');
    expect(values).toEqual(['o1', ...SYSTEM_CANCEL_REASONS]);
  });

  it('nulls the journal copy of a restaurant reason and cuts the text off a manual refund note', async () => {
    const t = tx();
    await clearOrderPii(t as never, ['o1']);
    const { text, values } = sqlOf(t.$executeRaw.mock.calls[0]);
    expect(text).toContain('UPDATE "order_status_event"');
    expect(text).toContain(
      `"actor"::text = 'restaurant' AND "to_status"::text IN ('cancelled', 'returned_to_restaurant')`,
    );
    // CASE: `refund_manual_done: <text>` -> `refund_manual_done`, else NULL
    expect(values.slice(0, 2)).toEqual([
      'refund_manual_done:%',
      'refund_manual_done',
    ]);
    expect(values).toContain('o1');
    // The codes a restaurant event keeps
    expect(values).toEqual(
      expect.arrayContaining([...SYSTEM_CANCEL_REASONS, 'pos_override']),
    );
  });
});
