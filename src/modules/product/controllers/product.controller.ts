import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiQuery,
  ApiBody,
} from '@nestjs/swagger';
import { ProductService } from '../services/product.service';
import { CreateProductDto } from '../dto/create-product.dto';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { OptionalBoolPipe } from 'src/infra/http/optional-bool.pipe';
import {
  MulterStorage,
  uploadLimits,
} from 'src/infra/helper/upload/multer-upload';
import MoveProductDto from '../dto/move-product.dto';
import { UpdateProductDto } from '../dto/update-product.dto';
import {
  requireStaffOrganizationId,
  type StaffRequest,
} from 'src/infra/http/request-helpers';
import { StaffAccess } from 'src/modules/auth/access/staff-access.decorator';

@ApiTags('Product')
@Controller('product')
export class ProductController {
  constructor(private readonly productService: ProductService) {}

  @StaffAccess('menu.read')
  @Get()
  @ApiOperation({ summary: 'Method: get all' })
  @ApiQuery({ name: 'categoryId', required: false, description: 'uuid' })
  @ApiQuery({
    name: 'is_active',
    required: false,
    type: Boolean,
    description: '"true" or "false"; anything else is 400',
  })
  @ApiQuery({ name: 'title', required: false, description: '' })
  @HttpCode(HttpStatus.OK)
  async findAll(
    @Query('lang') lang: string,
    @Query('categoryId') categoryId: string,
    @Query('is_active', new OptionalBoolPipe('is_active'))
    is_active: boolean | undefined,
    @Query('title') title: string,
    @Req() req: StaffRequest,
  ) {
    return await this.productService.findAll(
      requireStaffOrganizationId(req),
      categoryId,
      lang,
      is_active,
      title,
    );
  }

  @StaffAccess('menu.read')
  @Get('/:id')
  @ApiOperation({ summary: 'Method: get one' })
  @HttpCode(HttpStatus.OK)
  async findOne(@Param('id') id: string, @Req() req: StaffRequest) {
    return await this.productService.findById(
      id,
      requireStaffOrganizationId(req),
    );
  }

  @StaffAccess('venue')
  @Post()
  @ApiOperation({ summary: 'Create new product with translations and options' })
  async create(@Body() dto: CreateProductDto, @Req() req: StaffRequest) {
    return await this.productService.createProduct(
      dto,
      requireStaffOrganizationId(req),
      req?.user?.organization?.slug,
    );
  }

  @StaffAccess('venue')
  @Put('/:id')
  @ApiOperation({ summary: 'Update existing product' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
    @Req() req: StaffRequest,
  ) {
    return await this.productService.updateProduct(
      id,
      dto,
      requireStaffOrganizationId(req),
      req?.user?.organization?.slug,
    );
  }

  @StaffAccess('venue')
  @Patch('/index')
  @ApiOperation({ summary: 'Method: update index' })
  @HttpCode(HttpStatus.OK)
  async updateIndex(@Body() data: MoveProductDto, @Req() req: StaffRequest) {
    return await this.productService.moveProduct(
      data,
      requireStaffOrganizationId(req),
      req?.user?.organization?.slug,
    );
  }

  @StaffAccess('venue')
  @Patch(':id/activate')
  @ApiOperation({ summary: 'Method: activate/deactivate product' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        isActive: {
          type: 'boolean',
          example: true,
          description: 'Set true to activate, false to deactivate product',
        },
      },
      required: ['is_active'],
    },
  })
  @HttpCode(HttpStatus.OK)
  async activateProduct(
    @Param('id') id: string,
    @Body('is_active') is_active: boolean,
    @Req() req: StaffRequest,
  ) {
    return await this.productService.updateIsActive(
      id,
      is_active,
      requireStaffOrganizationId(req),
      req?.user?.organization?.slug,
    );
  }

  @StaffAccess('venue')
  @Patch('/:id/images')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload images for a product' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        images: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'Product images (file parts only)',
        },
      },
    },
  })
  @UseInterceptors(
    FileFieldsInterceptor([{ name: 'images', maxCount: 10 }], {
      storage: MulterStorage('uploads/image/products'),
      limits: uploadLimits(10),
    }),
  )
  @HttpCode(HttpStatus.OK)
  async uploadImages(
    @Param('id') id: string,
    @UploadedFiles() files: { images?: Express.Multer.File[] },
    @Req() req: StaffRequest,
  ) {
    return this.productService.addProductImages(
      id,
      files?.images || [],
      requireStaffOrganizationId(req),
    );
  }

  @StaffAccess('venue')
  @Delete(':id')
  @ApiOperation({ summary: 'Method: delete' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id') id: string, @Req() req: StaffRequest) {
    return await this.productService.delete(
      id,
      requireStaffOrganizationId(req),
      req?.user?.organization?.slug,
    );
  }

  @StaffAccess('venue')
  @Delete('/image/:id')
  @ApiOperation({ summary: 'Method: delete image' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeImage(@Param('id') id: string, @Req() req: StaffRequest) {
    return await this.productService.deleteImage(
      id,
      requireStaffOrganizationId(req),
    );
  }
}
