import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_PRICE, MAX_TITLE_LENGTH, MAX_TRANSLATIONS } from './menu-limits';
import { LANGS } from 'src/infra/http/request-helpers';
import { Type } from 'class-transformer';

//
// 🔹 1. Additional product translation update DTO
//
export class UpdateAdditionalProductTranslationDto {
  @ApiProperty({ example: 'uuid-of-translation' })
  @IsUUID()
  readonly id: string;

  @ApiProperty({ example: 'en' })
  @IsIn(LANGS)
  readonly lang: string;

  @ApiProperty({ example: 'Ketchup' })
  @IsString()
  @MaxLength(MAX_TITLE_LENGTH)
  readonly title: string;
}

//
// 🔹 2. Additional product update DTO
//
export class UpdateAdditionalProductDto {
  @ApiProperty({ example: 4000, required: false })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_PRICE)
  readonly price?: number;

  @ApiProperty({ example: 'uuid-of-group', required: false })
  @IsOptional()
  @IsString()
  readonly additional_product_group_id?: string;

  @ApiProperty({
    type: [UpdateAdditionalProductTranslationDto],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TRANSLATIONS)
  @ValidateNested({ each: true })
  @Type(() => UpdateAdditionalProductTranslationDto)
  readonly translations?: UpdateAdditionalProductTranslationDto[];
}

//
// 🔹 3. Additional product group translation update DTO
//
export class UpdateAdditionalProductGroupTranslationDto {
  @ApiProperty({ example: 'uuid-of-translation' })
  @IsUUID()
  readonly id: string;

  @ApiProperty({ example: 'en' })
  @IsIn(LANGS)
  readonly lang: string;

  @ApiProperty({ example: 'Sauce type' })
  @IsString()
  @MaxLength(MAX_TITLE_LENGTH)
  readonly title: string;
}

//
// 🔹 4. Additional product group update DTO
//
export class UpdateAdditionalProductGroupDto {
  @ApiProperty({ example: true, required: false })
  @IsOptional()
  @IsBoolean()
  readonly is_multiple?: boolean;

  @ApiProperty({ example: false, required: false })
  @IsOptional()
  @IsBoolean()
  readonly is_required?: boolean;

  @ApiProperty({
    example: 2,
    required: false,
    description:
      "Kamida nechta variant tanlanishi kerak (bo'sh — is_required bo'yicha)",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  readonly min_selected?: number;

  @ApiProperty({
    example: 4,
    required: false,
    description: "Ko'pi bilan nechta variant (bo'sh — is_multiple bo'yicha)",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  readonly max_selected?: number;

  @ApiProperty({ example: 'uuid-of-product', required: false })
  @IsOptional()
  @IsString()
  readonly product_id?: string;

  @ApiProperty({
    type: [UpdateAdditionalProductGroupTranslationDto],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TRANSLATIONS)
  @ValidateNested({ each: true })
  @Type(() => UpdateAdditionalProductGroupTranslationDto)
  readonly translations?: UpdateAdditionalProductGroupTranslationDto[];
}
