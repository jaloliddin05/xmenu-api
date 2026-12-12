import { Injectable } from '@nestjs/common';
import { AppException } from 'src/infra/errors/app-exception';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/_prisma/prisma.service';

/** Subscriptions kept per user (the oldest of the user is dropped) and per venue (audit B-03). */
export const MAX_SUBSCRIPTIONS_PER_USER = 10;
export const MAX_SUBSCRIPTIONS_PER_ORGANIZATION = 50;

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
  /** Branches of the venue the device follows; empty or missing = all */
  branchIds?: string[];
}

/**
 * Web push subscriptions of staff browsers (docs/API.md, "Web push сотрудникам"). A subscription belongs to the
 * user who signed in on that browser and to their venue; the endpoint identifies it.
 */
@Injectable()
export class PushSubscriptionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Saves the browser's subscription for this user. The same endpoint again (keys renewed) updates the row; an
   * endpoint that belongs to another user or venue is refused (403 forbidden: the previous owner removes it on
   * sign-out). Over 10 subscriptions of the user the oldest of theirs goes; over 50 in the venue too, and when
   * the user has nothing older to drop, 429 rate_limited. The branch choice is the device's whole state: a
   * repeat replaces it.
   */
  async subscribe(
    userId: string,
    organizationId: string,
    input: PushSubscriptionInput,
  ): Promise<void> {
    const branchIds = [...new Set(input.branchIds ?? [])];
    if (branchIds.length > 0) {
      const own = await this.prisma.branch.count({
        where: { id: { in: branchIds }, organization_id: organizationId },
      });
      if (own !== branchIds.length)
        throw new AppException('not_found', { message: 'Branch not found' });
    }
    const data = {
      user_id: userId,
      organization_id: organizationId,
      p256dh: input.p256dh,
      auth: input.auth,
      user_agent: input.userAgent?.slice(0, 300) || null,
      failure_count: 0,
      branch_ids: branchIds,
    };
    const table = this.prisma.staff_push_subscription;
    // Atomic against a parallel subscribe with the same endpoint: update only what is this user's, else create,
    // and the unique endpoint decides who owns it
    const updated = await table.updateMany({
      where: {
        endpoint: input.endpoint,
        user_id: userId,
        organization_id: organizationId,
      },
      data,
    });
    if (updated.count === 0) {
      try {
        await table.create({ data: { endpoint: input.endpoint, ...data } });
      } catch (e) {
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002'
        )
          throw new AppException('forbidden', {
            message: 'Subscription belongs to another user',
          });
        throw e;
      }
    }
    await this.enforceLimits(userId, organizationId, input.endpoint);
  }

  /** Drops the user's oldest other subscriptions over the limits; refuses when the venue is still full. */
  private async enforceLimits(
    userId: string,
    organizationId: string,
    keepEndpoint: string,
  ): Promise<void> {
    const table = this.prisma.staff_push_subscription;
    const others = await table.findMany({
      where: { user_id: userId, endpoint: { not: keepEndpoint } },
      orderBy: { created_at: 'asc' },
      select: { id: true },
    });
    // The user's rows other than the one just saved: all but the newest (MAX - 1) go
    const overUser = Math.max(
      0,
      others.length - (MAX_SUBSCRIPTIONS_PER_USER - 1),
    );
    const drop = others.slice(0, overUser).map((r) => r.id);
    const spare = others.slice(overUser).map((r) => r.id);
    if (drop.length) await table.deleteMany({ where: { id: { in: drop } } });
    const inVenue = await table.count({
      where: { organization_id: organizationId },
    });
    const overVenue = inVenue - MAX_SUBSCRIPTIONS_PER_ORGANIZATION;
    if (overVenue <= 0) return;
    const evict = spare.slice(0, overVenue);
    if (evict.length) await table.deleteMany({ where: { id: { in: evict } } });
    if (evict.length < overVenue) {
      // Nothing of this user's left to drop: the new one does not fit
      await table.deleteMany({
        where: { endpoint: keepEndpoint, user_id: userId },
      });
      throw new AppException('rate_limited', {
        message: 'Too many push subscriptions in the venue',
        retryAfter: 60,
      });
    }
  }

  /** Removes the subscription of this user only; another user's endpoint is left alone (same answer). */
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.prisma.staff_push_subscription.deleteMany({
      where: { endpoint, user_id: userId },
    });
  }

  /** Password reset, staff member disabled: no browser of this user gets order notifications any more. */
  async removeAllForUser(userId: string): Promise<number> {
    const { count } = await this.prisma.staff_push_subscription.deleteMany({
      where: { user_id: userId },
    });
    return count;
  }
}
