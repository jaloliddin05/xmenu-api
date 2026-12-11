import { ApiProperty } from '@nestjs/swagger';
import { Type, Transform, plainToInstance } from 'class-transformer';
import {
  IsString,
  IsOptional,
  Length,
  IsUUID,
  IsArray,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

class UpdateOrganizationTranslationDto {
  @ApiProperty({ example: 'translation-uuid' })
  @IsUUID()
  readonly id: string;

  @ApiProperty({ example: 'en' })
  @IsString()
  readonly lang: string;

  @ApiProperty({ example: 'Fresh and healthy', required: false })
  @IsOptional()
  @IsString()
  readonly description?: string;
}

class UpdateOrganizationDto {
  @ApiProperty({ description: `type`, required: false })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiProperty({
    description: `Venue name, 2-100 characters after trimming`,
    required: false,
    minLength: 2,
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @Length(2, 100)
  readonly name?: string;

  @ApiProperty({
    description: `logo`,
    type: 'string',
    format: 'binary',
    required: false,
  })
  @IsOptional()
  logo?: any;

  @ApiProperty({
    description: `banner`,
    type: 'string',
    format: 'binary',
    required: false,
  })
  @IsOptional()
  banner?: any;

  @ApiProperty({
    example: [
      { id: 'uuid1', lang: 'en', description: 'Fresh and healthy' },
      { id: 'uuid2', lang: 'uz', description: 'Yangi va foydali' },
      { id: 'uuid3', lang: 'ru', description: 'Свежий и полезный' },
    ],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Transform(({ value }) => {
    // ⚙️ 1️⃣ Agar form-data dan string kelsa → JSON.parse
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value) as unknown[];
        // ⚙️ 2️⃣ parsed ni class-transformer instance ga aylantiramiz
        return plainToInstance(UpdateOrganizationTranslationDto, parsed);
      } catch {
        console.error('❌ Invalid JSON in translations:', value);
        return [];
      }
    }

    // ⚙️ 3️⃣ Agar allaqachon array kelsa → to‘g‘ridan-to‘g‘ri qaytaramiz
    if (Array.isArray(value)) {
      return plainToInstance(UpdateOrganizationTranslationDto, value);
    }

    return [];
  })
  @Type(() => UpdateOrganizationTranslationDto)
  translations?: UpdateOrganizationTranslationDto[];
}

export default UpdateOrganizationDto;
