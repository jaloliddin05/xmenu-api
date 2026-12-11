import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHttpApp, staffToken } from 'src/infra/testing/http-app.fake';
import { PrismaService } from '../_prisma/prisma.service';
import { FileService } from '../file/file.service';
import { UserController } from './user.controller';
import { UserService } from './user.service';

const OPERATOR = 'user-operator-a';
const ORG_A = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ORG_B = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';

/** Records every write that reaches Prisma. */
class FakePrisma {
  readonly writes: unknown[] = [];
  readonly fileWrites: unknown[] = [];
  user = {
    findUnique: async () => ({ id: OPERATOR, avatar: null }),
    update: async (args: { data: Record<string, unknown> }) => {
      this.writes.push(args.data);
      return {
        id: OPERATOR,
        phone: '998900000001',
        email: null,
        first_name: 'Op',
        last_name: null,
        url: null,
        isActive: true,
        created_at: new Date(0),
        avatar_id: null,
        avatar: null,
      };
    },
  };
  file = {
    findUnique: async () => null,
    create: async (args: { data: unknown }) => {
      this.fileWrites.push(args.data);
      return { id: 'file-1', url: '/x', path: 'x' };
    },
    update: async (args: { data: unknown }) => {
      this.fileWrites.push(args.data);
      return { id: 'file-1', url: '/x', path: 'x' };
    },
  };
}

// Nested Prisma input in the body (audit B-01): never a write, always 400 on the unknown field
const NESTED_BODIES: [string, Record<string, unknown>][] = [
  ['create a file row', { avatar: { create: { url: 'x', path: 'x' } } }],
  [
    'point the file at any path',
    { avatar: { update: { path: '/app/dist/main.js' } } },
  ],
  [
    'connect a foreign venue logo',
    { avatar: { update: { organization_logo: { connect: { id: ORG_B } } } } },
  ],
  [
    'write into a foreign venue',
    {
      avatar: {
        update: {
          organization_logo: {
            update: {
              slug: 'taken-over',
              members: { create: { user_id: OPERATOR, role: 'owner' } },
            },
          },
        },
      },
    },
  ],
  ['connect any file', { avatar: { connect: { id: 'file-of-b' } } }],
];

describe('PUT /user/:id: the body never carries Prisma relations (B-01)', () => {
  let app: INestApplication;
  let prisma: FakePrisma;

  beforeEach(async () => {
    prisma = new FakePrisma();
    app = await createHttpApp(
      {
        controllers: [UserController],
        providers: [
          UserService,
          FileService,
          { provide: PrismaService, useValue: prisma },
        ],
      },
      [{ id: OPERATOR, role: 'operator', organization: { id: ORG_A } }],
    );
  });
  afterEach(() => app.close());

  const put = () =>
    request(app.getHttpServer())
      .put(`/user/${OPERATOR}`)
      .set('Authorization', `Bearer ${staffToken(OPERATOR)}`);

  it.each(NESTED_BODIES)('JSON: %s → 400', async (_name, body) => {
    const res = await put().send(body);
    // On failure the report shows what reached Prisma
    expect({ status: res.status, writes: prisma.writes }).toEqual({
      status: 400,
      writes: [],
    });
    expect(res.body).toMatchObject({ code: 'validation_error' });
    expect(res.body.fields).toEqual([
      expect.objectContaining({ field: 'avatar', code: 'unknown_field' }),
    ]);
    expect(prisma.writes).toEqual([]);
    expect(prisma.fileWrites).toEqual([]);
  });

  it('multipart text field avatar[update][path] → 400', async () => {
    const res = await put()
      .field('first_name', 'Op')
      .field('avatar[update][path]', '/app/dist/main.js');
    expect({ status: res.status, writes: prisma.writes }).toEqual({
      status: 400,
      writes: [],
    });
    expect(res.body.fields).toEqual([
      expect.objectContaining({ code: 'unknown_field' }),
    ]);
    expect(prisma.writes).toEqual([]);
  });

  it('urlencoded avatar[connect][id] → 400', async () => {
    const res = await put().type('form').send('avatar[connect][id]=file-of-b');
    expect({ status: res.status, writes: prisma.writes }).toEqual({
      status: 400,
      writes: [],
    });
    expect(prisma.writes).toEqual([]);
  });

  it('writes only the named profile fields', async () => {
    const res = await put().send({ first_name: 'Op', email: 'a@b.uz' });
    expect(res.status).toBe(200);
    expect(prisma.writes).toEqual([{ first_name: 'Op', email: 'a@b.uz' }]);
  });
});
