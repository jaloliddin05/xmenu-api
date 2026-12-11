import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';
import { FileService } from './file.service';

/** A symlink can be made here (Windows without developer mode refuses: EPERM). */
function trySymlink(target: string, link: string, type?: 'dir' | 'file') {
  try {
    symlinkSync(target, link, type);
    return true;
  } catch {
    return false;
  }
}

describe('FileService: disk deletes stay inside uploads (B-01)', () => {
  let base: string;
  let root: string;
  let secret: string;
  const service = new FileService({} as never);

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'xmenu-files-'));
    root = join(base, 'uploads');
    mkdirSync(join(root, 'image'), { recursive: true });
    secret = join(base, 'secret.txt');
    writeFileSync(secret, 'keep me');
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('deletes a file inside uploads', async () => {
    const own = join(root, 'image', 'a.png');
    writeFileSync(own, 'x');
    expect(await service.deleteFileWithFs(own, root)).toBe(true);
    expect(existsSync(own)).toBe(false);
  });

  it.each([
    ['an absolute path elsewhere', () => secret],
    ['a relative path climbing out', () => relative(process.cwd(), secret)],
    [
      'uploads/.. traversal',
      () => join(root, 'image', '..', '..', 'secret.txt'),
    ],
    ['the uploads directory itself', () => root],
  ])('refuses %s', async (_name, path) => {
    expect(await service.deleteFileWithFs(path(), root)).toBe(false);
    expect(existsSync(secret)).toBe(true);
    expect(existsSync(root)).toBe(true);
  });

  it('refuses a directory inside uploads', async () => {
    expect(await service.deleteFileWithFs(join(root, 'image'), root)).toBe(
      false,
    );
    expect(existsSync(join(root, 'image'))).toBe(true);
  });

  it('a missing file is not an error', async () => {
    expect(await service.deleteFileWithFs(join(root, 'gone.png'), root)).toBe(
      false,
    );
  });

  it('refuses a symlink inside uploads that points outside', async () => {
    const link = join(root, 'image', 'link.png');
    if (!trySymlink(secret, link, 'file')) return; // no symlink rights on this machine
    expect(await service.deleteFileWithFs(link, root)).toBe(false);
    expect(existsSync(secret)).toBe(true);
    expect(existsSync(link)).toBe(true);
  });

  it('refuses a file reached through a linked directory outside uploads', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    const victim = join(outside, 'v.png');
    writeFileSync(victim, 'x');
    const linkedDir = join(root, 'image', 'linked');
    if (
      !trySymlink(outside, linkedDir, 'dir') &&
      !trySymlink(outside, linkedDir, 'junction' as never)
    )
      return;
    expect(await service.deleteFileWithFs(join(linkedDir, 'v.png'), root)).toBe(
      false,
    );
    expect(existsSync(victim)).toBe(true);
  });
});

describe('FileService.updateFile writes only the new url and path', () => {
  it('keeps the row id and never copies other columns', async () => {
    const updates: unknown[] = [];
    const prisma = {
      file: {
        findUnique: async () => ({
          id: 'f1',
          url: '/old.png',
          path: '/etc/passwd',
          extra: 'x',
        }),
        update: async (args: unknown) => {
          updates.push(args);
          return {};
        },
      },
    };
    const service = new FileService(prisma as never);
    const deleted: string[] = [];
    jest
      .spyOn(service, 'deleteFileWithFs')
      .mockImplementation(async (p: string) => {
        deleted.push(p);
        return false;
      });
    await service.updateFile('f1', {
      path: join('uploads', 'image', 'profile', 'n.png'),
    } as Express.Multer.File);
    expect(updates).toEqual([
      {
        where: { id: 'f1' },
        data: {
          url: ['', 'image', 'profile', 'n.png'].join(sep),
          path: join('uploads', 'image', 'profile', 'n.png'),
        },
      },
    ]);
    // the old path goes through the guarded delete, which refuses anything outside uploads
    expect(deleted).toEqual(['/etc/passwd']);
  });
});
