import type { Job } from 'bullmq';
import { AppException } from 'src/infra/errors/app-exception';
import { SmsProviderError } from 'src/modules/sms/sms-provider-error';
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
    branchPhone: jest.fn(async () => ({
      phone: '+998901234567',
      number: 1001,
    })),
  };
  const ops = { alert: jest.fn(async () => undefined) };
  const sms = { send: jest.fn(async () => undefined) };
  const processor = new EscalationProcessor(
    prisma as any,
    transitions as any,
    restaurant as any,
    ops as any,
    sms as any,
  );
  const run = (name: string) =>
    processor.process({ name, data: { orderId: ORDER_ID } } as Job<{
      orderId: string;
    }>);
  return { run, transitions, restaurant, ops, sms };
}

describe('Escalation chain', () => {
  it('over the daily SMS ceiling the branch SMS becomes an ops alert, the job does not fail', async () => {
    const { run, ops, sms } = setup('pending_acceptance');
    sms.send.mockRejectedValueOnce(new AppException('sms_limit'));
    await expect(run('esc-sms')).resolves.toBeUndefined();
    expect(ops.alert).toHaveBeenCalledWith(expect.stringContaining('№1001'));
  });

  it.each([
    'auth',
    'payment',
    'forbidden',
    'content_blocked',
    'limit',
    'rejected',
  ] as const)(
    'a provider refusal a retry cannot fix (%s) becomes an ops alert, the job does not fail',
    async (reason) => {
      const { run, ops, sms } = setup('pending_acceptance');
      sms.send.mockRejectedValueOnce(new SmsProviderError(reason, 400, null));
      await expect(run('esc-sms')).resolves.toBeUndefined();
      expect(ops.alert).toHaveBeenCalledWith(
        expect.stringContaining('SMS-провайдер отказал'),
      );
    },
  );

  it('a provider outage fails the job (retried by the queue with the same idempotency key)', async () => {
    const { run, sms } = setup('pending_acceptance');
    sms.send.mockRejectedValue(new SmsProviderError('unavailable', null, null));
    await expect(run('esc-sms')).rejects.toBeInstanceOf(SmsProviderError);
    await expect(run('esc-sms')).rejects.toBeInstanceOf(SmsProviderError);
    const keys = sms.send.mock.calls.map(
      (c) =>
        (c as unknown as [string, string, { idempotencyKey: string }])[2]
          .idempotencyKey,
    );
    expect(keys).toEqual([`esc-sms:${ORDER_ID}`, `esc-sms:${ORDER_ID}`]);
  });

  it('another SMS failure still fails the job (retried by the queue)', async () => {
    const { run, sms } = setup('pending_acceptance');
    sms.send.mockRejectedValueOnce(new Error('provider down'));
    await expect(run('esc-sms')).rejects.toThrow('provider down');
  });

  it('is 45 s Telegram ping, 120 s SMS; auto-cancel comes from the acceptance timeout', () => {
    expect(ESCALATION_STEPS).toEqual([
      { name: 'ping', afterSeconds: 45 },
      { name: 'sms', afterSeconds: 120 },
    ]);
  });

  it('skips esc-call jobs left in Redis from before the robocall step was dropped', async () => {
    const { run, transitions, restaurant, ops, sms } =
      setup('pending_acceptance');
    await run('esc-call');
    expect(ops.alert).not.toHaveBeenCalled();
    expect(sms.send).not.toHaveBeenCalled();
    expect(restaurant.ping).not.toHaveBeenCalled();
    expect(transitions.transition).not.toHaveBeenCalled();
  });

  it('pings, texts the branch and cancels while the order waits for acceptance', async () => {
    const { run, transitions, restaurant, sms } = setup('pending_acceptance');
    await run('esc-ping');
    await run('esc-sms');
    await run('esc-cancel');
    expect(restaurant.ping).toHaveBeenCalledWith(ORDER_ID, 1);
    // counted towards the venue's daily SMS ceiling
    expect(sms.send).toHaveBeenCalledWith(
      '+998901234567',
      'Xmenu: buyurtma #1001 tasdiqlanishini kutmoqda! Telegram guruhini oching.',
      {
        tenantId: 'org-1',
        purpose: 'branch_escalation',
        idempotencyKey: `esc-sms:${ORDER_ID}`,
        template:
          'Xmenu: buyurtma #{number} tasdiqlanishini kutmoqda! Telegram guruhini oching.',
      },
    );
    expect(transitions.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: ORDER_ID,
        to: 'cancelled',
        reason: 'no_response',
      }),
    );
  });

  it('does nothing once the restaurant has accepted', async () => {
    const { run, transitions, restaurant, sms } = setup('accepted');
    for (const name of ['esc-ping', 'esc-sms', 'esc-cancel']) await run(name);
    expect(restaurant.ping).not.toHaveBeenCalled();
    expect(sms.send).not.toHaveBeenCalled();
    expect(transitions.transition).not.toHaveBeenCalled();
  });
});
