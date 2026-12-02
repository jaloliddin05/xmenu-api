import { Logger } from '@nestjs/common';
import type { SmsAlertService } from './sms-alert.service';
import { countSmsDay, SmsDailyService, smsDayLine } from './sms-daily.service';

describe('SMS daily counters and balance', () => {
  const row = (purpose: string, status: string, n: number) =>
    ({ purpose, status, _count: { _all: n } }) as never;

  it('counts per purpose: sent includes delivered and undelivered, failed is apart', () => {
    const c = countSmsDay([
      row('guest_otp', 'DELIVERED', 5),
      row('guest_otp', 'UNDELIVERED', 1),
      row('guest_otp', 'QUEUED', 2),
      row('guest_otp', 'FAILED', 3),
      row('branch_escalation', 'SENT', 1),
    ]);
    expect(c.guest_otp).toEqual({
      sent: 8,
      delivered: 5,
      undelivered: 1,
      failed: 3,
    });
    expect(c.branch_escalation).toEqual({
      sent: 1,
      delivered: 0,
      undelivered: 0,
      failed: 0,
    });
    expect(smsDayLine(c)).toBe(
      'sms day: guest_otp sent=8 delivered=5 undelivered=1 failed=3 | ' +
        'staff_otp sent=0 delivered=0 undelivered=0 failed=0 | ' +
        'staff_notice sent=0 delivered=0 undelivered=0 failed=0 | ' +
        'branch_escalation sent=1 delivered=0 undelivered=0 failed=0',
    );
  });

  it('logs one line for the last 24 hours and checks the balance only with smsxabarnoma', async () => {
    const groupBy = jest.fn(async () => [row('staff_otp', 'DELIVERED', 2)]);
    const checkBalance = jest.fn(async () => null);
    const service = new SmsDailyService(
      { sms_message: { groupBy } } as never,
      { checkBalance } as unknown as SmsAlertService,
    );
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const now = new Date('2026-12-02T04:00:00.000Z');
      await service.run(now, 'smsxabarnoma');
      expect(groupBy).toHaveBeenCalledWith({
        by: ['purpose', 'status'],
        where: { created_at: { gte: new Date('2026-12-01T04:00:00.000Z') } },
        _count: { _all: true },
      });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('staff_otp sent=2 delivered=2'),
      );
      expect(checkBalance).toHaveBeenCalledTimes(1);
      await service.run(now, 'eskiz');
      expect(checkBalance).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });
});
