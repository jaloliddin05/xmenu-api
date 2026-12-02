import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { SMS_PURPOSES, SmsPurpose } from './providers/sms-provider.interface';
import { SmsAlertService } from './sms-alert.service';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SmsDayCounts {
  sent: number;
  delivered: number;
  undelivered: number;
  failed: number;
}

/** Counters of the last 24 hours per purpose from sms_message rows (`status` per row). */
export function countSmsDay(
  rows: { purpose: SmsPurpose; status: string; _count: { _all: number } }[],
): Record<SmsPurpose, SmsDayCounts> {
  const out = Object.fromEntries(
    SMS_PURPOSES.map((p) => [
      p,
      { sent: 0, delivered: 0, undelivered: 0, failed: 0 },
    ]),
  ) as Record<SmsPurpose, SmsDayCounts>;
  for (const r of rows) {
    const c = out[r.purpose];
    if (!c) continue;
    const n = r._count._all;
    if (r.status === 'FAILED') c.failed += n;
    else c.sent += n;
    if (r.status === 'DELIVERED') c.delivered += n;
    if (r.status === 'UNDELIVERED') c.undelivered += n;
  }
  return out;
}

/** The log line: `sms day: guest_otp sent=… delivered=… undelivered=… failed=… | staff_otp …`. */
export function smsDayLine(counts: Record<SmsPurpose, SmsDayCounts>): string {
  return `sms day: ${SMS_PURPOSES.map((p) => {
    const c = counts[p];
    return `${p} sent=${c.sent} delivered=${c.delivered} undelivered=${c.undelivered} failed=${c.failed}`;
  }).join(' | ')}`;
}

/**
 * Once a day (sms-daily.queue.ts): one log line with the SMS of the last 24 hours per purpose, and with
 * smsxabarnoma the balance (an ops alert below SMS_BALANCE_ALERT_THRESHOLD). The only scheduled balance call: the
 * send path reads it again only on a payment refusal (SmsAlertService).
 */
@Injectable()
export class SmsDailyService {
  private readonly logger = new Logger('SmsDaily');

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: SmsAlertService,
  ) {}

  async run(now = new Date(), provider: string): Promise<void> {
    const rows = await this.prisma.sms_message.groupBy({
      by: ['purpose', 'status'],
      where: { created_at: { gte: new Date(now.getTime() - DAY_MS) } },
      _count: { _all: true },
    });
    this.logger.log(smsDayLine(countSmsDay(rows)));
    if (provider === 'smsxabarnoma') await this.alerts.checkBalance();
  }
}
