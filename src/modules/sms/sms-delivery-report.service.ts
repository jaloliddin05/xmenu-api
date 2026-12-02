import { createHash, timingSafeEqual } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException } from 'src/infra/errors/app-exception';
import { errorMessage } from 'src/infra/helper/error-text';
import { DevsmsSmsProvider } from './providers/devsms-sms.provider';
import { devsmsWebhookSecret } from './providers/devsms.config';
import { SMS_MESSAGE_LOG } from './sms-tokens';
import type { SmsMessageLog } from './sms-message.store';

/** Ids of DevSMS messages: letters, digits, dashes and underscores (uuid, cuid, number) */
const PROVIDER_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** Constant-time comparison of two strings of any length (their sha256 digests are compared). */
export function secretMatches(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * Delivery reports of DevSMS (POST /sms/devsms/:secret). The body is not trusted (the secret in the path is the
 * check): only the message id is taken from it and the status is read back with GET /sms/status. A wrong secret is
 * 404 (the route does not exist for anyone else); everything after the secret answers 200, so the provider does not
 * retry a report we cannot use. Idempotent: a repeated report writes the same status again.
 */
@Injectable()
export class SmsDeliveryReportService {
  private readonly logger = new Logger('SmsReport');

  constructor(
    private readonly provider: DevsmsSmsProvider,
    @Inject(SMS_MESSAGE_LOG) private readonly log: SmsMessageLog,
  ) {}

  async receive(secret: string, body: unknown): Promise<void> {
    const expected = devsmsWebhookSecret();
    if (!expected || !secretMatches(secret, expected))
      throw new AppException('not_found');
    const raw =
      body && typeof body === 'object'
        ? (body as Record<string, unknown>).sms_id
        : undefined;
    const id = typeof raw === 'number' ? String(raw) : raw;
    if (typeof id !== 'string' || !PROVIDER_ID.test(id)) {
      this.logger.warn('report without a usable message id ignored');
      return;
    }
    try {
      const m = await this.provider.getMessage(id);
      if (!m.status || (m.id && m.id !== id)) {
        this.logger.warn(
          `report ${id}: the provider answered without its status`,
        );
        return;
      }
      const known = await this.log.report(id, {
        status: m.status,
        parts: null,
        cost: null,
      });
      // No phone in the log: our record has none, the provider's id is enough
      this.logger.log(
        known
          ? `report ${id}: ${m.status}`
          : `report ${id}: no such message here (${m.status})`,
      );
    } catch (e) {
      this.logger.warn(`report ${id} not read back: ${errorMessage(e)}`);
    }
  }
}
