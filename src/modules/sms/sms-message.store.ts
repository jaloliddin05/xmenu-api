import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import type {
  SmsPurpose,
  SmsTransportResult,
} from './providers/sms-provider.interface';

/** Before the provider answers */
export const SMS_STATUS_SENDING = 'SENDING';
export const SMS_STATUS_FAILED = 'FAILED';

export interface SmsMessageStart {
  provider: string;
  purpose: SmsPurpose;
  organizationId?: string;
  idempotencyKey?: string;
}

export interface SmsMessageRef {
  id: string;
  idempotencyKey: string;
}

/** Delivery records of SMS (sms_message): no phone, no text. The wrapper and the delivery report webhook write them. */
export interface SmsMessageLog {
  /** A new row, or the row of the same idempotency key (a retried job sends with the same key). */
  start(input: SmsMessageStart): Promise<SmsMessageRef>;
  accepted(id: string, result: SmsTransportResult): Promise<void>;
  failed(id: string, code: string): Promise<void>;
  /** A delivery report read back from the provider; false when no row has that provider id. */
  report(
    providerId: string,
    m: { status: string; parts: number | null; cost: number | null },
  ): Promise<boolean>;
}

@Injectable()
export class SmsMessageStore implements SmsMessageLog {
  constructor(private readonly prisma: PrismaService) {}

  async start(input: SmsMessageStart): Promise<SmsMessageRef> {
    const id = randomUUID();
    const idempotencyKey = input.idempotencyKey ?? id;
    const row = await this.prisma.sms_message.upsert({
      where: { idempotency_key: idempotencyKey },
      create: {
        id,
        provider: input.provider,
        idempotency_key: idempotencyKey,
        purpose: input.purpose,
        organization_id: input.organizationId ?? null,
        status: SMS_STATUS_SENDING,
      },
      update: {},
      select: { id: true },
    });
    return { id: row.id, idempotencyKey };
  }

  async accepted(id: string, r: SmsTransportResult): Promise<void> {
    await this.prisma.sms_message.update({
      where: { id },
      data: {
        provider_id: r.providerId ?? undefined,
        status: r.status ?? 'SENT',
        parts: r.parts ?? undefined,
        cost: r.cost ?? undefined,
        error_code: null,
      },
    });
  }

  async failed(id: string, code: string): Promise<void> {
    await this.prisma.sms_message.update({
      where: { id },
      data: { status: SMS_STATUS_FAILED, error_code: code.slice(0, 40) },
    });
  }

  async report(
    providerId: string,
    m: { status: string; parts: number | null; cost: number | null },
  ): Promise<boolean> {
    const { count } = await this.prisma.sms_message.updateMany({
      where: { provider_id: providerId },
      data: {
        status: m.status,
        parts: m.parts ?? undefined,
        cost: m.cost ?? undefined,
      },
    });
    return count > 0;
  }
}
