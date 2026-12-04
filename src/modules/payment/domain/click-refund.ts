/**
 * Click refunds (docs/PAYMENTS.md, 4.2): what a Merchant API answer means for the refund. Pure functions; the
 * HTTP calls live in services/click-api.ts.
 *
 * NOT CONFIRMED on a live Click: the documentation did not give the answer format nor the error codes of
 * reversal (audit/PAYMENTS-RECON.md, 2.1). Until the first live refund (audit/PAYMENTS-LIVE.md):
 *  - error_code 0 = done;
 *  - a code in CLICK_TERMS_REJECTION_CODES = refused on Click's terms, a retry will not help (empty for now);
 *  - any other code, an HTTP error, a timeout = temporary: retried, logged whole (PAYMENTS.md 4.2, item 6).
 */

/** Codes Click gives when a reversal will never pass (last month's payment, UZCARD refused, not an online card) */
export const CLICK_TERMS_REJECTION_CODES: readonly number[] = [];

/** payment_status values of GET payment/status that mean the payment was already reversed (not confirmed) */
export const CLICK_REVERSED_STATUSES: readonly number[] = [-99];

/** What an answer of the Click Merchant API means */
export type ClickAnswer =
  | { kind: 'ok'; paymentStatus?: number }
  | { kind: 'rejected'; code: number }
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
