import { createHash } from 'crypto';
import axios from 'axios';
import { ClickConfig } from '../domain/payment-url';
import { clickApiBaseUrl } from '../domain/click-api-url';
import { ClickHttpResult } from '../domain/click-refund';

/**
 * Click Merchant API (docs.click.uz/merchant-api): the payment status and its reversal (refund).
 *   GET    {base}/v2/merchant/payment/status/{service_id}/{payment_id}
 *   DELETE {base}/v2/merchant/payment/reversal/{service_id}/{payment_id}
 *   Auth: <merchant_user_id>:<sha1(timestamp + secret_key)>:<timestamp>
 * payment_id is Click's click_paydoc_id (sent in prepare/complete). The answer is returned as is and classified
 * by domain/click-refund.ts; nothing here throws on an HTTP error. Not checked on a live Click yet.
 */
export function clickAuthHeader(
  cfg: Pick<ClickConfig, 'merchantUserId' | 'secretKey'>,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const digest = createHash('sha1')
    .update(`${nowSeconds}${cfg.secretKey}`)
    .digest('hex');
  return `${cfg.merchantUserId}:${digest}:${nowSeconds}`;
}

const TIMEOUT_MS = 15_000;

function call(
  method: 'GET' | 'DELETE',
  cfg: ClickConfig,
  action: 'status' | 'reversal',
  paymentId: string,
): Promise<ClickHttpResult> {
  const url = `${clickApiBaseUrl()}/v2/merchant/payment/${action}/${encodeURIComponent(cfg.serviceId)}/${encodeURIComponent(paymentId)}`;
  return axios
    .request<unknown>({
      method,
      url,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Auth: clickAuthHeader(cfg),
      },
      timeout: TIMEOUT_MS,
      maxRedirects: 0,
      proxy: false,
      // Every HTTP status is an answer to classify
      validateStatus: () => true,
    })
    .then(
      (r) => ({ httpStatus: r.status, body: r.data }),
      // The axios error carries the request headers (the Auth digest): only its code and message go on
      (e: { code?: string; message?: string }) => ({
        httpStatus: null,
        body: null,
        error: e.code ?? e.message ?? 'request failed',
      }),
    );
}

export const clickPaymentStatus = (cfg: ClickConfig, paymentId: string) =>
  call('GET', cfg, 'status', paymentId);

export const clickReversePayment = (cfg: ClickConfig, paymentId: string) =>
  call('DELETE', cfg, 'reversal', paymentId);
