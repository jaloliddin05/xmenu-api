import { refundReminderMs, refundRetryDelaysMs } from './order-queue.service';

describe('refund timings', () => {
  it('defaults to 2, 5, 10 and 13 minutes and a 24 hour reminder', () => {
    expect(refundRetryDelaysMs({})).toEqual([
      120_000, 300_000, 600_000, 780_000,
    ]);
    expect(refundReminderMs({})).toBe(24 * 3600 * 1000);
  });

  it('reads seconds from env', () => {
    expect(
      refundRetryDelaysMs({ REFUND_RETRY_DELAYS_SECONDS: '1, 2,3' }),
    ).toEqual([1000, 2000, 3000]);
    expect(refundReminderMs({ REFUND_REMINDER_SECONDS: '5' })).toBe(5000);
  });

  it('falls back to defaults on invalid values', () => {
    expect(
      refundRetryDelaysMs({ REFUND_RETRY_DELAYS_SECONDS: '1,x' }),
    ).toHaveLength(4);
    expect(
      refundRetryDelaysMs({ REFUND_RETRY_DELAYS_SECONDS: '0' }),
    ).toHaveLength(4);
    expect(refundReminderMs({ REFUND_REMINDER_SECONDS: '-1' })).toBe(
      24 * 3600 * 1000,
    );
  });
});
