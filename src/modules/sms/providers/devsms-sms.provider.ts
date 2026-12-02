import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { SmsFailureReason, SmsProviderError } from '../sms-provider-error';
import {
  SMS_OTP_KINDS,
  type SmsOtp,
  type SmsTransport,
  type SmsTransportMeta,
  type SmsTransportResult,
} from './sms-provider.interface';
import {
  devsmsApiKey,
  devsmsBaseUrl,
  devsmsWebhookSecret,
} from './devsms.config';

const TIMEOUT_MS = 10_000;
/** Path of our delivery report webhook; the secret follows it (sms-webhook.controller.ts) */
export const DEVSMS_WEBHOOK_PATH = '/sms/devsms';
/** The service name DevSMS has no reason to refuse: used when the venue's own name is rejected */
export const DEVSMS_FALLBACK_SERVICE_NAME = 'Xmenu';

/** DevSMS template_type of each OTP kind (universal_otp: 1 action, 2 password reset, 3 sign-up, 4 sign-in) */
const TEMPLATE_TYPE: Record<(typeof SMS_OTP_KINDS)[number], number> = {
  confirm: 1,
  reset: 2,
  register: 3,
  login: 4,
};

/** Statuses of DevSMS (GET /sms/status): pending, sent, delivered, failed, blocked; stored upper-case. */
export interface DevsmsMessage {
  id: string;
  status: string;
}

export interface DevsmsBalance {
  balance: number;
}

/**
 * service_name as DevSMS takes it: letters, digits, spaces, dots and hyphens, 2 to 50 characters. The venue name
 * arrives cleaned by `smsBrand` (apostrophes are still in it); anything DevSMS would refuse becomes the fallback.
 */
export function devsmsServiceName(brand: string): string {
  const clean = brand
    .replace(/[^\p{L}\p{N} .-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50)
    .trim();
  return clean.length >= 2 && /[\p{L}\p{N}]/u.test(clean)
    ? clean
    : DEVSMS_FALLBACK_SERVICE_NAME;
}

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function obj(data: unknown): Record<string, unknown> {
  return (data && typeof data === 'object' ? data : {}) as Record<
    string,
    unknown
  >;
}

/** How a refusal looks from its status and body (body fields of DevSMS: error_code, charged, blocked_until). */
function failureOf(
  status: number | null,
  data: unknown,
): { reason: SmsFailureReason; code: string | null } {
  const d = obj(data);
  const errorCode = str(d.error_code)?.slice(0, 40) ?? null;
  if (status === null || status >= 500)
    return { reason: 'unavailable', code: errorCode };
  if (status === 401) return { reason: 'auth', code: errorCode };
  if (status === 429) return { reason: 'limit', code: errorCode };
  if (status === 403) {
    // The service name was refused (nothing sent, nothing charged), or the whole OTP service is suspended for 24 h
    if (d.blocked_until) return { reason: 'forbidden', code: 'otp_suspended' };
    if (d.charged === false && d.reject_streak !== undefined)
      return { reason: 'content_blocked', code: 'service_name_rejected' };
    return { reason: 'forbidden', code: errorCode };
  }
  return { reason: 'rejected', code: errorCode };
}

/**
 * devsms.uz, universal OTP (POST /api/sms/send, type universal_otp): the provider fills a fixed template with the
 * code and a service name, so only OTP messages go through here. There is no idempotency key on this endpoint and an
 * unknown outcome may already be charged, so a dropped connection is never retried: the guest asks for a new code. A
 * refused service name is tried once more as "Xmenu" (20 refusals in a row suspend OTP for a day, an accepted name
 * resets the count). Delivery reports come to our webhook (callback_url), but the webhook body is not trusted: the
 * status is read back with GET /sms/status. Errors never carry the axios error (its config holds the key).
 */
@Injectable()
export class DevsmsSmsProvider implements SmsTransport {
  readonly name = 'devsms';

  async send(
    phone: string,
    _text: string,
    meta: SmsTransportMeta,
  ): Promise<SmsTransportResult> {
    const otp = meta.otp;
    if (!otp) throw new SmsProviderError('rejected', null, 'not_otp');
    const serviceName = devsmsServiceName(otp.brand);
    let data: unknown;
    try {
      data = await this.post(phone, otp, serviceName);
    } catch (e) {
      if (
        !(e instanceof SmsProviderError) ||
        e.reason !== 'content_blocked' ||
        serviceName === DEVSMS_FALLBACK_SERVICE_NAME
      )
        throw e;
      data = await this.post(phone, otp, DEVSMS_FALLBACK_SERVICE_NAME);
    }
    const m = obj(obj(data).data);
    const id =
      typeof m.sms_id === 'string' || typeof m.sms_id === 'number'
        ? String(m.sms_id)
        : '';
    return {
      providerId: id.slice(0, 100) || undefined,
      status: (str(m.status) ?? 'sent').toUpperCase().slice(0, 30),
      parts: num(m.parts_count) ?? undefined,
      cost: num(m.total_cost) ?? undefined,
      delayed: false,
    };
  }

  /** GET /sms/status: the status we store (the webhook body only tells which message to read). */
  async getMessage(id: string): Promise<DevsmsMessage> {
    const d = obj(
      obj(
        await this.request(
          'get',
          `/sms/status?sms_id=${encodeURIComponent(id)}`,
        ),
      ).data,
    );
    return {
      id,
      status: (str(d.status) ?? '').toUpperCase().slice(0, 30),
    };
  }

  /** GET /balance */
  async getBalance(): Promise<DevsmsBalance> {
    const body = obj(await this.request('get', '/balance'));
    const balance = num(obj(body.data).balance) ?? num(body.balance);
    if (balance === null) throw new SmsProviderError('unavailable', 200, null);
    return { balance };
  }

  private post(phone: string, otp: SmsOtp, serviceName: string) {
    const body: Record<string, unknown> = {
      phone: phone.replace(/^\+/, ''),
      type: 'universal_otp',
      template_type: TEMPLATE_TYPE[otp.kind],
      service_name: serviceName,
      otp_code: otp.code,
    };
    const callbackUrl = this.callbackUrl();
    if (callbackUrl) body.callback_url = callbackUrl;
    return this.request('post', '/sms/send', body);
  }

  private callbackUrl(): string | null {
    const secret = devsmsWebhookSecret();
    const api = process.env.PUBLIC_API_URL?.trim().replace(/\/+$/, '');
    // The provider calls it from the internet: only a public https address of the API
    if (!secret || !api?.startsWith('https://')) return null;
    return `${api}${DEVSMS_WEBHOOK_PATH}/${encodeURIComponent(secret)}`;
  }

  private async request(
    method: 'get' | 'post',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const key = devsmsApiKey();
    if (!key) throw new SmsProviderError('auth', null, 'NO_KEY');
    try {
      const res = await axios.request<unknown>({
        method,
        url: `${devsmsBaseUrl()}${path}`,
        data: body,
        timeout: TIMEOUT_MS,
        headers: { Authorization: `Bearer ${key}` },
        // A redirect could carry the key to another host
        maxRedirects: 0,
      });
      return res.data;
    } catch (e: unknown) {
      // Never rethrow the axios error: its config holds the key
      if (!axios.isAxiosError(e))
        throw new SmsProviderError('unavailable', null, null);
      const status = e.response?.status ?? null;
      const { reason, code } = failureOf(status, e.response?.data);
      throw new SmsProviderError(reason, status, code);
    }
  }
}
