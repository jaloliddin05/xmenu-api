import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHttpApp, staffToken } from 'src/infra/testing/http-app.fake';
import { CategoryController } from '../category/category.controller';
import { CategoryService } from '../category/services/category.service';
import { ProductController } from './controllers/product.controller';
import { ProductService } from './services/product.service';

const OWNER = 'user-owner-a';
const ORG_A = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';

// PATCH …/activate took is_active straight from the body: a string or an object reached Prisma and gave 500 (N-01)
describe('PATCH /category/:id/activate and /product/:id/activate (N-01)', () => {
  let app: INestApplication;
  const writes: { kind: string; value: unknown }[] = [];

  beforeEach(async () => {
    writes.length = 0;
    const record = (kind: string) => async (_id: string, value: unknown) => {
      writes.push({ kind, value });
      return { id: 'x', is_active: value };
    };
    app = await createHttpApp(
      {
        controllers: [CategoryController, ProductController],
        providers: [
          {
            provide: CategoryService,
            useValue: { updateIsActive: record('category') },
          },
          {
            provide: ProductService,
            useValue: { updateIsActive: record('product') },
          },
        ],
      },
      [{ id: OWNER, organization: { id: ORG_A } }],
    );
  });
  afterEach(() => app.close());

  const patch = (path: string, body: unknown) =>
    request(app.getHttpServer())
      .patch(path)
      .set('Authorization', `Bearer ${staffToken(OWNER)}`)
      .send(body as object);

  describe.each(['category', 'product'])('%s', (kind) => {
    const path = `/${kind}/item-1/activate`;

    it.each([true, false])('is_active %p is written', async (value) => {
      const res = await patch(path, { is_active: value });
      expect(res.status).toBe(200);
      expect(writes).toEqual([{ kind, value }]);
    });

    it.each([
      ['a string', { is_active: 'yes' }],
      ['an object', { is_active: { not: null } }],
      ['nothing', {}],
      ['an unknown field', { is_active: true, organization_id: ORG_A }],
    ])('%s → 400 validation_error, nothing written', async (_name, body) => {
      const res = await patch(path, body);
      expect(res.status).toBe(400);
      expect((res.body as { code: string }).code).toBe('validation_error');
      expect(writes).toEqual([]);
    });
  });
});
