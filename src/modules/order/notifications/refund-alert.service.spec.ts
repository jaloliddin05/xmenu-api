import { Logger } from '@nestjs/common';
import { RefundAlertService } from './refund-alert.service';

/** A refund that waits for a person (docs/PAYMENTS.md, 4.5): chat, push, daily reminder, ops copy. */
function setup(order: Record<string, unknown> | null) {
  const prisma = {
    customer_order: { findUnique: jest.fn(async () => order) },
  };
  const restaurant = {
    alertRefundManual: jest.fn(async (..._a: unknown[]) => undefined),
  };
  const staffPush = { notify: jest.fn(async (..._a: unknown[]) => undefined) };
  const ops = { alert: jest.fn(async (..._a: unknown[]) => undefined) };
  const queues = {
    scheduleRefundReminder: jest.fn(async (..._a: unknown[]) => undefined),
  };
  const service = new RefundAlertService(
    prisma as any,
    restaurant as any,
    staffPush as any,
    ops as any,
    queues as any,
  );
  return { service, restaurant, staffPush, ops, queues };
}

const waiting = (reason: string) => ({
  number: 1042,
  total: 125_000,
  version: 4,
  payment_status: 'refund_manual',
  refund_manual_reason: reason,
  organization: { name: 'Mant' },
});

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterAll(() => jest.restoreAllMocks());

describe('RefundAlertService', () => {
  it('the refund starts waiting: branch chat, push, the first daily reminder; no ops copy for Payme', async () => {
    const s = setup(waiting('payme_cabinet'));
    await s.service.refundManual('o1');
    expect(s.restaurant.alertRefundManual).toHaveBeenCalledWith(
      'o1',
      125_000,
      'payme_cabinet',
      false,
    );
    expect(s.staffPush.notify).toHaveBeenCalledWith(
      'o1',
      'refund_manual',
      '4-r0',
    );
    expect(s.queues.scheduleRefundReminder).toHaveBeenCalledWith('o1', 1);
    expect(s.ops.alert).not.toHaveBeenCalled();
  });

  it('Click retries ran out: the ops chat gets a copy (number and sum only)', async () => {
    const s = setup(waiting('retries_exhausted'));
    await s.service.refundManual('o1');
    expect(s.ops.alert).toHaveBeenCalledWith(
      expect.stringContaining('order #1042, 125000 UZS'),
    );
  });

  it('nothing to call (a paid order without a paid payment, audit B-02): the ops chat gets a copy too', async () => {
    const s = setup(waiting('provider_unknown'));
    await s.service.refundManual('o1');
    expect(s.ops.alert).toHaveBeenCalledWith(
      expect.stringContaining('Refund has nothing to call'),
    );
    expect(s.ops.alert).toHaveBeenCalledWith(
      expect.stringContaining('order #1042, 125000 UZS'),
    );
  });

  it('Click refused on its terms: the venue hears it, the ops chat does not', async () => {
    const s = setup(waiting('provider_rejected'));
    await s.service.refundManual('o1');
    expect(s.restaurant.alertRefundManual).toHaveBeenCalled();
    expect(s.ops.alert).not.toHaveBeenCalled();
  });

  it('a reminder repeats chat and push and schedules the next; the ops copy is not repeated', async () => {
    const s = setup(waiting('retries_exhausted'));
    await s.service.refundManual('o1', 2);
    expect(s.restaurant.alertRefundManual).toHaveBeenCalledWith(
      'o1',
      125_000,
      'retries_exhausted',
      true,
    );
    expect(s.staffPush.notify).toHaveBeenCalledWith(
      'o1',
      'refund_manual',
      '4-r2',
    );
    expect(s.queues.scheduleRefundReminder).toHaveBeenCalledWith('o1', 3);
    expect(s.ops.alert).not.toHaveBeenCalled();
  });

  it('returned meanwhile: nothing is sent and the reminders stop', async () => {
    const s = setup({
      ...waiting('payme_cabinet'),
      payment_status: 'refunded',
    });
    await s.service.refundManual('o1', 1);
    expect(s.restaurant.alertRefundManual).not.toHaveBeenCalled();
    expect(s.queues.scheduleRefundReminder).not.toHaveBeenCalled();
  });

  it('a failed chat message does not stop the push and the reminder', async () => {
    const s = setup(waiting('provider_rejected'));
    s.restaurant.alertRefundManual.mockRejectedValueOnce(new Error('403'));
    await s.service.refundManual('o1');
    expect(s.staffPush.notify).toHaveBeenCalled();
    expect(s.queues.scheduleRefundReminder).toHaveBeenCalled();
  });
});
