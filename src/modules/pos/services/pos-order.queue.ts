import { Injectable } from '@nestjs/common';
import {
  OrderQueueService,
  PosOrderJob,
} from 'src/modules/order/queue/order-queue.service';
import type { PosOrderInfo } from '../provider/pos-provider';

/**
 * One check of a command (deliveries/create, a delivery status) when its webhook did not come: iiko
 * waits for the cash desk transportToFrontTimeout (8 s by default), so a command still running after a
 * minute is not taken (docs/IIKO.md, "Ошибки и сбои").
 */
export const POS_COMMAND_CHECK_AFTER_MS = 60_000;
/** Quiet time after which the status of a sent order is asked once (no webhook about it since) */
export const POS_SILENCE_MS = 15 * 60_000;
/** The second and last question when the first one found nothing new */
export const POS_SILENCE_LAST_MS = 60 * 60_000;
/** Tries of one webhook order event (confirm, Telegram), the first pause 5 s, then doubled */
export const POS_EVENT_ATTEMPTS = 5;
const POS_EVENT_BACKOFF_MS = 5_000;

/**
 * Follow-up jobs of the pos-orders queue (the queue itself belongs to order-core, which adds the
 * first job of an accepted order). Without queues (ORDER_QUEUES=off) nothing is added.
 */
@Injectable()
export class PosOrderQueue {
  constructor(private readonly queues: OrderQueueService) {}

  get enabled(): boolean {
    return this.queues.enabled;
  }

  private async add(name: string, data: PosOrderJob, jobId: string, delay = 0) {
    if (!this.enabled) return;
    await this.queues.posOrderQueue.add(name, data, { jobId, delay });
  }

  /** Attempt `attempt + 1` of sending the order (`round` keeps an operator's retry apart). */
  push(orderId: string, attempt: number, delay: number, round = '') {
    return this.add(
      'push',
      { orderId },
      `pos-push-${orderId}${round ? `-${round}` : ''}-${attempt}`,
      delay,
    );
  }

  /** The result of the create command, asked once a minute later unless a webhook told it first. */
  check(orderId: string, correlationId: string) {
    return this.add(
      'check',
      { orderId, correlationId },
      `pos-check-${orderId}-${correlationId}`,
      POS_COMMAND_CHECK_AFTER_MS,
    );
  }

  /** The next delivery status step of an own courier's order (after the previous one went through). */
  delivered(orderId: string, step: string) {
    return this.add(
      'delivered',
      { orderId },
      `pos-delivered-${orderId}-${step}`,
    );
  }

  /** The result of one delivery status command, asked once a minute later unless a webhook told it. */
  deliveredCheck(orderId: string, correlationId: string) {
    return this.add(
      'delivered-check',
      { orderId, correlationId },
      `pos-delivered-check-${orderId}-${correlationId}`,
      POS_COMMAND_CHECK_AFTER_MS,
    );
  }

  /**
   * The status of a sent order is asked once `delay` from now (stage 1 after 15 quiet minutes, stage 2
   * an hour later). Webhooks do not move the job: when it fires it sees the later event and is put off.
   * `base` (the moment the quiet time counts from) makes the id: the same wait queued twice is one job.
   */
  silence(orderId: string, stage: 1 | 2, delay: number, base: number) {
    return this.add(
      'silence',
      { orderId, stage },
      `pos-silence-${orderId}-${stage}-${base}`,
      Math.max(0, delay),
    );
  }

  /**
   * An order event of the iiko webhook, handled in the background with retries (audit W15-04): the
   * webhook answers 200 once the event is queued. `key` is the event's dedup key. False without
   * queues (ORDER_QUEUES=off): the caller handles it at once.
   */
  async event(
    integrationId: string,
    info: PosOrderInfo,
    key: string,
  ): Promise<boolean> {
    if (!this.enabled) return false;
    await this.queues.posOrderQueue.add(
      'event',
      { integrationId, event: info },
      {
        jobId: `pos-event-${integrationId}-${key}`,
        attempts: POS_EVENT_ATTEMPTS,
        backoff: { type: 'exponential', delay: POS_EVENT_BACKOFF_MS },
      },
    );
    return true;
  }

  /**
   * The status poll of an integration every 5 minutes is gone (wave 20R2): its schedulers left in Redis
   * by an older version are removed at start.
   */
  async removeLegacyPollSchedulers(): Promise<number> {
    if (!this.enabled) return 0;
    const q = this.queues.posOrderQueue;
    const legacy = (await q.getJobSchedulers()).filter((s) =>
      s.key.startsWith('pos-poll-'),
    );
    for (const s of legacy) await q.removeJobScheduler(s.key);
    return legacy.length;
  }
}
