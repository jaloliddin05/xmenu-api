import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { BranchService } from 'src/modules/branch/services/branch.service';
import { DeliveryZoneService } from './delivery-zone.service';

/**
 * The invariants of the branch zones on a real PostgreSQL (docs/DELIVERY.md, section 2), which mocks cannot show:
 * the branch row lock that zone writes and BranchService.update share, and the partial unique index of one
 * "whole delivery area" zone per branch.
 */
// These tests write rows, so they run only on a throwaway database named xmenu_* (CI: xmenu_ci)
const url = /\/xmenu_[^/?]*(\?.*)?$/.test(process.env.DATABASE_URL ?? '')
  ? process.env.DATABASE_URL
  : undefined;
const describeDb = url ? describe : describe.skip;

describeDb('delivery zones under concurrency (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let zones: DeliveryZoneService;
  let branches: BranchService;
  const orgs: string[] = [];

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: url });
    const area = { parts: async () => null };
    const changes = { changed: async () => undefined };
    zones = new DeliveryZoneService(
      prisma as never,
      area as never,
      changes as never,
    );
    branches = new BranchService(
      prisma as never,
      {
        addRevalidationJob: async () => undefined,
      } as never,
    );
  });
  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
    await prisma.$disconnect();
  });

  /** A venue in mode fixed with one branch, delivery off, and one active drawn zone. */
  async function venue() {
    const org = await prisma.organization.create({
      data: {
        name: `zones-${randomUUID().slice(0, 8)}`,
        delivery_settings: {
          create: {
            pricing_mode: 'fixed',
            fixed_price: 10000,
            base_price: 0,
            included_km: 3,
            per_km_price: 0,
            rounding_step: 1000,
            distance_coeff_permille: 1300,
          },
        },
      },
    });
    orgs.push(org.id);
    const branch = await prisma.branch.create({
      data: {
        organization_id: org.id,
        title: 'B',
        address: 'A',
        latitude: 41.3,
        longitude: 69.2,
      },
    });
    const zone = await prisma.delivery_zone.create({
      data: {
        branch_id: branch.id,
        name: 'Зона 1',
        position: 0,
        polygon: [
          [41.29, 69.19],
          [41.29, 69.21],
          [41.31, 69.21],
        ],
        is_active: true,
      },
    });
    return { orgId: org.id, branchId: branch.id, zoneId: zone.id };
  }

  it('deleting the last zone and switching delivery on at once never leave delivery on without a zone', async () => {
    for (let i = 0; i < 8; i++) {
      const { orgId, branchId, zoneId } = await venue();
      const [removed, enabled] = await Promise.allSettled([
        zones.remove(orgId, branchId, zoneId),
        branches.update(orgId, branchId, { deliveryEnabled: true } as never),
      ]);
      // Exactly one wins: whichever takes the branch row first
      expect(
        [removed, enabled].filter((r) => r.status === 'fulfilled'),
      ).toHaveLength(1);
      const failed = [removed, enabled].find((r) => r.status === 'rejected');
      expect((failed as PromiseRejectedResult).reason).toMatchObject({
        code: 'delivery_enabled_without_zone',
      });
      const branch = await prisma.branch.findUniqueOrThrow({
        where: { id: branchId },
        select: { delivery_enabled: true },
      });
      const active = await prisma.delivery_zone.count({
        where: { branch_id: branchId, is_active: true },
      });
      expect(branch.delivery_enabled && active === 0).toBe(false);
    }
  });

  it('two "whole delivery area" zones added at once: one is saved, the other is whole_area_exists', async () => {
    const { orgId, branchId } = await venue();
    const whole = { polygon: null, name: 'Вся зона доставки' } as never;
    const results = await Promise.allSettled([
      zones.create(orgId, branchId, whole),
      zones.create(orgId, branchId, whole),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected');
    expect((failed as PromiseRejectedResult).reason).toMatchObject({
      code: 'delivery_zone_invalid_polygon',
    });
    expect(
      await prisma.delivery_zone.count({
        where: { branch_id: branchId, polygon: { equals: Prisma.DbNull } },
      }),
    ).toBe(1);
  });

  it('the partial unique index refuses a second whole-area zone written past the service', async () => {
    const { branchId } = await venue();
    const row = {
      branch_id: branchId,
      name: 'Вся зона доставки',
      position: 1,
      is_active: true,
    };
    await prisma.delivery_zone.create({ data: row });
    await expect(
      prisma.delivery_zone.create({ data: { ...row, position: 2 } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
