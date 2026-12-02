import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/redis/redis.module';
import { errorMessage } from 'src/infra/helper/error-text';
import { OpsNotifierService } from 'src/modules/order/notifications/ops-notifier.service';
import type { SmsPurpose } from './providers/sms-provider.interface';
import { SmsxabarnomaSmsProvider } from './providers/smsxabarnoma-sms.provider';
import { smsBalanceAlertThreshold } from './providers/smsxabarnoma.config';
import { SmsFailureReason, SmsProviderError } from './sms-provider-error';

const HOUR_SECONDS = 3600;

const PURPOSE_TEXT: Record<SmsPurpose, string> = {
  guest_otp: 'код гостя',
  staff_otp: 'код владельца',
  staff_notice: 'уведомление владельцу',
  branch_escalation: 'SMS филиалу о заказе',
};

/** What the ops chat is told per reason; reasons not listed alert nobody (a single refusal or an outage). */
const REASON_TEXT: Partial<Record<SmsFailureReason, string>> = {
  auth: 'провайдер не принял ключ API (401): SMS не отправляются, проверьте ключ в настройках сервера',
  payment:
    'провайдер отказал из-за оплаты (402: нет денег на балансе или не оплачена подписка): SMS не отправляются',
  forbidden:
    'провайдер запретил отправку (403: права ключа, IP сервера или блокировка кабинета): SMS не отправляются',
  content_blocked: 'провайдер заблокировал текст SMS (CONTENT_BLOCKED)',
  limit:
    'исчерпан лимит ключа у провайдера (429): SMS не отправляются до сброса лимита',
};

/**
 * Ops chat alerts about the SMS provider: one per reason per hour (Redis SET NX EX), never the phone or the code.
 * A blocked text is quoted as its template ({code}, {brand}). A payment refusal also reads the balance at once.
 */
@Injectable()
export class SmsAlertService {
  private readonly logger = new Logger('SmsAlert');

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly ops: OpsNotifierService,
    private readonly smsxabarnoma: SmsxabarnomaSmsProvider,
  ) {}

  /** A failed send; returns whether the ops chat was told (false: not worth it, or already told this hour). */
  async providerFailed(
    err: SmsProviderError,
    ctx: { provider: string; purpose: SmsPurpose; template?: string },
  ): Promise<boolean> {
    const base = REASON_TEXT[err.reason];
    if (!base) return false;
    // Per-minute 429 passes by itself; only the key's daily or monthly limit is news
    if (err.reason === 'limit' && !err.providerCode?.startsWith('KEY_'))
      return false;
    const key =
      err.reason === 'content_blocked'
        ? `sms:alert:content_blocked:${ctx.purpose}`
        : `sms:alert:${err.reason}`;
    if (!(await this.firstThisHour(key))) return false;
    const lines = [
      `SMS (${ctx.provider}): ${base}.`,
      `Назначение: ${PURPOSE_TEXT[ctx.purpose]}.`,
    ];
    if (err.providerCode) lines.push(`Код провайдера: ${err.providerCode}.`);
    if (err.reason === 'content_blocked' && ctx.template)
      lines.push(`Шаблон: ${ctx.template}`);
    if (err.reason === 'payment' && ctx.provider === this.smsxabarnoma.name)
      lines.push(await this.balanceLine());
    await this.send(lines.join('\n'));
    return true;
  }

  /** Daily check (sms-daily): an alert when the balance is below SMS_BALANCE_ALERT_THRESHOLD. */
  async checkBalance(): Promise<{ balance: number; low: boolean } | null> {
    try {
      const { balance, currency } = await this.smsxabarnoma.getBalance();
      const threshold = smsBalanceAlertThreshold();
      const low = balance < threshold;
      if (low)
        await this.send(
          `SMS (smsxabarnoma): баланс ${balance} ${currency ?? 'UZS'} ниже порога ${threshold}. Пополните, иначе коды перестанут уходить.`,
        );
      return { balance, low };
    } catch (e) {
      // The send path alerts auth/payment failures itself; here one line in the log is enough
      this.logger.warn(`balance not read: ${errorMessage(e)}`);
      return null;
    }
  }

  private async balanceLine(): Promise<string> {
    try {
      const { balance, currency } = await this.smsxabarnoma.getBalance();
      return `Баланс: ${balance} ${currency ?? 'UZS'}.`;
    } catch {
      return 'Баланс прочитать не удалось.';
    }
  }

  private async firstThisHour(key: string): Promise<boolean> {
    try {
      return (
        (await this.redis.set(key, '1', 'EX', HOUR_SECONDS, 'NX')) === 'OK'
      );
    } catch (e) {
      this.logger.warn(`alert mark not set: ${errorMessage(e)}`);
      return true;
    }
  }

  private async send(text: string): Promise<void> {
    try {
      await this.ops.alert(text);
    } catch (e) {
      this.logger.warn(`SMS alert not sent: ${errorMessage(e)}`);
    }
  }
}
