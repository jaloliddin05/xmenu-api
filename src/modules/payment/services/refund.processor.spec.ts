import type { Job } from 'bullmq';
import { RefundProcessor } from './refund.processor';
import { clickPaymentStatus, clickReversePayment } from './click-api';
import {
  REFUND_ATTEMPTS,
  REFUND_STALE_MS,
} from 'src/modules/order/queue/order-queue.service';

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
  opts: {
    cfg?: object | null;
    paymentStatus?: string;
    stale?: { id: string; refund_requeued_at: Date | null }[];
    live?: Set<string>;
  } = {},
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
      findMany: jest.fn(async (..._a: unknown[]) => opts.stale ?? []),
      updateMany: jest.fn(async (..._a: unknown[]) => ({ count: 1 })),
    },
    order_payment: { update: jest.fn(async (..._a: unknown[]) => ({})) },
  };
  const alerts = { refundManual: jest.fn(async (..._a: unknown[]) => {}) };
  const guest = { notifyRefunded: jest.fn(async () => undefined) };
  const live = { changed: jest.fn(async (..._a: unknown[]) => undefined) };
  const configs = {
    getClick: jest.fn(async (..._a: unknown[]) =>
      opts.cfg === undefined ? CFG : opts.cfg,
    ),
  };
  const queues = {
    refundJobLive: jest.fn(async (id: string) => !!opts.live?.has(id)),
    requeueRefund: jest.fn(async (..._a: unknown[]) => undefined),
    scheduleRefundSweep: jest.fn(async () => undefined),
  };
  const processor = new TestProcessor(
    prisma as any,
    configs as any,
    alerts as any,
    guest as any,
    queues as any,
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
  return {
    run,
    prisma,
    alerts,
    guest,
    live,
    queues,
    configs,
    processor,
    savedOrder,
  };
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

  it.each([404, 410])(
    'HTTP %s of the status call: the payment is not there, left to a person at once (provider_rejected)',
    async (httpStatus) => {
      status.mockResolvedValue({ httpStatus, body: {} });
      const s = setup();
      await s.run();
      expect(reversal).not.toHaveBeenCalled();
      expect(s.savedOrder().data).toEqual({
        payment_status: 'refund_manual',
        refund_manual_reason: 'provider_rejected',
      });
      expect(s.alerts.refundManual).toHaveBeenCalledWith('o1');
    },
  );

  it('HTTP 404 of the reversal call: left to a person at once, no retry', async () => {
    status.mockResolvedValue(ok({ payment_status: 2 }));
    reversal.mockResolvedValue({ httpStatus: 404, body: {} });
    const s = setup();
    await s.run();
    expect(s.savedOrder().data.refund_manual_reason).toBe('provider_rejected');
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

  it('the keys of a provider switched off later still refund (4.2 p. 7)', async () => {
    status.mockResolvedValue(ok({ payment_status: 2 }));
    reversal.mockResolvedValue(ok());
    const s = setup();
    await s.run();
    expect(s.configs.getClick).toHaveBeenCalledWith('org-1', {
      disabledToo: true,
    });
  });

  it('an exception (keys that do not decrypt, the database) is retried, and on the last attempt goes to a person (4.2 p. 6)', async () => {
    const s = setup();
    s.configs.getClick.mockRejectedValue(new Error('key does not decrypt'));
    await expect(s.run(0)).rejects.toThrow('key does not decrypt');
    expect(s.prisma.customer_order.updateMany).not.toHaveBeenCalled();

    await s.run(REFUND_ATTEMPTS - 1);
    expect(s.savedOrder()).toEqual({
      where: { id: 'o1', payment_status: 'refund_pending' },
      data: {
        payment_status: 'refund_manual',
        refund_manual_reason: 'retries_exhausted',
      },
    });
    expect(s.alerts.refundManual).toHaveBeenCalledWith('o1');
    expect(s.live.changed).toHaveBeenCalledWith('o1');
  });

  it('a job failed outside the handler (stalled) on its last attempt goes to a person; an earlier failure does not', async () => {
    const s = setup();
    const failed = (attemptsMade: number) =>
      (s.processor as any).onFailed(
        {
          name: 'refund',
          data: { orderId: 'o1' },
          attemptsMade,
          opts: { attempts: REFUND_ATTEMPTS },
        },
        new Error('job stalled more than allowable limit'),
      );
    await failed(1);
    expect(s.prisma.customer_order.updateMany).not.toHaveBeenCalled();
    await failed(REFUND_ATTEMPTS);
    expect(s.savedOrder().data.refund_manual_reason).toBe('retries_exhausted');
    expect(s.alerts.refundManual).toHaveBeenCalledWith('o1');
  });

  it('a reminder job goes to the alert service with its number', async () => {
    const s = setup();
    await s.run(0, 'reminder', { reminder: 3 });
    expect(s.alerts.refundManual).toHaveBeenCalledWith('o1', 3);
    expect(s.prisma.customer_order.findUnique).not.toHaveBeenCalled();
  });
});

describe('RefundProcessor: the sweeper (docs/PAYMENTS.md, 4.2 p. 8)', () => {
  it('reads refund_pending older than the stale age (or with no moment at all)', async () => {
    const s = setup();
    await s.run(0, 'sweep', {});
    expect(s.prisma.customer_order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          payment_status: 'refund_pending',
          OR: [
            { refund_requested_at: null },
            {
              refund_requested_at: {
                lt: new Date(NOW.getTime() - REFUND_STALE_MS),
              },
            },
          ],
        },
      }),
    );
  });

  it('a live job is left alone; a lost one is queued again once with a mark; queued already → a person', async () => {
    const s = setup(undefined, {
      stale: [
        { id: 'live', refund_requeued_at: null },
        { id: 'lost', refund_requeued_at: null },
        { id: 'again', refund_requeued_at: new Date() },
      ],
      live: new Set(['live']),
    });
    await s.processor.sweep(NOW);

    expect(s.queues.requeueRefund).toHaveBeenCalledTimes(1);
    expect(s.queues.requeueRefund).toHaveBeenCalledWith('lost');
    expect(s.prisma.customer_order.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'lost',
        payment_status: 'refund_pending',
        refund_requeued_at: null,
      },
      data: { refund_requeued_at: NOW },
    });
    expect(s.prisma.customer_order.updateMany).toHaveBeenCalledWith({
      where: { id: 'again', payment_status: 'refund_pending' },
      data: {
        payment_status: 'refund_manual',
        refund_manual_reason: 'retries_exhausted',
      },
    });
    expect(s.alerts.refundManual).toHaveBeenCalledTimes(1);
    expect(s.alerts.refundManual).toHaveBeenCalledWith('again');
  });

  it('Redis does not answer for one order: the others are still swept', async () => {
    const s = setup(undefined, {
      stale: [
        { id: 'a', refund_requeued_at: new Date() },
        { id: 'b', refund_requeued_at: new Date() },
      ],
    });
    s.queues.refundJobLive.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await s.processor.sweep(NOW);
    expect(s.alerts.refundManual).toHaveBeenCalledWith('b');
    expect(s.alerts.refundManual).not.toHaveBeenCalledWith('a');
  });

  it('no queues (ORDER_QUEUES=off): every pending refund goes to a person on start, the queue is not asked', async () => {
    const before = process.env.ORDER_QUEUES;
    process.env.ORDER_QUEUES = 'off';
    try {
      const s = setup(undefined, {
        stale: [{ id: 'a', refund_requeued_at: null }],
      });
      await s.processor.onModuleInit();
      expect(s.prisma.customer_order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { payment_status: 'refund_pending' },
        }),
      );
      expect(s.queues.refundJobLive).not.toHaveBeenCalled();
      expect(s.queues.scheduleRefundSweep).not.toHaveBeenCalled();
      expect(s.alerts.refundManual).toHaveBeenCalledWith('a');
    } finally {
      if (before === undefined) delete process.env.ORDER_QUEUES;
      else process.env.ORDER_QUEUES = before;
    }
  });
});
