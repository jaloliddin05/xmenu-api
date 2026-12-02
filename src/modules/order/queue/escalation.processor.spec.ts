import type { Job } from 'bullmq';
import { EscalationProcessor } from './escalation.processor';
import { ESCALATION_STEPS } from './order-queue.service';

const ORDER_ID = 'order-1';

function setup(status: string) {
  const prisma = {
    customer_order: {
      findUnique: jest.fn(async () => ({
        id: ORDER_ID,
        number: 1001,
        status,
        payment_expires_at: null,
        placed_at: new Date(),
        organization_id: 'org-1',
      })),
    },
  };
  const transitions = { transition: jest.fn(async () => undefined) };
  const restaurant = {
    ping: jest.fn(async () => undefined),
  };
  const ops = { alert: jest.fn(async () => undefined) };
  const processor = new EscalationProcessor(
    prisma as any,
    transitions as any,
    restaurant as any,
    ops as any,
  );
  const run = (name: string) =>
    processor.process({ name, data: { orderId: ORDER_ID } } as Job<{
      orderId: string;
    }>);
  return { run, transitions, restaurant, ops };
}

describe('Escalation chain', () => {
  it('is 45 s Telegram ping, 120 s ops-chat alert (DevSMS carries codes only); auto-cancel comes from the acceptance timeout', () => {
    expect(ESCALATION_STEPS).toEqual([
      { name: 'ping', afterSeconds: 45 },
      { name: 'sms', afterSeconds: 120 },
    ]);
  });

  it('skips esc-call jobs left in Redis from before the robocall step was dropped', async () => {
    const { run, transitions, restaurant, ops } = setup('pending_acceptance');
    await run('esc-call');
    expect(ops.alert).not.toHaveBeenCalled();
    expect(restaurant.ping).not.toHaveBeenCalled();
    expect(transitions.transition).not.toHaveBeenCalled();
  });

  it('pings, tells the ops chat and cancels while the order waits for acceptance', async () => {
    const { run, transitions, restaurant, ops } = setup('pending_acceptance');
    await run('esc-ping');
    await run('esc-sms');
    await run('esc-cancel');
    expect(restaurant.ping).toHaveBeenCalledWith(ORDER_ID, 1);
    expect(ops.alert).toHaveBeenCalledWith(expect.stringContaining('№1001'));
    expect(transitions.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: ORDER_ID,
        to: 'cancelled',
        reason: 'no_response',
      }),
    );
  });

  it('does nothing once the order is accepted', async () => {
    const { run, transitions, restaurant, ops } = setup('accepted');
    await run('esc-ping');
    await run('esc-sms');
    await run('esc-cancel');
    expect(restaurant.ping).not.toHaveBeenCalled();
    expect(ops.alert).not.toHaveBeenCalled();
    expect(transitions.transition).not.toHaveBeenCalled();
  });
});
