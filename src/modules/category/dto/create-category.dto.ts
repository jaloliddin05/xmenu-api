import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { LANGS } from 'src/infra/http/request-helpers';
import {
  MAX_TITLE_LENGTH,
  MAX_TRANSLATIONS,
} from 'src/modules/product/dto/menu-limits';

export class CreateCategoryTranslationDto {
  // The dashboard sends back the id and stale flag it read; the service matches by lang and ignores both
  @ApiProperty({ description: 'ignored', required: false })
  @IsOptional()
  @IsString()
  readonly id?: string;

  @ApiProperty({ description: 'ignored', required: false })
  @IsOptional()
  @IsBoolean()
  readonly stale?: boolean;

  @ApiProperty({ example: 'Salads' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_TITLE_LENGTH)
  readonly title: string;

  @ApiProperty({ example: 'en', enum: LANGS })
  @IsIn(LANGS)
  readonly lang: string;
}

export class CreateCategoryDto {
  @ApiProperty({
    description: `title`,
    example: [
      {
        title: 'string',
        lang: 'en',
      },
      {
        title: 'string',
        lang: 'ru',
      },
      {
        title: 'string',
        lang: 'uz',
      },
    ],
    required: false,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_TRANSLATIONS)
  @ValidateNested({ each: true })
  @Type(() => CreateCategoryTranslationDto)
  translations: CreateCategoryTranslationDto[];

  @ApiProperty({
    description: `Deprecated: the category always goes to your own organization; another id is 404`,
    example: '',
    required: false,
  })
  @IsOptional()
  @IsString()
  readonly organization_id?: string;
}

export default CreateCategoryDto;
