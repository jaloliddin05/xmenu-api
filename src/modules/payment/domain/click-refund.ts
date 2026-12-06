/**
 * Click refunds (docs/PAYMENTS.md, 4.2): what a Merchant API answer means for the refund. Pure functions; the
 * HTTP calls live in services/click-api.ts.
 *
 * What docs.click.uz (merchant-api/errors, merchant-api/requests) actually gives: only standard HTTP statuses
 * (200, 201, 400, 401, 403, 404, 406, 410, 500, 502); NO table of error_code values of the Merchant API and no list
 * of payment_status values. So:
 *  - HTTP 2xx and error_code 0 = done;
 *  - HTTP 404 (not found) and 410 (no longer available) = the payment is not there, a retry will not help: rejected;
 *  - CLICK_TERMS_REJECTION_CODES (error_code of a refusal on Click's terms) stays empty: the docs name none;
 *  - everything else (400, 401, 403, 406, 5xx, no answer, any other error_code) = temporary: retried, logged whole.
 * Verify on the first live refund (audit/PAYMENTS-LIVE.md).
 */

/** error_code values Click gives when a reversal will never pass: none are documented (docs/PAYMENTS.md, 4.2 p. 9) */
export const CLICK_TERMS_REJECTION_CODES: readonly number[] = [];

/** HTTP statuses that mean the payment is not there: "Not Found" and "Gone" of merchant-api/errors */
export const CLICK_REJECTION_HTTP_STATUSES: readonly number[] = [404, 410];

/**
 * payment_status values of GET payment/status that mean the payment was already reversed. NOT in the docs: -99 is
 * documented only as invoice_status "Удалён" (merchant-api/requests); kept for payments, unconfirmed. If it never
 * matches, a repeated job calls reversal, which answers with an error (temporary, then the sweeper).
 */
export const CLICK_REVERSED_STATUSES: readonly number[] = [-99];

/** What an answer of the Click Merchant API means */
export type ClickAnswer =
  | { kind: 'ok'; paymentStatus?: number }
  | { kind: 'rejected'; code: number } // code: error_code, else the HTTP status
  | { kind: 'transient'; reason: string };

/** An HTTP answer (any status) or a failure without one */
export interface ClickHttpResult {
  /** null: no answer (network error, timeout) */
  httpStatus: number | null;
  body: unknown;
  error?: string;
}

const numberOf = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

export function classifyClickAnswer(r: ClickHttpResult): ClickAnswer {
  if (r.httpStatus === null)
    return { kind: 'transient', reason: r.error ?? 'no answer' };
  const body = (r.body ?? {}) as Record<string, unknown>;
  const code = numberOf(body.error_code);
  if (r.httpStatus >= 200 && r.httpStatus < 300 && code === 0)
    return { kind: 'ok', paymentStatus: numberOf(body.payment_status) };
  if (code !== undefined && CLICK_TERMS_REJECTION_CODES.includes(code))
    return { kind: 'rejected', code };
  if (CLICK_REJECTION_HTTP_STATUSES.includes(r.httpStatus))
    return { kind: 'rejected', code: r.httpStatus };
  return {
    kind: 'transient',
    reason: `HTTP ${r.httpStatus}, error_code ${code ?? 'none'}`,
  };
}

/** A status answer saying the payment is already reversed (a repeat of a refund that went through) */
export const isReversed = (answer: ClickAnswer): boolean =>
  answer.kind === 'ok' &&
  answer.paymentStatus !== undefined &&
  CLICK_REVERSED_STATUSES.includes(answer.paymentStatus);

/**
 * Click reverses only payments of the current reporting month; last month's ones only on the 1st of the month
 * (docs.click.uz, Merchant API). Checked by ourselves before the call, by the payment time in Asia/Tashkent.
 */
export function clickReversalTooLate(paidAt: Date, now: Date): boolean {
  const month = (d: Date) => {
    const [y, m] = tashkentDate(d);
    return y * 12 + m;
  };
  const diff = month(now) - month(paidAt);
  if (diff <= 0) return false;
  return !(diff === 1 && tashkentDate(now)[2] === 1);
}

/** [year, month 1-12, day] in Asia/Tashkent (UTC+5, no DST) */
function tashkentDate(d: Date): [number, number, number] {
  const t = new Date(d.getTime() + 5 * 3600 * 1000);
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}
