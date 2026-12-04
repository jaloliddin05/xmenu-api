import type { Job } from 'bullmq';
import { RefundProcessor } from './refund.processor';
import { clickPaymentStatus, clickReversePayment } from './click-api';
import { REFUND_ATTEMPTS } from 'src/modules/order/queue/order-queue.service';

jest.mock('./click-api', () => ({
  clickPaymentStatus: jest.fn(),
  clickReversePayment: jest.fn(),
}));
const status = clickPaymentStatus as jest.Mock;
const reversal = clickReversePayment as jest.Mock;

const NOW = new Date('2026-12-10T10:00:00+05:00');
const CFG = {
  merchantId: 'm',
  serviceId: 's',
  merchantUserId: 'u',
  secretKey: 'k',
};
const ok = (body: object = {}) => ({
  httpStatus: 200,
  body: { error_code: 0, ...body },
});

class TestProcessor extends RefundProcessor {
  protected now() {
    return NOW;
  }
}

function setup(
  payments: Record<string, unknown>[] = [{ provider: 'click' }],
  opts: { cfg?: object | null; paymentStatus?: string } = {},
) {
  const order = {
    id: 'o1',
    organization_id: 'org-1',
    payment_status: opts.paymentStatus ?? 'refund_pending',
    payments: payments.map((p, i) => ({
      id: `p${i}`,
      provider_payment_id: 'pd-1',
      performed_at: new Date('2026-12-05T10:00:00+05:00'),
      created_at: new Date('2026-12-05T10:00:00+05:00'),
      ...p,
    })),
  };
  const prisma = {
    customer_order: {
      findUnique: jest.fn(async () => order),
      updateMany: jest.fn(async (..._a: unknown[]) => ({ count: 1 })),
    },
    order_payment: { update: jest.fn(async (..._a: unknown[]) => ({})) },
  };
  const alerts = { refundManual: jest.fn(async (..._a: unknown[]) => {}) };
  const guest = { notifyRefunded: jest.fn(async () => undefined) };
  const live = { changed: jest.fn(async (..._a: unknown[]) => undefined) };
  const configs = {
    getClick: jest.fn(async () => (opts.cfg === undefined ? CFG : opts.cfg)),
  };
  const processor = new TestProcessor(
    prisma as any,
    configs as any,
    alerts as any,
    guest as any,
    live as any,
  );
  const run = (attemptsMade = 0, name = 'refund', data: object = {}) =>
    processor.process({
      name,
      data: { orderId: 'o1', ...data },
      attemptsMade,
      opts: { attempts: REFUND_ATTEMPTS },
    } as unknown as Job<{ orderId: string }>);
  const savedOrder = () =>
    (prisma.customer_order.updateMany.mock.calls[0] as any)?.[0];
  return { run, prisma, alerts, guest, live, savedOrder };
}

describe('RefundProcessor: Click (docs/PAYMENTS.md, 4.2)', () => {
  beforeEach(() => {
    status.mockReset();
    reversal.mockReset();
  });

  it('status, then reversal: refunded by the provider, the guest and the screens hear it', async () => {
    status.mockResolvedValue(ok({ payment_status: 2 }));
    reversal.mockResolvedValue(ok());
    const s = setup();
    await s.run();
    expect(status).toHaveBeenCalledWith(CFG, 'pd-1');
    expect(reversal).toHaveBeenCalledWith(CFG, 'pd-1');
    expect(s.savedOrder()).toEqual({
      where: { id: 'o1', payment_status: 'refund_pending' },
      data: expect.objectContaining({
        payment_status: 'refunded',
        refund_source: 'provider',
        refunded_at: NOW,
      }),
    });
    expect(s.prisma.order_payment.update).toHaveBeenCalledWith({
      where: { id: 'p0' },
      data: { status: 'refunded', refunded_at: NOW },
    });
    expect(s.live.changed).toHaveBeenCalledWith('o1');
    expect(s.guest.notifyRefunded).toHaveBeenCalledWith('o1');
    expect(s.alerts.refundManual).not.toHaveBeenCalled();
  });

  it('already reversed (a repeat after a refund that went through): refunded without a second reversal', async () => {
    status.mockResolvedValue(ok({ payment_status: -99 }));
    const s = setup();
    await s.run();
    expect(reversal).not.toHaveBeenCalled();
    expect(s.savedOrder().data.payment_status).toBe('refunded');
  });

  it("last month's payment: left to a person (provider_rejected) without calling Click", async () => {
    const s = setup([
      {
        provider: 'click',
        performed_at: new Date('2026-11-28T10:00:00+05:00'),
      },
    ]);
    await s.run();
    expect(status).not.toHaveBeenCalled();
    expect(reversal).not.toHaveBeenCalled();
    expect(s.savedOrder().data).toEqual({
      payment_status: 'refund_manual',
      refund_manual_reason: 'provider_rejected',
    });
    expect(s.alerts.refundManual).toHaveBeenCalledWith('o1');
    expect(s.guest.notifyRefunded).not.toHaveBeenCalled();
  });

  it('a network error or an unknown code: the job throws to be retried, nothing saved', async () => {
    status.mockResolvedValue(ok());
    reversal.mockResolvedValue({
      httpStatus: 200,
      body: { error_code: -5017, error_note: 'unknown' },
    });
    const s = setup();
    await expect(s.run(0)).rejects.toThrow(/retried/);
    status.mockResolvedValue({
      httpStatus: null,
      body: null,
      error: 'ETIMEDOUT',
    });
    await expect(s.run(3)).rejects.toThrow(/retried/);
    expect(s.prisma.customer_order.updateMany).not.toHaveBeenCalled();
    expect(s.alerts.refundManual).not.toHaveBeenCalled();
  });

  it('the last attempt fails too: retries_exhausted, the venue (and the ops chat, via the alert) hear it', async () => {
    status.mockResolvedValue({ httpStatus: 503, body: '' });
    const s = setup();
    await s.run(REFUND_ATTEMPTS - 1);
    expect(s.savedOrder().data).toEqual({
      payment_status: 'refund_manual',
      refund_manual_reason: 'retries_exhausted',
    });
    expect(s.alerts.refundManual).toHaveBeenCalledWith('o1');
  });

  it('no Click keys or no payment id: provider_unknown', async () => {
    const s = setup([{ provider: 'click', provider_payment_id: null }]);
    await s.run();
    expect(s.savedOrder().data.refund_manual_reason).toBe('provider_unknown');
    const noKeys = setup(undefined, { cfg: null });
    await noKeys.run();
    expect(noKeys.savedOrder().data.refund_manual_reason).toBe(
      'provider_unknown',
    );
    expect(status).not.toHaveBeenCalled();
  });

  it('a refund settled meanwhile (not refund_pending): nothing is called', async () => {
    const s = setup(undefined, { paymentStatus: 'refunded' });
    await s.run();
    expect(status).not.toHaveBeenCalled();
    expect(s.prisma.customer_order.updateMany).not.toHaveBeenCalled();
  });

  it('a reminder job goes to the alert service with its number', async () => {
    const s = setup();
    await s.run(0, 'reminder', { reminder: 3 });
    expect(s.alerts.refundManual).toHaveBeenCalledWith('o1', 3);
    expect(s.prisma.customer_order.findUnique).not.toHaveBeenCalled();
  });
});
