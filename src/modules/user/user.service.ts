import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../_prisma/prisma.service';
import { UpdateUserDto } from './dto';
import { FileService } from '../file/file.service';
import { AppException } from 'src/infra/errors/app-exception';
import {
  STAFF_USER_INCLUDE,
  toStaffUser,
} from 'src/infra/helper/auth/staff-user';

@Injectable()
export class UserService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly fileService: FileService,
  ) {}

  async findOne(id: string) {
    const user = await this.prismaService.user.findUnique({
      where: { id },
      include: STAFF_USER_INCLUDE,
    });
    return user ? toStaffUser(user) : null;
  }

  async findById(id: string) {
    const user = await this.prismaService.user.findUnique({
      where: { id },
      include: { avatar: true },
    });
    return user;
  }

  async update(id: string, data: UpdateUserDto, file?: Express.Multer.File) {
    // Named columns only: a body never reaches Prisma as is (a nested relation input wrote into other venues, B-01)
    const fields: Prisma.userUncheckedUpdateInput = {
      email: data.email,
      first_name: data.first_name,
      last_name: data.last_name,
    };
    if (file) {
      const newAvatar = await this.updateImage(file, id);
      fields.avatar_id = newAvatar.id;
      fields.url = newAvatar.url;
    }

    const user = await this.prismaService.user.update({
      where: { id },
      data: fields,
      include: { avatar: true }, // agar file ma'lumotini ham qaytarmoqchi bo'lsangiz
    });
    return toStaffUser(user);
  }

  /**
   * Deletes a staff account. The owner of a venue is refused (409 owner_has_organization): the venue would stay
   * open with nobody to manage it. Deleting the venue (DELETE /organization/:id) takes the account with it.
   */
  async delete(id: string) {
    return toStaffUser(
      await this.prismaService.$transaction(async (tx) => {
        const user = await tx.user.findUnique({
          where: { id },
          select: { membership: { select: { role: true } } },
        });
        if (user?.membership?.role === 'owner')
          throw new AppException('owner_has_organization');
        return tx.user.delete({ where: { id } });
      }),
    );
  }

  async updateImage(file: Express.Multer.File, id: string) {
    const data = await this.findById(id);
    const avatar = await this.fileService.updateFile(
      data?.avatar?.id || '',
      file,
    );
    return avatar;
  }

  async deleteImage(id: string) {
    const data = await this.findById(id);
    if (data?.avatar?.url) {
      await this.fileService.removeFile(data.avatar.id);
    }
  }
}
