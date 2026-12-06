import { OrderRefundService, REFUND_MANUAL_NOTE } from './order-refund.service';

/** "Нужен возврат" and "the money was returned by hand" (docs/PAYMENTS.md, 4.5). */
function setup(order: Record<string, unknown> | null, updated = 1) {
  const tx = {
    customer_order: {
      findFirst: jest.fn(async () => order),
      updateMany: jest.fn(async (..._a: unknown[]) => ({ count: updated })),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    customer_order: { findMany: jest.fn(async (..._a: unknown[]) => []) },
  };
  const transitions = {
    recordInTx: jest.fn(async (..._a: unknown[]) => undefined),
  };
  const customer = { notifyRefunded: jest.fn(async () => undefined) };
  const live = { changed: jest.fn(async (..._a: unknown[]) => undefined) };
  const service = new OrderRefundService(
    prisma as any,
    transitions as any,
    customer as any,
    live as any,
  );
  return { service, tx, prisma, transitions, customer, live };
}

describe('OrderRefundService.markManual', () => {
  it('refund_manual → refunded by hand: who, when, the note; the journal, the screens and the guest hear it', async () => {
    const s = setup({ status: 'cancelled', payment_status: 'refund_manual' });
    await s.service.markManual('org', 'o1', 'staff-1', '  cash at the till ');
    expect(s.tx.customer_order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o1', organization_id: 'org' },
      }),
    );
    expect(s.tx.customer_order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', payment_status: 'refund_manual' },
      data: expect.objectContaining({
        payment_status: 'refunded',
        refund_source: 'manual',
        refunded_by_staff_id: 'staff-1',
        refund_note: 'cash at the till',
      }),
    });
    expect(s.transitions.recordInTx).toHaveBeenCalledWith(s.tx, {
      orderId: 'o1',
      status: 'cancelled',
      actor: 'restaurant',
      actorId: 'staff-1',
      note: `${REFUND_MANUAL_NOTE}: cash at the till`,
    });
    expect(s.live.changed).toHaveBeenCalledWith('o1');
    expect(s.customer.notifyRefunded).toHaveBeenCalledWith('o1');
  });

  it('another venue or no such order: 404', async () => {
    const s = setup(null);
    await expect(s.service.markManual('org', 'o1', 'u')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(s.tx.customer_order.updateMany).not.toHaveBeenCalled();
  });

  it('a refund that does not wait for a person: 409 with the payment status, nothing written', async () => {
    const s = setup({ status: 'cancelled', payment_status: 'refunded' }, 0);
    await expect(s.service.markManual('org', 'o1', 'u')).rejects.toMatchObject({
      code: 'refund_not_manual',
      details: { paymentStatus: 'refunded' },
    });
    expect(s.transitions.recordInTx).not.toHaveBeenCalled();
    expect(s.live.changed).not.toHaveBeenCalled();
  });

  it('the list is the venue’s refund_manual orders, oldest first', async () => {
    const s = setup(null);
    await expect(s.service.list('org')).resolves.toEqual({
      count: 0,
      items: [],
    });
    expect(s.prisma.customer_order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organization_id: 'org', payment_status: 'refund_manual' },
      }),
    );
  });
});
