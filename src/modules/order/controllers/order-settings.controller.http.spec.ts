import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { createHttpApp, staffToken } from 'src/infra/testing/http-app.fake';
import { PLATFORM_ORDER_SETTINGS } from 'src/modules/organization/domain/platform-defaults';
import { RevalidateService } from 'src/modules/revalidate-queue/revalidate.service';
import { OrderSettingsService } from '../services/order-settings.service';
import { OrderSettingsController } from './order-settings.controller';

const ORG = '11111111-1111-4111-8111-111111111111';

describe('GET/PUT /order-settings: payment methods at delivery (W13-05, W13F-04)', () => {
  let app: INestApplication;
  let row: Record<string, unknown>;
  let providers: string[];
  const owner = `Bearer ${staffToken('owner')}`;

  beforeAll(async () => {
    const prisma = {
      $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn(prisma),
      ),
      $queryRaw: jest.fn(async () => []),
      organization_payment_provider: {
        findMany: jest.fn(async () =>
          providers.map((provider) => ({ provider })),
        ),
      },
      organization_order_settings: {
        findUnique: jest.fn(async () => ({ ...row })),
        update: jest.fn(async ({ data }) => {
          for (const [k, v] of Object.entries(data))
            if (v !== undefined) row[k] = v;
          return row;
        }),
      },
    };
    app = await createHttpApp(
      {
        controllers: [OrderSettingsController],
        providers: [
          OrderSettingsService,
          { provide: PrismaService, useValue: prisma },
          {
            provide: RevalidateService,
            useValue: { addRevalidationJob: jest.fn(async () => undefined) },
          },
        ],
      },
      [{ id: 'owner', role: 'owner', organization: { id: ORG } }],
    );
  });
  afterAll(() => app.close());

  beforeEach(() => {
    row = { organization_id: ORG, ...PLATFORM_ORDER_SETTINGS };
    providers = [];
    app.get(OrderSettingsService).invalidate(ORG);
  });

  const put = (body: object) =>
    request(app.getHttpServer())
      .put('/order-settings')
      .set('Authorization', owner)
      .send(body);

  it('a new venue takes cash only', async () => {
    const res = await request(app.getHttpServer())
      .get('/order-settings')
      .set('Authorization', owner)
      .expect(200);
    expect(res.body.deliveryPayment).toEqual({
      cash: true,
      online: false,
    });
  });

  it('card is no longer a method: accepted from an old dashboard, ignored, never answered (docs/PAYMENTS.md)', async () => {
    providers = ['click'];
    const res = await put({
      deliveryPayment: { cash: false, card: true, online: true },
    }).expect(200);
    expect(res.body.deliveryPayment).toEqual({ cash: false, online: true });
    expect(row).toMatchObject({
      delivery_pay_cash: false,
      delivery_pay_online: true,
    });
    expect(row).not.toHaveProperty('delivery_pay_card');
    // card alone leaves nothing: refused like every switch off
    const off = await put({
      deliveryPayment: { cash: false, card: true, online: false },
    }).expect(400);
    expect(off.body.fields).toEqual([
      expect.objectContaining({ code: 'delivery_payment_required' }),
    ]);
  });

  it('online without a connected provider: 400 invalid_settings with a field code, nothing saved', async () => {
    const res = await put({
      deliveryPayment: { cash: true, card: false, online: true },
    }).expect(400);
    expect(res.body).toMatchObject({
      code: 'invalid_settings',
      fields: [
        {
          field: 'deliveryPayment.online',
          code: 'online_payment_not_connected',
        },
      ],
    });
    expect(row.delivery_pay_online).toBe(false);

    providers = ['click'];
    await put({
      deliveryPayment: { cash: true, card: false, online: true },
    }).expect(200);
    expect(row.delivery_pay_online).toBe(true);
  });

  it('every method off: 400 delivery_payment_required', async () => {
    const res = await put({
      deliveryPayment: { cash: false, card: false, online: false },
    }).expect(400);
    expect(res.body.fields).toEqual([
      expect.objectContaining({
        field: 'deliveryPayment',
        code: 'delivery_payment_required',
      }),
    ]);
  });

  it('only external services with cash: 400 on courierMode, nothing saved; the venue row is locked', async () => {
    await put({
      deliveryPayment: { cash: true, card: true, online: false },
    }).expect(200);
    const res = await put({ courierMode: 'external' }).expect(400);
    expect(res.body).toMatchObject({
      code: 'invalid_settings',
      fields: [
        { field: 'courierMode', code: 'delivery_payment_none_available' },
      ],
    });
    expect(row.courier_mode).toBe('own');
    expect(
      (app.get(PrismaService).$queryRaw as jest.Mock).mock.calls
        .at(-1)[0]
        .join('?'),
    ).toContain('FOR UPDATE');

    // online with a provider makes external services possible
    providers = ['payme'];
    await put({
      courierMode: 'external',
      deliveryPayment: { cash: true, card: true, online: true },
    }).expect(200);
    expect(row.courier_mode).toBe('external');
  });

  it('only online after its provider was disabled: saving the same switches is refused, adding cash fixes it', async () => {
    row.delivery_pay_cash = false;
    row.delivery_pay_online = true;
    const res = await put({
      deliveryPayment: { cash: false, card: false, online: true },
    }).expect(400);
    expect(res.body.fields).toEqual([
      expect.objectContaining({
        field: 'deliveryPayment',
        code: 'delivery_payment_none_available',
      }),
    ]);
    await put({
      deliveryPayment: { cash: true, card: false, online: true },
    }).expect(200);
  });

  it('other settings save without the payment check', async () => {
    row.courier_mode = 'external';
    await put({ doorWaitMinutes: 15 }).expect(200);
    expect(row.door_wait_minutes).toBe(15);
  });

  it('a partial or non-boolean switch is a validation error', async () => {
    const res = await put({ deliveryPayment: { cash: true } }).expect(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('the kitchen queue: off for a new venue, switched on and off, a boolean only', async () => {
    const get = () =>
      request(app.getHttpServer())
        .get('/order-settings')
        .set('Authorization', owner)
        .expect(200);
    expect((await get()).body.trackPreparation).toBe(false);
    expect(
      (await put({ trackPreparation: true }).expect(200)).body,
    ).toMatchObject({
      trackPreparation: true,
    });
    expect(row.track_preparation).toBe(true);
    await put({ trackPreparation: false }).expect(200);
    expect((await get()).body.trackPreparation).toBe(false);
    expect((await put({ trackPreparation: 'yes' })).status).toBe(400);
  });
});
