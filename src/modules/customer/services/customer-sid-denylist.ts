import type Redis from 'ioredis';

/**
 * The guest access-token denylist in Redis: a revoked login (`sid` = session family) is refused at once, before its
 * access token expires. Shared by CustomerSessionService (logout, refresh reuse, evicted logins) and account deletion.
 */
export const customerSidKey = (sid: string) => `sid:revoked:${sid}`;

export async function denyCustomerSid(
  redis: Pick<Redis, 'set'>,
  sid: string,
  ttlSeconds: number,
): Promise<void> {
  await redis.set(customerSidKey(sid), '1', 'EX', ttlSeconds);
}

export async function isCustomerSidDenied(
  redis: Pick<Redis, 'exists'>,
  sid: string,
): Promise<boolean> {
  return (await redis.exists(customerSidKey(sid))) === 1;
}
