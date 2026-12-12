import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { REDIS } from 'src/infra/redis/redis.module';
import { LiveEventBus } from 'src/modules/live/live-event-bus';

const FALLBACK_ACCESS_TTL_SECONDS = 86_400;

/** JWT_ACCESS_TOKEN_EXPIRATION_TIME ("3600", "15m", "1h", "7d") in seconds. */
export const accessTtlSeconds = (raw: string | undefined): number => {
  const m = /^(\d+)\s*([smhd]?)$/.exec(String(raw ?? '').trim());
  if (!m) return FALLBACK_ACCESS_TTL_SECONDS;
  const unit = { '': 1, s: 1, m: 60, h: 3600, d: 86_400 }[m[2]] as number;
  return Number(m[1]) * unit || FALLBACK_ACCESS_TTL_SECONDS;
};

/**
 * Ended staff logins (sid = session family): a short Redis denylist, as long as an access token lives, so the
 * access tokens of an ended login stop at once; open event streams of the login close too. Apart from
 * StaffSessionService so the venue delete (OrganizationModule, which AuthModule imports) can use it.
 */
@Injectable()
export class StaffSidDenylist {
  private readonly accessTtl: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Optional() config?: ConfigService,
    @Optional() private readonly live?: LiveEventBus,
  ) {
    this.accessTtl = accessTtlSeconds(
      config?.get<{ accessTokenExpiration?: string }>('jwt')
        ?.accessTokenExpiration,
    );
  }

  async deny(sids: readonly string[]): Promise<void> {
    await Promise.all(
      sids.map(async (sid) => {
        await this.redis.set(
          `staff:sid:revoked:${sid}`,
          '1',
          'EX',
          this.accessTtl,
        );
        // Open event streams of this login close now (they are not checked again on a timer)
        await this.live?.revoke('staff', sid);
      }),
    );
  }

  /** True once the login behind an access token was ended. */
  async isRevoked(sid: string): Promise<boolean> {
    return (await this.redis.exists(`staff:sid:revoked:${sid}`)) === 1;
  }
}
