import {
  FakeMenuPrisma,
  seedTwoTenants,
} from 'src/modules/_prisma/menu-prisma.fake';
import { OrganizationController } from './organization.controller';
import { OrganizationService } from './services/organization.service';

describe('Organization endpoints: own organization only (IDOR)', () => {
  let db: FakeMenuPrisma;
  let t: ReturnType<typeof seedTwoTenants>;
  let files: { updateFile: jest.Mock; removeFile: jest.Mock };
  let revalidate: { addRevalidationJob: jest.Mock };
  let tenants: { invalidate: jest.Mock };
  let controller: OrganizationController;
  let req: { user: { organization: { id: string; slug: string } } };
  let theirTr: { id: string };

  beforeEach(() => {
    db = new FakeMenuPrisma();
    t = seedTwoTenants(db);
    db.seed('organization_translation', {
      organization_id: t.mine.org.id,
      lang: 'ru',
      description: 'мы',
    });
    theirTr = db.seed('organization_translation', {
      organization_id: t.theirs.org.id,
      lang: 'ru',
      description: 'они',
    });
    files = {
      updateFile: jest.fn(async () => ({ id: 'file-new' })),
      removeFile: jest.fn(),
    };
    revalidate = { addRevalidationJob: jest.fn() };
    tenants = { invalidate: jest.fn() };
    controller = new OrganizationController(
      new OrganizationService(
        db as any,
        files as any,
        revalidate as any,
        tenants as any,
        { syncMenuButton: jest.fn() } as any,
      ),
    );
    req = { user: { organization: { id: t.mine.org.id, slug: 'mine' } } };
  });

  async function refused(p: Promise<unknown>) {
    await expect(p).rejects.toMatchObject({ code: 'not_found' });
    expect(db.log).toEqual([]);
    expect(files.updateFile).not.toHaveBeenCalled();
    expect(revalidate.addRevalidationJob).not.toHaveBeenCalled();
    expect(tenants.invalidate).not.toHaveBeenCalled();
  }

  it('no longer lists every organization', () => {
    expect((controller as any).findAll).toBeUndefined();
  });

  it('reads mine and 404s on theirs', async () => {
    await expect(controller.findOne(t.mine.org.id, req)).resolves.toMatchObject(
      { id: t.mine.org.id },
    );
    await refused(controller.findOne(t.theirs.org.id, req));
  });

  it('refuses to update their organization, including its logo', async () => {
    await refused(
      controller.update(
        t.theirs.org.id,
        { name: 'pwned' } as any,
        { logo: [{} as any] },
        req,
      ),
    );
    expect(
      db.data.organization.find((o) => o.id === t.theirs.org.id)?.name,
    ).toBe('Theirs');
  });

  it('refuses their translation ids in my update', async () => {
    await refused(
      controller.update(
        t.mine.org.id,
        {
          translations: [{ id: theirTr.id, lang: 'ru', description: 'hijack' }],
        } as any,
        {},
        req,
      ),
    );
  });

  it('refuses to delete their organization', async () => {
    await refused(controller.remove(t.theirs.org.id, req));
    expect(db.data.organization.some((o) => o.id === t.theirs.org.id)).toBe(
      true,
    );
  });

  it('still updates my own organization', async () => {
    await controller.update(t.mine.org.id, { name: 'Mine 2' } as any, {}, req);
    expect(db.data.organization.find((o) => o.id === t.mine.org.id)?.name).toBe(
      'Mine 2',
    );
  });

  it('drops the cached tenant after an update, so the new name applies at once', async () => {
    await controller.update(t.mine.org.id, { name: 'Mine 2' } as any, {}, req);
    expect(tenants.invalidate).toHaveBeenCalledWith(t.mine.org.id);
  });

  it('refuses to change their slug', async () => {
    await refused(controller.changeSlug(t.theirs.org.id, { slug: 'x-y' }, req));
    expect(
      db.data.organization.find((o) => o.id === t.theirs.org.id)?.slug,
    ).toBe('theirs');
  });
});

describe('Organization slug', () => {
  let db: FakeMenuPrisma;
  let t: ReturnType<typeof seedTwoTenants>;
  let controller: OrganizationController;
  let req: { user: { organization: { id: string; slug: string } } };
  let revalidate: { addRevalidationJob: jest.Mock };
  let tenants: { invalidate: jest.Mock };
  let botProfile: { syncMenuButton: jest.Mock };

  beforeEach(() => {
    db = new FakeMenuPrisma();
    t = seedTwoTenants(db);
    revalidate = { addRevalidationJob: jest.fn() };
    tenants = { invalidate: jest.fn() };
    botProfile = { syncMenuButton: jest.fn() };
    controller = new OrganizationController(
      new OrganizationService(
        db as any,
        { updateFile: jest.fn(), removeFile: jest.fn() } as any,
        revalidate as any,
        tenants as any,
        botProfile as any,
      ),
    );
    req = { user: { organization: { id: t.mine.org.id, slug: 'mine' } } };
  });

  const slugOf = (id: string) =>
    db.data.organization.find((o) => o.id === id)?.slug;

  it('409s a slug another venue already has, and changes nothing', async () => {
    await expect(
      controller.changeSlug(t.mine.org.id, { slug: 'theirs' }, req),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'slug_taken' },
    });
    expect(slugOf(t.mine.org.id)).toBe('mine');
    expect(db.log).toEqual([]);
  });

  it('my current slug changes nothing', async () => {
    await expect(
      controller.changeSlug(t.mine.org.id, { slug: 'mine' }, req),
    ).resolves.toEqual({ slug: 'mine' });
    expect(db.log).toEqual([]);
    expect(revalidate.addRevalidationJob).not.toHaveBeenCalled();
    expect(botProfile.syncMenuButton).not.toHaveBeenCalled();
  });

  it('a free slug: changed, cached tenant dropped, both addresses revalidated, bot menu button synced', async () => {
    await expect(
      controller.changeSlug(t.mine.org.id, { slug: 'mine-2' }, req),
    ).resolves.toEqual({ slug: 'mine-2' });
    expect(slugOf(t.mine.org.id)).toBe('mine-2');
    expect(tenants.invalidate).toHaveBeenCalledWith(t.mine.org.id);
    expect(revalidate.addRevalidationJob).toHaveBeenCalledWith({
      tenantId: t.mine.org.id,
      route: 'organization',
      slug: 'mine-2',
      oldSlug: 'mine',
    });
    expect(botProfile.syncMenuButton).toHaveBeenCalledWith(t.mine.org.id);
  });

  it('turns a unique-index race into 409', async () => {
    const { Prisma } = jest.requireActual('@prisma/client');
    jest.spyOn((db as any).organization, 'update').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(
      controller.changeSlug(t.mine.org.id, { slug: 'fresh' }, req),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('check-slug: 400 on an invalid slug, otherwise whether it is taken', async () => {
    for (const slug of ['a/b', '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e', 'ab']) {
      await expect(controller.checkSlug(slug)).rejects.toMatchObject({
        status: 400,
        response: { code: 'invalid_slug' },
      });
    }
    await expect(controller.checkSlug('theirs')).resolves.toEqual({
      exists: true,
    });
    await expect(controller.checkSlug('free-one')).resolves.toEqual({
      exists: false,
    });
  });
});
