import { PrismaPaymeStore } from './prisma-payme.store';

const tx = {
  id: 'ptx',
  orderId: 'o1',
  ourId: 'p1',
  state: 2,
  amountTiyin: 100000,
  createTime: 1,
  performTime: 2,
  cancelTime: 0,
  reason: null,
} as const;

function setup(orderStatus: string, paymentStatus = 'paid') {
  const inner = {
    $queryRaw: jest.fn(async () => []),
    order_payment: {
      findUniqueOrThrow: jest.fn(async () => ({
        id: 'p1',
        order_id: 'o1',
        provider_state: 2,
        amount: 1000,
        provider_create_time: 1,
        performed_at: new Date(2),
        cancelled_at: null,
        cancel_reason: null,
        provider_transaction_id: 'ptx',
      })),
      update: jest.fn(async ({ data }: any) => ({
        id: 'p1',
        order_id: 'o1',
        amount: 1000,
        provider_transaction_id: 'ptx',
        provider_create_time: 1,
        performed_at: new Date(2),
        ...data,
      })),
    },
    customer_order: {
      findUniqueOrThrow: jest.fn(async () => ({
        status: orderStatus,
        payment_status: paymentStatus,
      })),
      update: jest.fn(async () => ({})),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: any) => fn(inner)),
    customer_order: {
      findUnique: jest.fn(async () => ({ status: orderStatus })),
    },
  };
  const transitions = {
    transitionInTx: jest.fn(async () => ({
      order: { id: 'o1' },
      effects: [{ type: 'status_changed' }, { type: 'refund_manual' }],
    })),
    dispatchEffects: jest.fn(),
  };
  const live = { changed: jest.fn(async (..._a: unknown[]) => undefined) };
  const guest = {
    notifyRefunded: jest.fn(async (..._a: unknown[]) => undefined),
  };
  const store = new PrismaPaymeStore(
    prisma as any,
    transitions as any,
    'org-1',
    live as any,
    guest,
  );
  return { store, transitions, live, inner, guest };
}

describe('PrismaPaymeStore: Payme cancels a performed transaction (docs/PAYMENTS.md, 4.3)', () => {
  const refunded = expect.objectContaining({
    payment_status: 'refunded',
    refund_source: 'provider',
    refunded_at: new Date(1000),
    refund_provider_confirmed_at: new Date(1000),
  });

  it.each([
    'pending_acceptance',
    'accepted',
    'preparing',
    'ready',
    'on_the_way',
    'problem_at_door',
  ])(
    'an order still on its way (%s) is cancelled with payment_refunded, the branch chat hears it, no refund job',
    async (status) => {
      const s = setup(status);
      await s.store.cancelTx(tx as any, 5, 1000);
      expect(s.transitions.transitionInTx).toHaveBeenCalledWith(
        s.inner,
        expect.objectContaining({
          to: 'cancelled',
          actor: 'payment',
          reason: 'payment_refunded',
        }),
      );
      const [, effects] = s.transitions.dispatchEffects.mock.calls[0];
      expect(effects).toEqual([
        { type: 'status_changed' },
        { type: 'payment_refunded' },
      ]);
      expect(s.inner.customer_order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: refunded,
      });
      expect(s.live.changed).toHaveBeenCalledWith('o1');
      // the Mini App guest hears of the money (4.4)
      expect(s.guest.notifyRefunded).toHaveBeenCalledWith('o1');
    },
  );

  it('an order cancelled in Xmenu (refund waited for the cabinet): only the payment becomes refunded by the provider', async () => {
    const s = setup('cancelled');
    await s.store.cancelTx(tx as any, 5, 1000);
    expect(s.transitions.transitionInTx).not.toHaveBeenCalled();
    expect(s.transitions.dispatchEffects).not.toHaveBeenCalled();
    expect(s.inner.customer_order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: refunded,
    });
    expect(s.live.changed).toHaveBeenCalledWith('o1');
  });

  it.each(['completed', 'handed_to_external'])(
    'an order handed over (%s) since canRefund read it: -31007 under the lock, nothing written',
    async (status) => {
      const s = setup(status);
      await expect(s.store.cancelTx(tx as any, 5, 1000)).rejects.toMatchObject({
        code: -31007,
      });
      expect(s.inner.order_payment.update).not.toHaveBeenCalled();
      expect(s.inner.customer_order.update).not.toHaveBeenCalled();
      expect(s.guest.notifyRefunded).not.toHaveBeenCalled();
    },
  );

  it('a refund the venue marked returned by hand first: the manual fields stay, only the confirmation is written', async () => {
    const s = setup('cancelled', 'refunded');
    const answer = await s.store.cancelTx(tx as any, 5, 1000);
    expect(answer.state).toBe(-2);
    expect(s.inner.customer_order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { refund_provider_confirmed_at: new Date(1000) },
    });
    // the guest was told when the venue marked it
    expect(s.guest.notifyRefunded).not.toHaveBeenCalled();
  });

  it.each([
    ['completed', false],
    ['handed_to_external', false],
    ['cancelled', true],
    ['preparing', true],
    ['on_the_way', true],
    ['returned_to_restaurant', true],
  ])(
    'canRefund for an order in %s: %p (handed over answers -31007)',
    async (status, ok) => {
      await expect(setup(status).store.canRefund(tx as any)).resolves.toBe(ok);
    },
  );
});
