import {
  OrderTransitionService,
  refundOnCancel,
  refundOnReturn,
  settledWith,
} from './order-transition.service';

/**
 * Money in the order transitions (docs/PAYMENTS.md): how a cash order was settled on completed, what a cancel
 * does with a paid order, and the open Payme transaction closed on a new payment attempt (F1).
 */
function setup(order: Record<string, unknown>, queuesEnabled = true) {
  const row: Record<string, any> = {
    id: 'o1',
    organization_id: 'org',
    branch_id: 'b1',
    status: 'ready',
    fulfillment: 'pickup',
    version: 0,
    courier_id: null,
    payment_status: 'not_required',
    payment_method: 'cash',
    placed_at: new Date(),
    ...order,
  };
  let written: Record<string, any> = {};
  const tx = {
    customer_order: {
      findUnique: jest.fn(async () => ({ ...row })),
      findUniqueOrThrow: jest.fn(async () => ({ ...row, ...written })),
      updateMany: jest.fn(async ({ data }: any) => {
        written = data;
        return { count: 1 };
      }),
    },
    order_status_event: { create: jest.fn(async () => undefined) },
    order_payment: { updateMany: jest.fn(async () => ({ count: 1 })) },
    pos_order: {
      updateMany: jest.fn(async () => ({ count: 0 })),
      count: jest.fn(async () => 0),
    },
  };
  const service = new OrderTransitionService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { enabled: queuesEnabled } as any,
    {} as any,
    {} as any,
  );
  return { service, tx, data: () => written };
}

describe('settled_with on completed (docs/PAYMENTS.md, section 5)', () => {
  it('the operator must say how a cash order was paid', () => {
    expect(() =>
      settledWith({ payment_method: 'cash' }, { actor: 'restaurant' }, null),
    ).toThrow(expect.objectContaining({ code: 'settled_with_required' }));
    expect(
      settledWith(
        { payment_method: 'cash' },
        { actor: 'restaurant', settledWith: 'card' },
        null,
      ),
    ).toBe('card');
  });

  it("the courier's mark at the door is it; the POS gives unknown; online orders get nothing", () => {
    expect(
      settledWith({ payment_method: 'cash' }, { actor: 'courier' }, 'card'),
    ).toBe('card');
    expect(
      settledWith({ payment_method: 'card' }, { actor: 'courier' }, 'cash'),
    ).toBe('cash');
    expect(
      settledWith({ payment_method: 'cash' }, { actor: 'pos' }, null),
    ).toBe('unknown');
    expect(
      settledWith({ payment_method: 'click' }, { actor: 'restaurant' }, null),
    ).toBeNull();
  });

  it('a pickup handed over by the operator without it: 400, nothing written', async () => {
    const s = setup({});
    await expect(
      s.service.transitionInTx(s.tx as any, {
        orderId: 'o1',
        to: 'completed',
        actor: 'restaurant',
      }),
    ).rejects.toMatchObject({ code: 'settled_with_required' });
    expect(s.tx.customer_order.updateMany).not.toHaveBeenCalled();
  });

  it('with it: written with the completion', async () => {
    const s = setup({});
    await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'completed',
      actor: 'restaurant',
      settledWith: 'cash',
    });
    expect(s.data()).toMatchObject({
      status: 'completed',
      settled_with: 'cash',
    });
  });
});

