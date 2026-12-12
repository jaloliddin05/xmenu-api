import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { MAX_TRANSLATIONS } from 'src/modules/product/dto/menu-limits';
import { CreateCategoryTranslationDto } from './create-category.dto';

export class UpdateCategoryDto {
  @ApiProperty({
    description: `title`,
    example: [
      {
        id: 'string',
        title: 'string',
        lang: 'en',
      },
      {
        id: 'string',
        title: 'string',
        lang: 'ru',
      },
      {
        id: 'string',
        title: 'string',
        lang: 'uz',
      },
    ],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TRANSLATIONS)
  @ValidateNested({ each: true })
  @Type(() => CreateCategoryTranslationDto)
  translations: CreateCategoryTranslationDto[];
}

export default UpdateCategoryDto;
