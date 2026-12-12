import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHttpApp, staffToken } from 'src/infra/testing/http-app.fake';
import { OrderBoardService } from '../services/order-board.service';
import { OrderStaffService } from '../services/order-staff.service';
import { OrderRefundService } from '../services/order-refund.service';
import { StaffOrderController } from './staff-order.controller';

/** GET /order: the query is validated before the service sees it. */
const ORG = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';

describe('GET /order query', () => {
  let app: INestApplication;
  const list = jest.fn(async () => ({ items: [], nextCursor: null }));

  beforeAll(async () => {
    app = await createHttpApp(
      {
        controllers: [StaffOrderController],
        providers: [
          { provide: OrderStaffService, useValue: { list } },
          { provide: OrderBoardService, useValue: {} },
          { provide: OrderRefundService, useValue: {} },
        ],
      },
      [{ id: 'operator', role: 'operator', organization: { id: ORG } }],
    );
  });
  afterAll(() => app.close());
  beforeEach(() => list.mockClear());

  const get = (query: string) =>
    request(app.getHttpServer())
      .get(`/order${query}`)
      .set('Authorization', `Bearer ${staffToken('operator')}`);

  it.each(['abc', '1.5', '0', '101', '-3'])(
    'limit=%s is a 400 validation_error on the limit field',
    async (limit) => {
      const res = await get(`?limit=${limit}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('validation_error');
      expect([
        ...new Set(res.body.fields.map((f: { field: string }) => f.field)),
      ]).toEqual(['limit']);
      expect(list).not.toHaveBeenCalled();
    },
  );

  it.each(['branchId', 'courierId', 'cursor'])(
    '%s that is not a uuid is a 400',
    async (name) => {
      const res = await get(`?${name}=nope`);
      expect(res.status).toBe(400);
      expect(res.body.fields[0].field).toBe(name);
    },
  );

  it('finished other than today is a 400', async () => {
    const res = await get('?finished=week');
    expect(res.status).toBe(400);
    expect(res.body.fields[0].field).toBe('finished');
  });

  it('an unknown parameter is a 400', async () => {
    expect((await get('?page=2')).status).toBe(400);
  });

  it('passes the parsed query to the service; blank values count as not sent', async () => {
    const res = await get(
      `?status=accepted,bogus&branchId=${ID}&limit=50&cursor=${ID}&finished=today&unassigned=true&posState=`,
    );
    expect(res.status).toBe(200);
    expect(list).toHaveBeenCalledWith(ORG, {
      statuses: ['accepted'],
      branchId: ID,
      courierId: undefined,
      unassigned: true,
      posStates: [],
      finished: 'today',
      cursor: ID,
      limit: 50,
    });
  });

  it('no query at all is fine', async () => {
    expect((await get('')).status).toBe(200);
  });
});
