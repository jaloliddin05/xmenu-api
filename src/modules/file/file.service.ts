import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import { isAbsolute, relative, resolve } from 'path';
import { PrismaService } from '../_prisma/prisma.service';
import { errorMessage } from 'src/infra/helper/error-text';

/** The uploads directory (the same one configureStatic serves). */
export const uploadsRoot = (): string => resolve(process.cwd(), 'uploads');

/** `target` lies strictly inside `root` (both resolved, absolute). */
const isInside = (root: string, target: string): boolean => {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

@Injectable()
export class FileService {
  private readonly logger = new Logger(FileService.name);

  constructor(private readonly prismaService: PrismaService) {}

  async uploadFile(file: Express.Multer.File) {
    const url = file.path.split('uploads')[1];
    const path = file.path;

    return await this.prismaService.file.create({ data: { url, path } });
  }

  async removeFile(id: string) {
    const file = await this.prismaService.file.findUnique({ where: { id } });
    await this.prismaService.file.delete({ where: { id } });
    // Pictures copied from the POS share one file on disk (by content hash): keep it while used
    if (file?.path && !(await this.pathInUse(file.path))) {
      await this.deleteFileWithFs(file.path);
    }
  }

  /** Another file row still points at this path. */
  async pathInUse(path: string): Promise<boolean> {
    return (await this.prismaService.file.count({ where: { path } })) > 0;
  }

  /** Replaces the picture of a file row (or creates one); the path comes only from multer, never from a body. */
  async updateFile(id: string, file: Express.Multer.File) {
    const changedFile = id
      ? await this.prismaService.file.findUnique({ where: { id } })
      : null;

    if (changedFile?.path) {
      await this.deleteFileWithFs(changedFile.path);
    }

    const url = file.path.split('uploads')[1];
    const path = file.path;

    if (changedFile) {
      return await this.prismaService.file.update({
        where: { id },
        data: { url, path },
      });
    } else {
      return await this.prismaService.file.create({ data: { url, path } });
    }
  }

  /**
   * Deletes a stored upload from disk. Only a regular file inside the uploads directory is touched: a path that
   * leaves it (`..`, absolute elsewhere), a symlink, or a file whose real location is outside (a linked directory)
   * is refused with a warning. A missing file is fine. Never throws.
   */
  async deleteFileWithFs(path: string, root = uploadsRoot()): Promise<boolean> {
    try {
      const target = resolve(path);
      if (!isInside(root, target)) {
        this.logger.warn('File delete refused: the path is outside uploads');
        return false;
      }
      const stat = await fs.lstat(target);
      if (!stat.isFile()) {
        this.logger.warn('File delete refused: not a regular file');
        return false;
      }
      const [realRoot, realTarget] = await Promise.all([
        fs.realpath(root),
        fs.realpath(target),
      ]);
      if (!isInside(realRoot, realTarget)) {
        this.logger.warn('File delete refused: the file lies outside uploads');
        return false;
      }
      await fs.unlink(target);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT')
        this.logger.warn(`File delete failed: ${errorMessage(e)}`);
      return false;
    }
  }
}
