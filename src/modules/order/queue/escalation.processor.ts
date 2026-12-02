import { errorMessage } from 'src/infra/helper/error-text';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { bullConnection } from 'src/infra/redis/bull-connection';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { SMS_PROVIDER } from 'src/modules/sms/providers/sms-provider.interface';
import type { SmsProvider } from 'src/modules/sms/providers/sms-provider.interface';
import { AppException } from 'src/infra/errors/app-exception';
import { SmsProviderError } from 'src/modules/sms/sms-provider-error';
import { OpsNotifierService } from '../notifications/ops-notifier.service';
import { RestaurantNotifierService } from '../notifications/restaurant-notifier.service';
import {
  InvalidTransitionError,
  OrderTransitionService,
} from '../services/order-transition.service';
import { ESCALATION_QUEUE, ESCALATION_STEPS } from './order-queue.service';

/** SMS to the branch phone when nobody accepted the order (GSM-7 only, one part: docs/SMS-TEMPLATES.md, 5). */
export function branchEscalationSms(number: number | string): string {
  return `Xmenu: buyurtma #${number} tasdiqlanishini kutmoqda! Telegram guruhini oching.`;
}

/**
 * Eskalatsiya va to'lov muddati ishchisi. Job'lar OrderQueueService tomonidan
 * qo'yiladi; har biri buyurtmani qayta o'qiydi va faqat hali kutilayotgan
 * holatda ish qiladi (idempotent).
 */
@Injectable()
export class EscalationProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Escalation');
  private worker?: Worker;

  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: OrderTransitionService,
    private readonly restaurant: RestaurantNotifierService,
    private readonly ops: OpsNotifierService,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
  ) {}

  onModuleInit() {
    if (process.env.ORDER_QUEUES === 'off') {
      this.logger.warn(
        'ORDER_QUEUES=off — eskalatsiya ishchisi ishga tushmadi',
      );
      return;
    }
    this.worker = new Worker<{ orderId: string }>(
      ESCALATION_QUEUE,
      (job) => this.process(job),
      {
        connection: bullConnection(),
        concurrency: 5,
      },
    );
    this.worker.on(
      'failed',
      (job: Job<{ orderId: string }> | undefined, err: Error) =>
        this.logger.error(
          `Job ${job?.name} (${job?.data?.orderId}) failed: ${errorMessage(err)}`,
        ),
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }

  async process(job: Job<{ orderId: string }>): Promise<void> {
    const { orderId } = job.data;
    const order = await this.prisma.customer_order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        number: true,
        status: true,
        payment_expires_at: true,
        placed_at: true,
        organization_id: true,
      },
    });
    if (!order) return;

    switch (job.name) {
      case 'payment-expiry':
        if (
          order.status === 'awaiting_payment' &&
          order.payment_expires_at &&
          order.payment_expires_at <= new Date()
        ) {
          await this.safeTransition({
            orderId,
            to: 'payment_failed',
            actor: 'system',
            note: 'expired',
          });
        }
        return;

      case 'esc-ping':
        if (order.status !== 'pending_acceptance') return;
        await this.restaurant.ping(
          orderId,
          Math.round(ESCALATION_STEPS[0].afterSeconds / 60) || 1,
        );
        return;

      case 'esc-sms': {
        if (order.status !== 'pending_acceptance') return;
        const info = await this.restaurant.branchPhone(orderId);
        if (info?.phone) {
          try {
            await this.sms.send(info.phone, branchEscalationSms(info.number), {
              tenantId: order.organization_id,
              purpose: 'branch_escalation',
              // A retried job sends with the same key: the provider does not send or charge it twice
              idempotencyKey: `esc-sms:${orderId}`,
              template: branchEscalationSms('{number}'),
            });
          } catch (err) {
            // Over the daily SMS ceiling, or a refusal a retry cannot fix (money, key, text): no retries, the ops
            // chat gets the order. A provider outage throws, and the job is retried with the same key.
            const why =
              err instanceof AppException && err.code === 'sms_limit'
                ? 'суточный лимит SMS'
                : err instanceof SmsProviderError && !err.retryable
                  ? 'SMS-провайдер отказал'
                  : null;
            if (!why) throw err;
            await this.ops.alert(
              `Заказ №${order.number}: нет подтверждения, SMS филиалу не отправлено (${why})`,
            );
          }
        } else {
          await this.ops.alert(
            `Заказ №${order.number}: нет подтверждения, у филиала нет телефона для SMS`,
          );
        }
        return;
      }

      case 'esc-call':
        // Removed step (robocall). Jobs scheduled before it was dropped may still sit in Redis: ignore them.
        return;

      case 'esc-cancel':
        if (order.status !== 'pending_acceptance') return;
        await this.safeTransition({
          orderId,
          to: 'cancelled',
          actor: 'system',
          reason: 'no_response',
        });
        return;

      default:
        this.logger.warn(`Noma'lum job: ${job.name}`);
    }
  }

  /** Poyga: restoran aynan shu soniyada qabul qilgan bo'lishi mumkin — bu xato emas. */
  private async safeTransition(
    input: Parameters<OrderTransitionService['transition']>[0],
  ) {
    try {
      await this.transitions.transition(input);
    } catch (e) {
      if (e instanceof InvalidTransitionError) return;
      throw e;
    }
  }
}