describe('cancelling a paid order (docs/PAYMENTS.md, 4.1)', () => {
  it.each([
    // before accepting: always a refund, refund: false is ignored
    ['click', 'pending_acceptance', 'restaurant', false, 'provider'],
    ['payme', 'pending_acceptance', 'system', undefined, 'manual'],
    // after accepting: the restaurant chooses
    ['click', 'accepted', 'restaurant', undefined, 'provider'],
    ['click', 'ready', 'restaurant', false, 'none'],
    ['payme', 'preparing', 'restaurant', true, 'manual'],
    ['payme', 'preparing', 'restaurant', false, 'none'],
    // Payme cancelled the payment itself: the money is back
    ['payme', 'preparing', 'payment', undefined, 'none'],
  ] as const)(
    '%s, from %s by %s, refund %p → %s',
    (method, from, actor, refund, expected) => {
      expect(
        refundOnCancel({ payment_method: method }, from, { actor, refund }),
      ).toBe(expected);
    },
  );

  it('Payme: refund_manual (payme_cabinet) at once, the venue is alerted, no refund job', async () => {
    const s = setup({
      status: 'accepted',
      payment_status: 'paid',
      payment_method: 'payme',
    });
    const r = await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'cancelled',
      actor: 'restaurant',
      reason: 'out_of_stock',
    });
    expect(s.data()).toMatchObject({
      payment_status: 'refund_manual',
      refund_manual_reason: 'payme_cabinet',
    });
    expect(r.effects.map((e) => e.type)).toContain('refund_manual');
    expect(r.effects.map((e) => e.type)).not.toContain('refund');
  });

  it('Click: refund_pending and the refund job', async () => {
    const s = setup({
      status: 'pending_acceptance',
      payment_status: 'paid',
      payment_method: 'click',
    });
    const r = await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'cancelled',
      actor: 'system',
    });
    expect(s.data()).toMatchObject({
      payment_status: 'refund_pending',
      refund_requested_at: expect.any(Date),
      refund_requeued_at: null,
    });
    expect(r.effects.map((e) => e.type)).toContain('refund');
  });

  it('Click without queues (ORDER_QUEUES=off): nothing would run the refund, a person returns it at once', async () => {
    const s = setup(
      {
        status: 'pending_acceptance',
        payment_status: 'paid',
        payment_method: 'click',
      },
      false,
    );
    const r = await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'cancelled',
      actor: 'system',
    });
    expect(s.data()).toMatchObject({
      payment_status: 'refund_manual',
      refund_manual_reason: 'retries_exhausted',
    });
    expect(r.effects.map((e) => e.type)).toContain('refund_manual');
    expect(r.effects.map((e) => e.type)).not.toContain('refund');
  });

  it('refund: false after accepting keeps the payment paid', async () => {
    const s = setup({
      status: 'ready',
      payment_status: 'paid',
      payment_method: 'click',
    });
    const r = await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'cancelled',
      actor: 'restaurant',
      reason: 'guest_left',
      refund: false,
    });
    expect(s.data()).not.toHaveProperty('payment_status');
    expect(r.effects.map((e) => e.type)).not.toContain('refund');
  });
});

describe('a paid order returned to the restaurant (docs/PAYMENTS.md, 4.1)', () => {
  it.each([
    ['click', undefined, 'none'],
    ['click', false, 'none'],
    ['click', true, 'provider'],
    ['payme', true, 'manual'],
  ] as const)('%s, refund %p → %s', (method, refund, expected) => {
    expect(refundOnReturn({ payment_method: method }, { refund })).toBe(
      expected,
    );
  });

  const atDoor = (method: string) =>
    setup({
      status: 'problem_at_door',
      fulfillment: 'delivery',
      payment_status: 'paid',
      payment_method: method,
    });

  it('by default the payment stays paid, no refund job', async () => {
    const s = atDoor('click');
    const r = await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'returned_to_restaurant',
      actor: 'restaurant',
      reason: 'no answer',
    });
    expect(s.data()).not.toHaveProperty('payment_status');
    expect(r.effects.map((e) => e.type)).not.toContain('refund');
  });

  it('refund: true goes the way of a cancel: Click refund_pending and the job, Payme refund_manual', async () => {
    const click = atDoor('click');
    const r = await click.service.transitionInTx(click.tx as any, {
      orderId: 'o1',
      to: 'returned_to_restaurant',
      actor: 'restaurant',
      reason: 'refused',
      refund: true,
    });
    expect(click.data().payment_status).toBe('refund_pending');
    expect(r.effects.map((e) => e.type)).toContain('refund');
    // the reason goes to the history
    expect(click.tx.order_status_event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ note: 'refused' }),
    });

    const payme = atDoor('payme');
    await payme.service.transitionInTx(payme.tx as any, {
      orderId: 'o1',
      to: 'returned_to_restaurant',
      actor: 'restaurant',
      reason: 'refused',
      refund: true,
    });
    expect(payme.data()).toMatchObject({
      payment_status: 'refund_manual',
      refund_manual_reason: 'payme_cabinet',
    });
  });
});

describe('a new payment attempt (docs/PAYMENTS.md, F1)', () => {
  it('closes the open Payme transaction of the last attempt as timed out (state -1, reason 4)', async () => {
    const s = setup({
      status: 'payment_failed',
      payment_status: 'failed',
      payment_method: 'payme',
    });
    await s.service.transitionInTx(s.tx as any, {
      orderId: 'o1',
      to: 'awaiting_payment',
      actor: 'customer',
    });
    expect(s.tx.order_payment.updateMany).toHaveBeenCalledWith({
      where: { order_id: 'o1', provider: 'payme', provider_state: 1 },
      data: expect.objectContaining({
        provider_state: -1,
        status: 'cancelled',
        cancel_reason: 4,
      }),
    });
  });
});
