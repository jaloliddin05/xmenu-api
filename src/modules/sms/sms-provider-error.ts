/**
 * Why a provider refused or failed an SMS, in our words:
 * - `auth`: the API key is refused (401);
 * - `payment`: no money or an unpaid subscription (402);
 * - `forbidden`: the key lacks the right, the server IP is not allowed or the account is blocked (403);
 * - `content_blocked`: the text did not pass the provider's filter (400 CONTENT_BLOCKED);
 * - `limit`: a rate or key limit (429);
 * - `rejected`: any other refusal of this request (4xx);
 * - `unavailable`: no answer, a timeout or a server error: the only reason worth a later retry.
 */
export type SmsFailureReason =
  | 'auth'
  | 'payment'
  | 'forbidden'
  | 'content_blocked'
  | 'limit'
  | 'rejected'
  | 'unavailable';

/**
 * A provider's failure without anything secret in it: no API key, no phone, no text. Providers throw it instead of
 * the HTTP client's error (whose config holds the key).
 */
export class SmsProviderError extends Error {
  constructor(
    readonly reason: SmsFailureReason,
    /** HTTP status, null when there was no answer */
    readonly status: number | null,
    /** The provider's own error code (INSUFFICIENT_BALANCE…), cut to 40 characters; null when it sent none */
    readonly providerCode: string | null,
  ) {
    super(
      `SMS provider failed: ${reason} (status ${status ?? 'none'}${providerCode ? `, ${providerCode}` : ''})`,
    );
    this.name = 'SmsProviderError';
  }

  /** Worth sending again later with the same idempotency key */
  get retryable(): boolean {
    return this.reason === 'unavailable';
  }
}
