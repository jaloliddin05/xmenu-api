import type { Job } from 'bullmq';
import { RefundProcessor } from './refund.processor';

function setup(payments: { provider: string }[]) {
  const order = {
    id: 'o1',
    number: 7,
    total: 1000,
    organization_id: 'org-1',
    payment_status: 'refund_pending',
    payments: payments.map((p, i) => ({
      id: `p${i}`,
      provider_payment_id: 'x',
      ...p,
    })),
  };
  const prisma = {
    customer_order: {
      findUnique: jest.fn(async () => order),
      update: jest.fn(async () => order),
    },
    order_payment: { update: jest.fn(async () => ({})) },
  };
  const ops = { alert: jest.fn(async () => undefined) };
  const guest = { notifyRefunded: jest.fn(async () => undefined) };
  const live = { changed: jest.fn(async (..._a: unknown[]) => undefined) };
  const configs = { getClick: jest.fn(async () => null) };
  const processor = new RefundProcessor(
    prisma as any,
    configs as any,
    ops as any,
    guest as any,
    live as any,
  );
  const run = () =>
    processor.process({ data: { orderId: 'o1' } } as Job<{ orderId: string }>);
  return { run, prisma, ops, guest, live };
}

describe('RefundProcessor and live events', () => {
  it('a finished refund (no manual Payme part) tells the screens about the new payment status', async () => {
    const s = setup([]);
    await s.run();
    expect(s.prisma.customer_order.update).toHaveBeenCalled();
    expect(s.live.changed).toHaveBeenCalledWith('o1');
    expect(s.guest.notifyRefunded).toHaveBeenCalledWith('o1');
  });

  it('a Payme order stays refund_pending: nothing changed, no event', async () => {
    const s = setup([{ provider: 'payme' }]);
    await s.run();
    expect(s.ops.alert).toHaveBeenCalled();
    expect(s.live.changed).not.toHaveBeenCalled();
  });
});
