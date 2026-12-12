/**
 * npm run privacy:delete-guest -- --tenant <id|slug> --phone +998XXXXXXXXX [--apply]
 * On the server: xdc exec -T api node dist/modules/privacy/anonymize-guest.cli.js --tenant ... (infra/docs/DEPLOY.md).
 * Dry run by default. With --apply it also uses Redis (REDIS_URL): the guest's logins go on the denylist and the bot
 * messages of the anonymized orders are queued for editing (the api process does the editing). Without Redis it says
 * so and only anonymizes.
 */
import * as dotenv from 'dotenv';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { CustomerAnonymizerService } from 'src/modules/customer/services/customer-anonymizer.service';
import { errorMessage } from 'src/infra/helper/error-text';
import Redis from 'ioredis';
import { bullConnection } from 'src/infra/redis/bull-connection';
import { customerAccessTtlSeconds } from 'src/modules/auth/customer-auth.config';
import { denyCustomerSid } from 'src/modules/customer/services/customer-sid-denylist';
import type { AnonymizeGuestResult } from 'src/modules/customer/services/customer-anonymizer.service';
import { parseArgs, runAnonymizeGuest } from './anonymize-guest';
import { RedisLiveTransport } from 'src/modules/live/live-transport';
import { GuestMessageErasureQueue } from './guest-message-erasure.queue';

async function afterCommit(
  r: AnonymizeGuestResult,
): Promise<{ revoked: number; queued: number } | string> {
  const redis = new Redis({
    ...bullConnection(),
    lazyConnect: true,
    connectTimeout: 3000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  const erasure = new GuestMessageErasureQueue();
  try {
    await redis.connect();
    const ttl = customerAccessTtlSeconds();
    // The same control message as LiveEventBus.revoke: the api processes close the guest's open event streams
    const live = new RedisLiveTransport(redis);
    for (const sid of r.sids) {
      await denyCustomerSid(redis, sid, ttl);
      await live.control('revoke', `guest:${sid}`);
    }
    const queued = await erasure.enqueue(r.orderIds);
    return { revoked: r.sids.length, queued };
  } catch (e: unknown) {
    console.error(`redis: ${errorMessage(e)}`);
    return 'Redis unavailable';
  } finally {
    await erasure.onModuleDestroy().catch(() => undefined);
    redis.disconnect();
  }
}

dotenv.config({ quiet: true });

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === 'string') {
    console.error(args);
    return 2;
  }
  const prisma = new PrismaService();
  try {
    await prisma.$connect();
    const anonymizer = new CustomerAnonymizerService(prisma);
    const { lines, code } = await runAnonymizeGuest(args, {
      findTenantId: async (tenant) =>
        (
          await prisma.organization.findFirst({
            where: { OR: [{ id: tenant }, { slug: tenant }] },
            select: { id: true },
          })
        )?.id ?? null,
      findGuestId: (tenantId, phone) => anonymizer.findGuestId(tenantId, phone),
      deleteGuest: (tenantId, customerId, opts) =>
        anonymizer.deleteGuest(tenantId, customerId, opts),
      afterCommit,
    });
    console.log(lines.join('\n'));
    return code;
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    // Error codes of the service (has_active_orders) are printed as is; no stack, no connection string
    console.error(
      `failed: ${(e as { code?: string }).code ?? errorMessage(e)}`,
    );
    process.exitCode = 1;
  });
