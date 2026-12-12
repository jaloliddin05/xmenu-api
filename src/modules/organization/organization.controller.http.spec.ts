import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createHttpApp, staffToken } from 'src/infra/testing/http-app.fake';
import { PrismaService } from '../_prisma/prisma.service';
import { FileService } from '../file/file.service';
import { RevalidateService } from '../revalidate-queue/revalidate.service';
import { TelegramBotProfileService } from '../telegram/telegram-bot-profile.service';
import { TenantService } from '../tenant/tenant.service';
import { PosSyncQueue } from '../pos/services/pos-sync.queue';
import { StaffSidDenylist } from '../auth/session/staff-sid-denylist';
import { OrganizationController } from './organization.controller';
import { OrganizationService } from './services/organization.service';

const OWNER = 'user-owner-a';
const ORG_A = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ORG_B = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';

const ROW = {
  id: ORG_A,
  name: 'Cafe A',
  slug: 'cafe-a',
  type: 'cafe',
  is_active: true,
};

/** Records every organization write that reaches Prisma. */
class FakePrisma {
  readonly writes: unknown[] = [];
  organization = {
    findUnique: async () => ({ ...ROW, logo: null, banner: null }),
    findFirst: async () => null,
    update: async (args: { data: Record<string, unknown> }) => {
      this.writes.push(args.data);
      return ROW;
    },
  };
  organization_translation = { findMany: async () => [] };
}

// Nested Prisma input in the body (audit B-01): never a write, always 400 on the unknown field
const NESTED_BODIES: [string, string, Record<string, unknown>][] = [
  ['logo', 'create a file row', { logo: { create: { url: 'x', path: 'x' } } }],
  [
    'logo',
    'point the file at any path',
    { logo: { update: { path: '/etc/passwd' } } },
  ],
  [
    'logo',
    'move the file to a foreign venue',
    { logo: { update: { organization_logo: { connect: { id: ORG_B } } } } },
  ],
  [
    'banner',
    'write into the user behind a file',
    { banner: { update: { user: { create: { phone: '998900000009' } } } } },
  ],
  ['banner', 'connect any file', { banner: { connect: { id: 'file-of-b' } } }],
];

describe('PUT /organization/:id: the body never carries Prisma relations (B-01)', () => {
  let app: INestApplication;
  let prisma: FakePrisma;

  beforeEach(async () => {
    prisma = new FakePrisma();
    app = await createHttpApp(
      {
        controllers: [OrganizationController],
        providers: [
          OrganizationService,
          FileService,
          { provide: PrismaService, useValue: prisma },
          { provide: TenantService, useValue: { invalidate: () => undefined } },
          {
            provide: RevalidateService,
            useValue: { addRevalidationJob: async () => undefined },
          },
          {
            provide: TelegramBotProfileService,
            useValue: { syncMenuButton: async () => undefined },
          },
          { provide: PosSyncQueue, useValue: {} },
          { provide: StaffSidDenylist, useValue: {} },
        ],
      },
      [{ id: OWNER, organization: { id: ORG_A } }],
    );
  });
  afterEach(() => app.close());

  const put = (id = ORG_A) =>
    request(app.getHttpServer())
      .put(`/organization/${id}`)
      .set('Authorization', `Bearer ${staffToken(OWNER)}`);

  it.each(NESTED_BODIES)('JSON %s: %s → 400', async (field, _name, body) => {
    const res = await put().send(body);
    // On failure the report shows what reached Prisma
    expect({ status: res.status, writes: prisma.writes }).toEqual({
      status: 400,
      writes: [],
    });
    expect(res.body).toMatchObject({ code: 'validation_error' });
    expect(res.body.fields).toEqual([
      expect.objectContaining({ field, code: 'unknown_field' }),
    ]);
    expect(prisma.writes).toEqual([]);
  });

  it('multipart text field logo[update][path] → 400', async () => {
    const res = await put()
      .field('name', 'Cafe A')
      .field('logo[update][path]', '/etc/passwd');
    expect({ status: res.status, writes: prisma.writes }).toEqual({
      status: 400,
      writes: [],
    });
    expect(res.body.fields).toEqual([
      expect.objectContaining({ code: 'unknown_field' }),
    ]);
    expect(prisma.writes).toEqual([]);
  });

  it('writes only the named venue fields', async () => {
    const res = await put().send({ name: 'Cafe A2', type: 'cafe' });
    expect(res.status).toBe(200);
    expect(prisma.writes).toEqual([{ name: 'Cafe A2', type: 'cafe' }]);
  });

  it('a foreign venue is 404 before anything is written', async () => {
    const res = await put(ORG_B).send({ name: 'Hacked' });
    expect(res.status).toBe(404);
    expect(prisma.writes).toEqual([]);
  });
});
