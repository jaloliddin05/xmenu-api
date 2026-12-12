import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  Put,
  HttpCode,
  HttpStatus,
  UseInterceptors,
  UploadedFiles,
  Req,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { OrganizationService } from './services/organization.service';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  MulterStorage,
  uploadLimits,
} from 'src/infra/helper/upload/multer-upload';
import UpdateOrganizationDto from './dto/update-organization.dto';
import { UpdateSlugDto } from './dto/update-slug.dto';
import { Public } from '../auth/decorators/public.decorator';
import {
  requireStaffOrganizationId,
  type StaffRequest,
} from 'src/infra/http/request-helpers';
import { isValidSlug, SLUG_RULE } from './domain/slug';
import { AppException } from 'src/infra/errors/app-exception';
import { StaffAccess } from 'src/modules/auth/access/staff-access.decorator';
import { StepUp } from 'src/modules/auth/step-up/step-up.decorator';

@ApiTags('Organization')
@ApiExtraModels(UpdateOrganizationDto)
@Controller('organization')
export class OrganizationController {
  constructor(private readonly organizationService: OrganizationService) {}

  @StaffAccess('venue', { orgParam: 'id' })
  @Get(':id')
  @ApiOperation({ summary: 'Method: get one (your own organization only)' })
  @HttpCode(HttpStatus.OK)
  async findOne(@Param('id') id: string, @Req() req: StaffRequest) {
    const organization = await this.organizationService.findOne(id);
    this.organizationService.assertOwn(
      organization.id,
      requireStaffOrganizationId(req),
    );
    return organization;
  }

  @Public()
  @Get('return-slug/:id')
  @ApiOperation({
    summary:
      'Slug of an active venue by organization id (UUID), as plain text; 404 otherwise',
  })
  @ApiOkResponse({ schema: { type: 'string', example: 'mant' } })
  @HttpCode(HttpStatus.OK)
  async getSlugById(@Param('id') id: string) {
    const slug = await this.organizationService.findActiveSlug(id);
    if (!slug)
      throw new AppException('not_found', {
        message: 'Organization not found',
      });
    return slug;
  }

  @StaffAccess('venue')
  @Post('check-slug')
  @ApiOperation({ summary: 'Slug mavjudligini tekshirish' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          example: 'burger-king',
          description: 'Tekshiriladigan slug nomi',
        },
      },
      required: ['slug'],
    },
  })
  async checkSlug(@Body('slug') slug: string) {
    if (!isValidSlug(slug))
      throw new AppException('invalid_slug', { message: `slug: ${SLUG_RULE}` });
    const exists = await this.organizationService.isSlugExists(slug);
    return { exists };
  }

  @StaffAccess('venue', { orgParam: 'id' })
  @Put('/:id')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Method: updating organization' })
  // Pictures are file parts only; a text field `logo` or `banner` is an unknown field (400)
  @ApiBody({
    schema: {
      allOf: [
        { $ref: getSchemaPath(UpdateOrganizationDto) },
        {
          type: 'object',
          properties: {
            logo: { type: 'string', format: 'binary' },
            banner: { type: 'string', format: 'binary' },
          },
        },
      ],
    },
  })
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'banner', maxCount: 1 },
        { name: 'logo', maxCount: 1 },
      ],
      {
        storage: MulterStorage('uploads/image/organization'),
        limits: uploadLimits(2),
      },
    ),
  )
  @HttpCode(HttpStatus.OK)
  async update(
    @Param('id') id: string,
    @Body() data: UpdateOrganizationDto,
    @UploadedFiles()
    files: { banner?: Express.Multer.File[]; logo?: Express.Multer.File[] },
    @Req() req: StaffRequest,
  ) {
    const banner = files?.banner?.[0];
    const logo = files?.logo?.[0];
    return await this.organizationService.update(
      id,
      requireStaffOrganizationId(req),
      data,
      logo,
      banner,
    );
  }

  @StaffAccess('venue', { orgParam: 'id' })
  @StepUp('slug_changed')
  @Put(':id/slug')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Change the public address (slug); needs a step-up',
    description:
      'The same slug changes nothing. Guest pages of the old and the new address are revalidated; the old address is not redirected.',
  })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { slug: { type: 'string', example: 'cafe-example' } },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'validation_error: slug breaks the rule (fields[].field slug)',
  })
  @ApiResponse({
    status: 403,
    description: 'step_up_required (details.action slug_changed)',
  })
  @ApiResponse({ status: 409, description: 'slug_taken' })
  async changeSlug(
    @Param('id') id: string,
    @Body() dto: UpdateSlugDto,
    @Req() req: StaffRequest,
  ) {
    return await this.organizationService.changeSlug(
      id,
      requireStaffOrganizationId(req),
      dto.slug,
    );
  }

  @StaffAccess('venue', { orgParam: 'id' })
  @StepUp('organization_deleted')
  @Delete(':id')
  @ApiOperation({
    summary: 'Delete the venue',
    description:
      'Deletes the venue with its menu, branches, guests, orders, couriers and integrations. Refused while an order is not final.',
  })
  @ApiResponse({ status: 204, description: 'Venue deleted' })
  @ApiResponse({
    status: 409,
    description: 'has_active_orders: the venue has unfinished orders',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id') id: string, @Req() req: StaffRequest) {
    return await this.organizationService.delete(
      id,
      requireStaffOrganizationId(req),
    );
  }
}
