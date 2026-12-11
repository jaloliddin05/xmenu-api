import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  MAX_PRICE,
  MAX_TITLE_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_TRANSLATIONS,
  MAX_WEIGHT,
  MAX_KCAL,
  MAX_NUTRIENT,
} from './menu-limits';
import { LANGS } from 'src/infra/http/request-helpers';
import { Type } from 'class-transformer';
import { product_unit } from '@prisma/client';

export class CreateProductTranslationDto {
  @ApiProperty({ example: 'en' })
  @IsIn(LANGS)
  readonly lang: string;

  @ApiProperty({ example: 'Chicken salad' })
  @IsString()
  @MaxLength(MAX_TITLE_LENGTH)
  readonly title: string;

  @ApiProperty({ example: 'Fresh and healthy', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DESCRIPTION_LENGTH)
  readonly description?: string;
}

export class CreateProductDto {
  @ApiProperty({ example: 15000 })
  @IsInt()
  @Min(0)
  @Max(MAX_PRICE)
  readonly price: number;

  @ApiProperty({ example: 'gr', enum: product_unit })
  @IsEnum(product_unit)
  readonly unit: product_unit;

  @ApiProperty({ example: 250, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_WEIGHT)
  readonly weight?: number;

  @ApiProperty({ example: 200, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_KCAL)
  readonly kcal?: number;

  @ApiProperty({ example: 12, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_NUTRIENT)
  readonly protein?: number;

  @ApiProperty({ example: 8, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_NUTRIENT)
  readonly fat?: number;

  @ApiProperty({ example: 30, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_NUTRIENT)
  readonly carbohydrate?: number;

  @ApiProperty({ example: 'category-uuid' })
  @IsString()
  readonly category_id: string;

  @ApiProperty({
    example: [
      { lang: 'en', title: 'Chicken salad', description: 'Fresh and healthy' },
      { lang: 'uz', title: 'Tovuq salati', description: 'Yangi va foydali' },
    ],
  })
  @IsArray()
  @ArrayMaxSize(MAX_TRANSLATIONS)
  @ValidateNested({ each: true })
  @Type(() => CreateProductTranslationDto)
  readonly translations: CreateProductTranslationDto[];

  @ApiProperty({ example: ['uuid-group-1', 'uuid-group-2'], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  readonly additional_product_group_ids?: string[];
}
