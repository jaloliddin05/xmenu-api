import {
  CLICK_TERMS_REJECTION_CODES,
  classifyClickAnswer,
  clickReversalTooLate,
  isReversed,
} from './click-refund';

describe('Click refund answers (docs/PAYMENTS.md, 4.2)', () => {
  it('error_code 0 with HTTP 2xx is success; the payment status is read', () => {
    expect(
      classifyClickAnswer({
        httpStatus: 200,
        body: { error_code: 0, payment_id: 1, payment_status: 2 },
      }),
    ).toEqual({ kind: 'ok', paymentStatus: 2 });
    expect(
      classifyClickAnswer({ httpStatus: 200, body: { error_code: '0' } }),
    ).toEqual({ kind: 'ok', paymentStatus: undefined });
  });

  it('no answer, 5xx, 4xx and unknown codes are temporary (retried, never a silent success)', () => {
    for (const r of [
      { httpStatus: null, body: null, error: 'ECONNABORTED' },
      { httpStatus: 502, body: '<html>' },
      { httpStatus: 400, body: { error_code: -1 } },
      { httpStatus: 401, body: { error_code: -1 } },
      { httpStatus: 403, body: {} },
      { httpStatus: 406, body: {} },
      { httpStatus: 500, body: {} },
      { httpStatus: 200, body: { error_code: -5017, error_note: 'x' } },
      { httpStatus: 200, body: {} },
    ])
      expect(classifyClickAnswer(r).kind).toBe('transient');
  });

  it('HTTP 404 and 410 mean the payment is not there: refused at once, the code is the HTTP status', () => {
    for (const httpStatus of [404, 410])
      expect(classifyClickAnswer({ httpStatus, body: {} })).toEqual({
        kind: 'rejected',
        code: httpStatus,
      });
    expect(
      classifyClickAnswer({ httpStatus: 404, body: { error_code: -5017 } }),
    ).toEqual({ kind: 'rejected', code: 404 });
  });

  it('an error_code documented nowhere with HTTP 200 stays temporary', () => {
    expect(CLICK_TERMS_REJECTION_CODES).toEqual([]);
    expect(
      classifyClickAnswer({ httpStatus: 200, body: { error_code: -1 } }).kind,
    ).toBe('transient');
  });

  it('a reversed payment is told by its status only after a successful status answer', () => {
    expect(
      isReversed(
        classifyClickAnswer({
          httpStatus: 200,
          body: { error_code: 0, payment_status: -99 },
        }),
      ),
    ).toBe(true);
    expect(
      isReversed(
        classifyClickAnswer({
          httpStatus: 200,
          body: { error_code: 0, payment_status: 2 },
        }),
      ),
    ).toBe(false);
    expect(
      isReversed(
        classifyClickAnswer({ httpStatus: 500, body: { payment_status: -99 } }),
      ),
    ).toBe(false);
  });
});

describe('Click reverses the current month only', () => {
  // Asia/Tashkent is UTC+5
  const at = (iso: string) => new Date(iso);

  it.each([
    // same month in Tashkent
    ['2026-12-01T00:00:00+05:00', '2026-12-31T23:59:00+05:00', false],
    // last month, today is not the 1st: too late
    ['2026-11-30T12:00:00+05:00', '2026-12-02T09:00:00+05:00', true],
    // last month, today is the 1st: still allowed
    ['2026-11-30T12:00:00+05:00', '2026-12-01T09:00:00+05:00', false],
    // two months ago, even on the 1st
    ['2026-10-31T12:00:00+05:00', '2026-12-01T09:00:00+05:00', true],
    // the month changes in Tashkent before it changes in UTC
    ['2026-11-30T20:00:00Z', '2026-12-02T10:00:00+05:00', false],
    // across the year
    ['2026-12-20T12:00:00+05:00', '2027-01-01T08:00:00+05:00', false],
    ['2026-12-20T12:00:00+05:00', '2027-01-02T08:00:00+05:00', true],
  ])('paid %s, refund %s → too late %p', (paid, now, late) => {
    expect(clickReversalTooLate(at(paid), at(now))).toBe(late);
  });
});
