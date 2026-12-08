import { randomUUID } from 'node:crypto';
import { INestApplication, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { createHttpApp, staffToken } from 'src/infra/testing/http-app.fake';
import { PrismaService } from '../_prisma/prisma.service';
import { BranchService } from '../branch/services/branch.service';
import { OrderSettingsService } from '../order/services/order-settings.service';
import { RevalidateService } from '../revalidate-queue/revalidate.service';
import { TenantService } from '../tenant/tenant.service';
import { DeliveryQuoteController } from './controllers/delivery-quote.controller';
import { DeliverySettingsController } from './controllers/delivery-settings.controller';
import { DeliveryZoneController } from './controllers/delivery-zone.controller';
import { haversineM } from './domain/delivery-fee';
import { RegionCatalog } from './regions/region-catalog';
import { DeliveryAreaService } from './services/delivery-area.service';
import { DeliveryChangeNotifier } from './services/delivery-change.notifier';
import { DeliveryPricingService } from './services/delivery-pricing.service';
import { DeliveryQuoteService } from './services/delivery-quote.service';
import { DeliverySettingsService } from './services/delivery-settings.service';
import { DeliveryZoneService } from './services/delivery-zone.service';

const ORG_A = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ORG_B = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';
const NEAR = '11111111-1111-4111-8111-111111111111';
const FAR = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

// Tashkent centre; about 0.009 degrees of latitude per km
const CENTRE: [number, number] = [41.3111, 69.2797];
const north = (km: number): [number, number] => [
  CENTRE[0] + km * 0.009,
  CENTRE[1],
];
/** A square around a point, half a side of `km` */
const square = (km: number, [lat, lng] = CENTRE) => {
  const d = km * 0.009;
  const dl = km * 0.012;
  return [
    [lat - d, lng - dl],
    [lat - d, lng + dl],
    [lat + d, lng + dl],
    [lat + d, lng - dl],
  ];
};
/** The venue delivery area: one part, one ring, about 20 km around the centre */
const AREA_RING = square(20);

interface FakeBranch {
  id: string;
  organization_id: string;
  title: string;
  address: string;
  latitude: number;
  longitude: number;
  delivery_enabled: boolean;
  isOpen: boolean;
}

interface FakeZone {
  id: string;
  branch_id: string;
  name: string;
  polygon: number[][] | null;
  position: number;
  price: number | null;
  min_order_sum: number | null;
  free_from_sum: number | null;
  is_active: boolean;
}

const SETTINGS = {
  pricing_mode: 'zone',
  fixed_price: 0,
  base_price: 8000,
  included_km: 3,
  per_km_price: 2000,
  rounding_step: 1000,
  distance_coeff_permille: 1300,
};

describe('Delivery v2: quote (guest), settings and zones (owner)', () => {
  let app: INestApplication;
  let orgs: Record<
    string,
    { delivery_enabled: boolean; published_at: Date | null }
  >;
  let settings: Record<string, Record<string, any>>;
  // Parts of the venue area, each a list of rings
  let areas: Record<string, number[][][][]>;
  let branches: FakeBranch[];
  let zones: FakeZone[];
  const revalidate = { addRevalidationJob: jest.fn(async () => undefined) };
  const invalidate = jest.fn();

  const orgOf = (branchId: string) =>
    branches.find((b) => b.id === branchId)?.organization_id;
  const matches = (z: FakeZone, where: Record<string, any>) =>
    (where.branch_id === undefined || z.branch_id === where.branch_id) &&
    (where.branch?.organization_id === undefined ||
      orgOf(z.branch_id) === where.branch.organization_id) &&
    (where.is_active === undefined || z.is_active === where.is_active) &&
    (where.price === undefined || z.price === where.price);
  const byPosition = (a: FakeZone, b: FakeZone) =>
    a.position - b.position || (a.id < b.id ? -1 : 1);
  const stored = (polygon: unknown) =>
    polygon === Prisma.DbNull ? null : (polygon as number[][] | null);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const prisma: Record<string, any> = {
      organization: {
        findUnique: jest.fn(async ({ where }) => orgs[where.id] ?? null),
      },
      delivery_settings: {
        findUnique: jest.fn(async ({ where }) => {
          const row = settings[where.organization_id];
          return row
            ? { organization_id: where.organization_id, ...row }
            : null;
        }),
        updateMany: jest.fn(async ({ where, data }) => {
          if (!settings[where.organization_id]) return { count: 0 };
          Object.assign(settings[where.organization_id], data);
          return { count: 1 };
        }),
      },
      delivery_area_part: {
        findMany: jest.fn(async ({ where }) =>
          (areas[where.organization_id] ?? []).map((geometry) => ({
            geometry,
          })),
        ),
      },
      branch: {
        findFirst: jest.fn(
          async ({ where }) =>
            branches.find(
              (b) =>
                b.id === where.id &&
                b.organization_id === where.organization_id,
            ) ?? null,
        ),
      },
      delivery_zone: {
        findMany: jest.fn(async ({ where }) =>
          zones.filter((z) => matches(z, where)).sort(byPosition),
        ),
        create: jest.fn(async ({ data }) => {
          zones.push({
            id: randomUUID(),
            ...data,
            polygon: stored(data.polygon),
          });
        }),
        update: jest.fn(async ({ where, data }) => {
          const zone = zones.find((z) => z.id === where.id)!;
          Object.assign(zone, data);
          if ('polygon' in data) zone.polygon = stored(data.polygon);
        }),
        delete: jest.fn(async ({ where }) => {
          zones = zones.filter((z) => z.id !== where.id);
        }),
      },
      // SELECT … FOR UPDATE of the branch (zone writes) or the venue row (settings)
      $queryRaw: jest.fn(async (sql: TemplateStringsArray, ...values) => {
        if (sql.join('?').includes('FROM branch')) {
          const b = branches.find(
            (x) => x.id === values[0] && x.organization_id === values[1],
          );
          return b ? [{ delivery_enabled: b.delivery_enabled }] : [];
        }
        return orgs[values[0] as string] ? [{ id: values[0] }] : [];
      }),
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    app = await createHttpApp(
      {
        controllers: [
          DeliveryQuoteController,
          DeliverySettingsController,
          DeliveryZoneController,
        ],
        providers: [
          DeliveryQuoteService,
          DeliverySettingsService,
          DeliveryZoneService,
          DeliveryAreaService,
          DeliveryChangeNotifier,
          RegionCatalog,
          // The deprecated wave 19 check is not exercised here
          { provide: DeliveryPricingService, useValue: {} },
          { provide: OrderSettingsService, useValue: {} },
          { provide: PrismaService, useValue: prisma },
          { provide: RevalidateService, useValue: revalidate },
          {
            provide: TenantService,
            useValue: {
              invalidate,
              resolve: async (id: string) => ({
                id,
                slug: 'demo',
                brandName: 'Demo',
                defaultLanguage: 'ru',
                languages: ['ru'],
                currency: 'UZS',
              }),
            },
          },
          {
            provide: BranchService,
            useValue: {
              listActiveWithState: async (organizationId: string) =>
                branches
                  .filter((b) => b.organization_id === organizationId)
                  .map((b) => ({
                    branch: b,
                    scheduled: true,
                    state: { isOpen: b.isOpen, opensAt: null, opensDate: null },
                    opensAt: b.isOpen ? null : '2026-12-09T09:00:00+05:00',
                  })),
            },
          },
        ],
      },
      [
        { id: 'owner-a', organization: { id: ORG_A } },
        { id: 'owner-b', organization: { id: ORG_B } },
        { id: 'operator-a', organization: { id: ORG_A }, role: 'operator' },
      ],
    );
  });

  afterAll(async () => {
    await app.close();
  });

  const zone = (over: Partial<FakeZone>): FakeZone => ({
    id: randomUUID(),
    branch_id: NEAR,
    name: 'Центр',
    polygon: square(2),
    position: 0,
    price: 10000,
    min_order_sum: 50000,
    free_from_sum: 150000,
    is_active: true,
    ...over,
  });

  let ZONE_CENTRE: FakeZone;
  let ZONE_WHOLE: FakeZone;

  beforeEach(() => {
    jest.clearAllMocks();
    orgs = {
      [ORG_A]: { delivery_enabled: true, published_at: new Date() },
      [ORG_B]: { delivery_enabled: true, published_at: new Date() },
    };
    settings = { [ORG_A]: { ...SETTINGS }, [ORG_B]: { ...SETTINGS } };
    areas = { [ORG_A]: [[AREA_RING]] };
    const branch = (
      id: string,
      [latitude, longitude]: [number, number],
      over: Partial<FakeBranch> = {},
    ): FakeBranch => ({
      id,
      organization_id: ORG_A,
      title: id === NEAR ? 'Near' : 'Far',
      address: 'Street',
      latitude,
      longitude,
      delivery_enabled: true,
      isOpen: true,
      ...over,
    });
    branches = [
      branch(NEAR, north(1)),
      branch(FAR, north(6)),
      branch(OTHER, CENTRE, { organization_id: ORG_B }),
    ];
    // NEAR: a drawn zone around the centre, then the whole delivery area; FAR: the whole delivery area
    ZONE_CENTRE = zone({});
    ZONE_WHOLE = zone({
      name: 'Вся зона доставки',
      polygon: null,
      position: 1,
      price: 15000,
      min_order_sum: null,
      free_from_sum: null,
    });
    zones = [
      ZONE_CENTRE,
      ZONE_WHOLE,
      zone({
        branch_id: FAR,
        name: 'Вся зона доставки',
        polygon: null,
        price: 20000,
        min_order_sum: null,
        free_from_sum: null,
      }),
    ];
  });

  const quote = (
    [lat, lng]: [number, number],
    subtotal: number,
    tenant = ORG_A,
  ) =>
    request(app.getHttpServer())
      .get(`/delivery/quote?lat=${lat}&lng=${lng}&subtotal=${subtotal}`)
      .set('X-Tenant-Id', tenant);
  const staff = (
    method: 'get' | 'put' | 'post' | 'delete',
    path: string,
    who = 'owner-a',
  ) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${staffToken(who)}`);
  const dM = (from: [number, number], to: [number, number]) =>
    Math.floor((haversineM(from, to) * 1300) / 1000);

  describe('GET /delivery/quote (docs/DELIVERY.md, sections 4-6)', () => {
    it('the zone that contains the address, its price, the snapshot fields; not cached', async () => {
      const res = await quote(CENTRE, 60000).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        available: true,
        reason: null,
        branchId: NEAR,
        zoneId: ZONE_CENTRE.id,
        distanceM: dM(north(1), CENTRE),
        fee: 10000,
        feeBeforeFree: 10000,
        isFree: false,
        freeFromSum: 150000,
        freeRemaining: 90000,
        minOrderSum: 50000,
        shortfall: 0,
        nextOpenAt: null,
      });
    });

    it('outside the drawn zone but inside the venue area: the "whole delivery area" zone of the nearest branch', async () => {
      const res = await quote(north(-5), 60000).expect(200);
      expect(res.body).toMatchObject({
        available: true,
        branchId: NEAR,
        zoneId: ZONE_WHOLE.id,
        fee: 15000,
        freeFromSum: null,
        freeRemaining: null,
        minOrderSum: null,
      });
    });

    it('overlapping zones of one branch: the higher one in the list wins (position)', async () => {
      await staff('put', `/branch/${NEAR}/delivery-zones/order`)
        .send({ ids: [ZONE_WHOLE.id, ZONE_CENTRE.id] })
        .expect(200);
      const res = await quote(CENTRE, 60000).expect(200);
      expect(res.body).toMatchObject({ zoneId: ZONE_WHOLE.id, fee: 15000 });
    });

    it('the nearest branch whose zone covers the address; closed: the next one that is open', async () => {
      // FAR is nearer to an address 7 km north, both cover it with the whole area
      expect((await quote(north(7), 60000).expect(200)).body).toMatchObject({
        branchId: FAR,
        fee: 20000,
      });
      branches.find((b) => b.id === FAR)!.isOpen = false;
      expect((await quote(north(7), 60000).expect(200)).body).toMatchObject({
        branchId: NEAR,
        fee: 15000,
      });
    });

    it('distance modes: the straight line x coefficient, the surcharge over the included km', async () => {
      Object.assign(settings[ORG_A], { pricing_mode: 'zone_distance' });
      const at = north(-5);
      const d = dM(north(1), at);
      const extra = Math.floor(((d - 3000) * 2000) / 1000);
      const res = await quote(at, 60000).expect(200);
      expect(res.body).toMatchObject({
        distanceM: d,
        fee: Math.ceil((15000 + extra) / 1000) * 1000,
      });
    });

    it('below the zone minimum: not available, min_order_not_reached with the price and the shortfall', async () => {
      expect((await quote(CENTRE, 40000).expect(200)).body).toMatchObject({
        available: false,
        reason: 'min_order_not_reached',
        fee: 10000,
        minOrderSum: 50000,
        shortfall: 10000,
      });
    });

    it('free from the zone threshold: fee 0, the price before free kept', async () => {
      expect((await quote(CENTRE, 150000).expect(200)).body).toMatchObject({
        available: true,
        fee: 0,
        feeBeforeFree: 10000,
        isFree: true,
        freeRemaining: 0,
      });
    });

    it('every covering branch closed: branch_closed with the next opening', async () => {
      for (const b of branches) b.isOpen = false;
      expect((await quote(CENTRE, 60000).expect(200)).body).toEqual({
        available: false,
        reason: 'branch_closed',
        branchId: null,
        zoneId: null,
        distanceM: null,
        fee: null,
        feeBeforeFree: null,
        isFree: null,
        freeFromSum: null,
        freeRemaining: null,
        minOrderSum: null,
        shortfall: null,
        nextOpenAt: '2026-12-09T09:00:00+05:00',
      });
    });

    it('outside the venue area: out_of_delivery_zone, even for the "whole delivery area" zone', async () => {
      expect((await quote(north(-40), 60000).expect(200)).body.reason).toBe(
        'out_of_delivery_zone',
      );
    });

    it('an inactive zone serves nothing; no venue area or no delivering branch: delivery_not_configured', async () => {
      ZONE_CENTRE.is_active = false;
      expect((await quote(CENTRE, 60000).expect(200)).body.zoneId).toBe(
        ZONE_WHOLE.id,
      );
      for (const b of branches) b.delivery_enabled = false;
      expect((await quote(CENTRE, 60000).expect(200)).body.reason).toBe(
        'delivery_not_configured',
      );
      for (const b of branches) b.delivery_enabled = true;
      delete areas[ORG_A];
      expect((await quote(CENTRE, 60000).expect(200)).body.reason).toBe(
        'delivery_not_configured',
      );
    });

    it('ordering paused or off: the ordering reason first', async () => {
      orgs[ORG_A].published_at = null;
      expect((await quote(CENTRE, 60000).expect(200)).body.reason).toBe(
        'ordering_not_published',
      );
    });
  });

  describe('GET/PUT /organization/:id/delivery-settings', () => {
    const PATH = `/organization/${ORG_A}/delivery-settings`;
    const body = {
      pricingMode: 'distance',
      fixedPrice: 0,
      basePrice: 8000,
      includedKm: 3,
      perKmPrice: 2000,
      roundingStep: 500,
      distanceCoeffPermille: 1200,
    };

    it('reads and replaces the venue pricing; caches and guest pages follow', async () => {
      expect((await staff('get', PATH).expect(200)).body).toEqual({
        pricingMode: 'zone',
        fixedPrice: 0,
        basePrice: 8000,
        includedKm: 3,
        perKmPrice: 2000,
        roundingStep: 1000,
        distanceCoeffPermille: 1300,
      });
      expect((await staff('put', PATH).send(body).expect(200)).body).toEqual(
        body,
      );
      expect(settings[ORG_A]).toMatchObject({
        pricing_mode: 'distance',
        rounding_step: 500,
        distance_coeff_permille: 1200,
      });
      expect(invalidate).toHaveBeenCalledWith(ORG_A);
      expect(revalidate.addRevalidationJob).toHaveBeenCalledWith({
        tenantId: ORG_A,
        route: 'organization',
      });
      expect(revalidate.addRevalidationJob).toHaveBeenCalledWith({
        tenantId: ORG_A,
        route: 'branches',
      });
    });

    it.each([
      ['an unknown mode', { pricingMode: 'tiers' }, 'pricingMode'],
      ['a step not in 100/500/1000', { roundingStep: 300 }, 'roundingStep'],
      [
        'a coefficient below 1.0',
        { distanceCoeffPermille: 900 },
        'distanceCoeffPermille',
      ],
      ['a fractional price', { basePrice: 8000.5 }, 'basePrice'],
    ])('400 validation_error for %s', async (_t, over, field) => {
      const res = await staff('put', PATH)
        .send({ ...body, ...over })
        .expect(400);
      expect(res.body.code).toBe('validation_error');
      expect(res.body.fields).toEqual(
        expect.arrayContaining([expect.objectContaining({ field })]),
      );
    });

    it('a mode that prices by zone with an active zone without a price: 422 zone_price_required with the zones', async () => {
      ZONE_WHOLE.price = null;
      const res = await staff('put', PATH)
        .send({ ...body, pricingMode: 'zone_distance' })
        .expect(422);
      expect(res.body).toMatchObject({
        code: 'zone_price_required',
        details: { zoneIds: [ZONE_WHOLE.id] },
      });
      expect(settings[ORG_A].pricing_mode).toBe('zone');
      // A mode without zone prices does not need them
      await staff('put', PATH).send(body).expect(200);
    });

    it("another venue's id: 404; an operator: 403; no token: 401", async () => {
      await staff('get', `/organization/${ORG_B}/delivery-settings`).expect(
        404,
      );
      await staff('put', `/organization/${ORG_B}/delivery-settings`)
        .send(body)
        .expect(404);
      await staff('get', PATH, 'operator-a').expect(403);
      await staff('put', PATH, 'operator-a').send(body).expect(403);
      await staff('post', `${PATH}/check`, 'operator-a')
        .send({ distanceM: 1000, itemsSum: 0 })
        .expect(403);
      await request(app.getHttpServer()).get(PATH).expect(401);
      expect(settings[ORG_B].pricing_mode).toBe('zone');
    });
  });

  describe('POST /organization/:id/delivery-settings/check (the calculator)', () => {
    const PATH = `/organization/${ORG_A}/delivery-settings/check`;
    const distance = {
      pricingMode: 'distance',
      fixedPrice: 0,
      basePrice: 8000,
      includedKm: 3,
      perKmPrice: 2000,
      roundingStep: 1000,
      distanceCoeffPermille: 1300,
    };

    it('every step of the formula for settings from the body (section 5: distance, 4 km → 13 000)', async () => {
      const res = await staff('post', PATH)
        .send({ distanceM: 4000, itemsSum: 100000, settings: distance })
        .expect(200);
      expect(res.body).toEqual({
        rawM: 4000,
        dM: 5200,
        extraM: 2200,
        extra: 4400,
        base: 12400,
        feeBeforeFree: 13000,
        fee: 13000,
        isFree: false,
        freeRemaining: null,
        shortfall: 0,
        orderable: true,
      });
    });

    it('the saved settings and a zone from the body: free from the threshold, the shortfall', async () => {
      const res = await staff('post', PATH)
        .send({
          distanceM: 9000,
          itemsSum: 40000,
          zone: { price: 10000, minOrderSum: 50000, freeFromSum: 150000 },
        })
        .expect(200);
      expect(res.body).toMatchObject({
        fee: 10000,
        freeRemaining: 110000,
        shortfall: 10000,
        orderable: false,
      });
      expect(revalidate.addRevalidationJob).not.toHaveBeenCalled();
    });
  });

  describe('/branch/:id/delivery-zones', () => {
    const PATH = `/branch/${NEAR}/delivery-zones`;
    const drawn = (km: number, over: Record<string, unknown> = {}) => ({
      polygon: square(km, north(10)),
      price: 12000,
      ...over,
    });

    it('lists the zones in order with the warnings: overlapping drawn zones, a zone beyond the venue area', async () => {
      zones.push(
        zone({ polygon: square(1), position: 2, name: 'Внутри центра' }),
        zone({ polygon: square(1, north(30)), position: 3, name: 'Далеко' }),
      );
      const res = await staff('get', PATH).expect(200);
      expect(res.body.branchId).toBe(NEAR);
      expect(res.body.deliveryEnabled).toBe(true);
      expect(res.body.zones.map((z: { name: string }) => z.name)).toEqual([
        'Центр',
        'Вся зона доставки',
        'Внутри центра',
        'Далеко',
      ]);
      expect(res.body.zones[1]).toEqual({
        id: ZONE_WHOLE.id,
        name: 'Вся зона доставки',
        polygon: null,
        position: 1,
        price: 15000,
        minOrderSum: null,
        freeFromSum: null,
        isActive: true,
      });
      expect(res.body.warnings).toEqual([
        { code: 'zones_overlap', zoneIds: [ZONE_CENTRE.id, zones[3].id] },
        { code: 'zone_outside_area', zoneId: zones[4].id },
      ]);
    });

    it('adds a zone at the bottom, named "Зона N" when unnamed; caches and guest pages follow', async () => {
      const res = await staff('post', PATH).send(drawn(1)).expect(201);
      const added = res.body.zones[2];
      expect(added).toMatchObject({
        name: 'Зона 3',
        position: 2,
        price: 12000,
        minOrderSum: null,
        freeFromSum: null,
        isActive: true,
      });
      expect(added.polygon).toHaveLength(4);
      expect(invalidate).toHaveBeenCalledWith(ORG_A);
      expect(revalidate.addRevalidationJob).toHaveBeenCalledWith({
        tenantId: ORG_A,
        route: 'branches',
      });
    });

    it.each([
      ['too few points', square(1).slice(0, 2), 'too_few_points'],
      [
        'swapped lat and lng (outside Uzbekistan)',
        square(1).map(([lat, lng]) => [lng, lat]),
        'outside_uzbekistan',
      ],
      [
        'a crossing outline',
        [
          [41.2, 69.2],
          [41.3, 69.3],
          [41.3, 69.2],
          [41.2, 69.3],
        ],
        'self_intersection',
      ],
      [
        'more than 500 points',
        Array.from({ length: 501 }, (_, i) => [
          41.3 + 0.01 * Math.cos((2 * Math.PI * i) / 501),
          69.25 + 0.01 * Math.sin((2 * Math.PI * i) / 501),
        ]),
        'too_many_points',
      ],
    ])(
      '422 delivery_zone_invalid_polygon for %s',
      async (_t, polygon, code) => {
        const res = await staff('post', PATH)
          .send({ polygon, price: 1000 })
          .expect(422);
        expect(res.body).toMatchObject({
          code: 'delivery_zone_invalid_polygon',
          fields: [expect.objectContaining({ field: 'polygon', code })],
        });
        expect(zones).toHaveLength(3);
      },
    );

    it('one "whole delivery area" zone per branch: a second one is whole_area_exists', async () => {
      const res = await staff('post', PATH)
        .send({ polygon: null, price: 1000 })
        .expect(422);
      expect(res.body).toMatchObject({
        code: 'delivery_zone_invalid_polygon',
        fields: [
          expect.objectContaining({
            field: 'polygon',
            code: 'whole_area_exists',
          }),
        ],
      });
      // Another branch may have its own
      await staff('post', `/branch/${FAR}/delivery-zones`)
        .send(drawn(1))
        .expect(201);
    });

    it('at most 20 zones per branch: 409 delivery_zone_limit', async () => {
      for (let i = 2; i < 20; i++)
        zones.push(zone({ position: i, polygon: square(0.5, north(i)) }));
      const res = await staff('post', PATH).send(drawn(1)).expect(409);
      expect(res.body).toMatchObject({
        code: 'delivery_zone_limit',
        details: { limit: 20 },
      });
    });

    it('a mode that prices by zone: an active zone needs a price (422 zone_price_required); an inactive one does not', async () => {
      const res = await staff('post', PATH)
        .send(drawn(1, { price: null }))
        .expect(422);
      expect(res.body.code).toBe('zone_price_required');
      await staff('post', PATH)
        .send(drawn(1, { price: null, isActive: false }))
        .expect(201);
      // Mode fixed: the zone price is not used, none needed
      settings[ORG_A].pricing_mode = 'fixed';
      await staff('post', PATH)
        .send(drawn(2, { price: null }))
        .expect(201);
    });

    it('replaces a zone; the last active zone of a delivering branch cannot go (422 delivery_enabled_without_zone)', async () => {
      await staff('put', `${PATH}/${ZONE_CENTRE.id}`)
        .send({ name: 'Центр', polygon: square(3), price: 9000 })
        .expect(200);
      expect(ZONE_CENTRE).toMatchObject({ price: 9000, min_order_sum: null });

      const far = zones.find((z) => z.branch_id === FAR)!;
      const off = await staff('put', `/branch/${FAR}/delivery-zones/${far.id}`)
        .send({ polygon: null, price: 20000, isActive: false })
        .expect(422);
      expect(off.body.code).toBe('delivery_enabled_without_zone');
      await staff('delete', `/branch/${FAR}/delivery-zones/${far.id}`).expect(
        422,
      );
      expect(zones.find((z) => z.id === far.id)).toBeDefined();
      // NEAR keeps another active zone: one may go
      const res = await staff('delete', `${PATH}/${ZONE_CENTRE.id}`).expect(
        200,
      );
      expect(res.body.zones.map((z: { id: string }) => z.id)).toEqual([
        ZONE_WHOLE.id,
      ]);
      // A branch with delivery off may lose its last zone
      branches.find((b) => b.id === FAR)!.delivery_enabled = false;
      await staff('delete', `/branch/${FAR}/delivery-zones/${far.id}`).expect(
        200,
      );
    });

    it('PUT …/order sets the order of every zone once; anything else is 400 validation_error', async () => {
      const res = await staff('put', `${PATH}/order`)
        .send({ ids: [ZONE_WHOLE.id, ZONE_CENTRE.id] })
        .expect(200);
      expect(res.body.zones.map((z: { id: string }) => z.id)).toEqual([
        ZONE_WHOLE.id,
        ZONE_CENTRE.id,
      ]);
      for (const ids of [
        [ZONE_WHOLE.id],
        [ZONE_WHOLE.id, ZONE_WHOLE.id],
        [ZONE_WHOLE.id, randomUUID()],
      ]) {
        const bad = await staff('put', `${PATH}/order`)
          .send({ ids })
          .expect(400);
        expect(bad.body.code).toBe('validation_error');
      }
    });

    it("another venue's branch or an unknown zone: 404; an operator: 403; nothing written", async () => {
      const other = `/branch/${OTHER}/delivery-zones`;
      await staff('get', other).expect(404);
      await staff('post', other).send(drawn(1)).expect(404);
      await staff('put', `${PATH}/${randomUUID()}`).send(drawn(1)).expect(404);
      await staff('delete', `${PATH}/${randomUUID()}`).expect(404);
      await staff('get', PATH, 'operator-a').expect(403);
      await staff('post', PATH, 'operator-a').send(drawn(1)).expect(403);
      await staff('put', `${PATH}/order`, 'operator-a')
        .send({ ids: [] })
        .expect(403);
      await staff('put', `${PATH}/${ZONE_CENTRE.id}`, 'operator-a')
        .send(drawn(1))
        .expect(403);
      await staff('delete', `${PATH}/${ZONE_CENTRE.id}`, 'operator-a').expect(
        403,
      );
      expect(zones).toHaveLength(3);
      expect(invalidate).not.toHaveBeenCalled();
    });
  });
});
