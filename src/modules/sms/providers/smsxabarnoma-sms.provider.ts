import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { SmsFailureReason, SmsProviderError } from '../sms-provider-error';
import type {
  SmsTransport,
  SmsTransportMeta,
  SmsTransportResult,
} from './sms-provider.interface';
import {
  smsxabarnomaApiKey,
  smsxabarnomaBaseUrl,
  smsxabarnomaWebhookSecret,
} from './smsxabarnoma.config';

const TIMEOUT_MS = 10_000;
/** Path of our delivery report webhook; the secret follows it (sms-webhook.controller.ts) */
export const SMSXABARNOMA_WEBHOOK_PATH = '/sms/smsxabarnoma';

/** Statuses of smsxabarnoma: PENDING_REVIEW → QUEUED → ASSIGNED → SENT → DELIVERED | UNDELIVERED, or FAILED */
export const SMSXABARNOMA_STATUSES = [
  'PENDING_REVIEW',
  'QUEUED',
  'ASSIGNED',
  'SENT',
  'DELIVERED',
  'UNDELIVERED',
  'FAILED',
] as const;

export interface SmsxabarnomaMessage {
  id: string;
  status: string;
  parts: number | null;
  cost: number | null;
}

export interface SmsxabarnomaBalance {
  balance: number;
  currency: string | null;
}

/** Errors without a response that may have reached the provider: a retry could send twice, if not for the key */
const TIMEOUT_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT']);

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** The provider's error code from an error body, whichever field carries it. */
function providerCodeOf(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const nested =
    d.error && typeof d.error === 'object'
      ? (d.error as Record<string, unknown>).code
      : undefined;
  const code = str(d.code) ?? str(d.error) ?? str(d.errorCode) ?? str(nested);
  return code ? code.slice(0, 40) : null;
}

function reasonOf(
  status: number | null,
  code: string | null,
): SmsFailureReason {
  if (status === null || status >= 500) return 'unavailable';
  if (status === 401) return 'auth';
  if (status === 402) return 'payment';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'limit';
  if (status === 400 && code === 'CONTENT_BLOCKED') return 'content_blocked';
  return 'rejected';
}

/**
 * smsxabarnoma.uz (temporary instead of Eskiz, docs/SMS-TEMPLATES.md). One POST per SMS with an Idempotency-Key: a
 * repeat with the same key neither sends nor charges again, so the one retry after a dropped connection is safe, and
 * so is a queue job retried with the same key. Delivery reports come to our webhook (callbackUrl), but the webhook
 * body is not trusted: the status is read back with GET /sms/:id. Errors never carry the axios error (its config
 * holds the key): SmsProviderError only.
 */
@Injectable()
export class SmsxabarnomaSmsProvider implements SmsTransport {
  readonly name = 'smsxabarnoma';

  async send(
    phone: string,
    text: string,
    meta: SmsTransportMeta,
  ): Promise<SmsTransportResult> {
    const body: Record<string, string> = {
      phone: phone.replace(/^\+/, ''),
      text,
      externalId: meta.messageId,
    };
    const callbackUrl = this.callbackUrl();
    if (callbackUrl) body.callbackUrl = callbackUrl;
    const headers = { 'Idempotency-Key': meta.idempotencyKey };
    let data: unknown;
    try {
      data = await this.attempt('post', '/sms/send', body, headers);
    } catch (e) {
      // A connection dropped before any answer: once more with the same key (the provider deduplicates by it)
      if (!(e instanceof DroppedConnection)) throw e;
      data = await this.request('post', '/sms/send', body, headers);
    }
    const m = this.message(data);
    return {
      providerId: m.id || undefined,
      status: m.status || undefined,
      parts: m.parts ?? undefined,
      cost: m.cost ?? undefined,
      delayed: m.status === 'PENDING_REVIEW',
    };
  }

  /** GET /sms/:id: the status we store (the webhook body only tells which message to read). */
  async getMessage(id: string): Promise<SmsxabarnomaMessage> {
    return this.message(
      await this.request('get', `/sms/${encodeURIComponent(id)}`),
    );
  }

  /** GET /balance */
  async getBalance(): Promise<SmsxabarnomaBalance> {
    const data = (await this.request('get', '/balance')) as Record<
      string,
      unknown
    > | null;
    const balance = num(data?.balance);
    if (balance === null) throw new SmsProviderError('unavailable', 200, null);
    return { balance, currency: str(data?.currency) };
  }

  private callbackUrl(): string | null {
    const secret = smsxabarnomaWebhookSecret();
    const api = process.env.PUBLIC_API_URL?.trim().replace(/\/+$/, '');
    // The provider calls it from the internet: only a public https address of the API
    if (!secret || !api?.startsWith('https://')) return null;
    return `${api}${SMSXABARNOMA_WEBHOOK_PATH}/${encodeURIComponent(secret)}`;
  }

  private message(data: unknown): SmsxabarnomaMessage {
    const d = (data && typeof data === 'object' ? data : {}) as Record<
      string,
      unknown
    >;
    const id =
      typeof d.id === 'string' || typeof d.id === 'number' ? String(d.id) : '';
    return {
      id: id.slice(0, 100),
      status: (str(d.status) ?? '').toUpperCase().slice(0, 30),
      parts: num(d.parts),
      cost: num(d.cost),
    };
  }

  /** One call; a dropped connection is an SmsProviderError like any other failure. */
  private async request(
    method: 'get' | 'post',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<unknown> {
    try {
      return await this.attempt(method, path, body, headers);
    } catch (e) {
      throw e instanceof DroppedConnection ? e.error : e;
    }
  }

  private async attempt(
    method: 'get' | 'post',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<unknown> {
    const key = smsxabarnomaApiKey();
    if (!key) throw new SmsProviderError('auth', null, 'NO_KEY');
    try {
      const res = await axios.request<unknown>({
        method,
        url: `${smsxabarnomaBaseUrl()}${path}`,
        data: body,
        timeout: TIMEOUT_MS,
        headers: { 'X-API-Key': key, ...headers },
        // A redirect could carry the key to another host
        maxRedirects: 0,
      });
      return res.data;
    } catch (e: unknown) {
      // Never rethrow the axios error: its config holds the key
      if (!axios.isAxiosError(e))
        throw new SmsProviderError('unavailable', null, null);
      const status = e.response?.status ?? null;
      const failure = new SmsProviderError(
        reasonOf(status, providerCodeOf(e.response?.data)),
        status,
        providerCodeOf(e.response?.data),
      );
      if (status === null && !TIMEOUT_CODES.has(e.code ?? ''))
        throw new DroppedConnection(failure);
      throw failure;
    }
  }
}

/** A connection that broke before any answer (not a timeout): safe to send again with the same idempotency key. */
class DroppedConnection extends Error {
  constructor(readonly error: SmsProviderError) {
    super(error.message);
  }
}
