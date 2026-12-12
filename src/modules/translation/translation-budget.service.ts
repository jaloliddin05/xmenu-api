import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/redis/redis.module';
import { AppException } from 'src/infra/errors/app-exception';
import { errorMessage } from 'src/infra/helper/error-text';
import { OpsNotifierService } from 'src/modules/order/notifications/ops-notifier.service';
import {
  secondsToTashkentMidnight,
  tashkentDay,
} from 'src/modules/sms/sms-budget.service';
import {
  translationDailyLimitPlatform,
  translationDailyLimitTenant,
} from './translation.limits';

const KEY_TTL_SECONDS = 2 * 86400;
const WARN_SHARE = 0.8;

interface Ceiling {
  scope: 'platform' | 'tenant';
  tenantId?: string;
  key: string;
  limit: number;
}

/**
 * Daily ceilings of paid translation requests (audit B-04), the way SmsBudgetService does it: one for the platform
 * and one per venue, counted per day of Asia/Tashkent in Redis. At 80% of a ceiling the ops chat gets one alert a
 * day; over it the request is refused with 429 translation_limit (retryAfter: until midnight in Tashkent) and the
 * ops chat gets one more alert a day.
 */
@Injectable()
export class TranslationBudgetService {
  private readonly logger = new Logger('TranslationBudget');
  /** Clock; tests move it */
  now: () => number = () => Date.now();

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly ops: OpsNotifierService,
  ) {}

  private ceilings(tenantId: string): Ceiling[] {
    const day = tashkentDay(this.now());
    return [
      {
        scope: 'platform',
        key: `translation:budget:platform:${day}`,
        limit: translationDailyLimitPlatform(),
      },
      {
        scope: 'tenant',
        tenantId,
        key: `translation:budget:tenant:${tenantId}:${day}`,
        limit: translationDailyLimitTenant(),
      },
    ];
  }

  /** Takes one request from both ceilings, or throws translation_limit and takes nothing. */
  async consume(tenantId: string): Promise<void> {
    const taken: string[] = [];
    for (const c of this.ceilings(tenantId)) {
      const used = await this.redis.incr(c.key);
      if (used === 1) await this.redis.expire(c.key, KEY_TTL_SECONDS);
      if (used > c.limit) {
        for (const key of [c.key, ...taken]) await this.redis.decr(key);
        await this.alertOnce(c, 'full', used - 1);
        throw new AppException('translation_limit', {
          message: 'Daily translation limit reached',
          retryAfter: secondsToTashkentMidnight(this.now()),
        });
      }
      taken.push(c.key);
      if (used >= Math.ceil(c.limit * WARN_SHARE))
        await this.alertOnce(c, 'warn', used);
    }
  }

  /** One alert per ceiling, level and day; a failed alert never changes the decision. */
  private async alertOnce(c: Ceiling, level: 'warn' | 'full', used: number) {
    try {
      const mark = await this.redis.set(
        `${c.key}:alert:${level}`,
        '1',
        'EX',
        KEY_TTL_SECONDS,
        'NX',
      );
      if (mark !== 'OK') return;
      const who =
        c.scope === 'platform' ? 'платформы' : `заведения ${c.tenantId}`;
      await this.ops.alert(
        level === 'warn'
          ? `Перевод: использовано ${used} из ${c.limit} суточного лимита ${who} (80%)`
          : `Перевод: суточный лимит ${who} исчерпан (${c.limit}), запросы отклоняются до полуночи по Ташкенту`,
      );
    } catch (e) {
      this.logger.warn(`Translation budget alert not sent: ${errorMessage(e)}`);
    }
  }
}
