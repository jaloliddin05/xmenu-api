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

function setup(orderStatus: string) {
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
      findUniqueOrThrow: jest.fn(async () => ({ status: orderStatus })),
      update: jest.fn(async () => ({})),
    },
  };
  const prisma = { $transaction: jest.fn(async (fn: any) => fn(inner)) };
  const transitions = {
    transitionInTx: jest.fn(async () => ({
      order: { id: 'o1' },
      effects: [],
    })),
    dispatchEffects: jest.fn(),
  };
  const live = { changed: jest.fn(async (..._a: unknown[]) => undefined) };
  const store = new PrismaPaymeStore(
    prisma as any,
    transitions as any,
    'org-1',
    live as any,
  );
  return { store, transitions, live, inner };
}

describe('PrismaPaymeStore.cancelTx and live events', () => {
  it('a refund of an order that is already being prepared changes only payment_status: the screens still hear it', async () => {
    const s = setup('preparing');
    await s.store.cancelTx(tx as any, 5, 1000);
    expect(s.transitions.transitionInTx).not.toHaveBeenCalled();
    expect(s.inner.customer_order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { payment_status: 'refunded' },
    });
    expect(s.live.changed).toHaveBeenCalledWith('o1');
  });

  it('a refund that also cancels the order publishes once more after the commit (payment_status was set after the transition)', async () => {
    const s = setup('pending_acceptance');
    await s.store.cancelTx(tx as any, 5, 1000);
    expect(s.transitions.dispatchEffects).toHaveBeenCalledTimes(1);
    expect(s.live.changed).toHaveBeenCalledWith('o1');
  });
});
