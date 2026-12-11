import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import type { LatLng } from '../domain/geometry';
import { MAX_ZONES_PER_BRANCH } from '../domain/delivery-zone-rules';

const MAX_SUM = 100_000_000;

/** POST /branch/:id/delivery-zones and PUT /branch/:id/delivery-zones/:zoneId (the whole zone). */
export class DeliveryZoneInputDto {
  @ApiPropertyOptional({
    example: 'Центр',
    description:
      'Defaults to "Вся зона доставки" without a polygon and "Зона N" otherwise',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  readonly name?: string;

  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'number' } },
    nullable: true,
    example: [
      [41.3, 69.2],
      [41.3, 69.3],
      [41.35, 69.25],
    ],
    description:
      'One open ring [[lat, lng], ...], 3-500 points inside Uzbekistan, not crossing itself; null = the whole venue delivery area (at most one per branch)',
  })
  @ValidateIf((o: DeliveryZoneInputDto) => o.polygon !== null)
  @IsArray()
  readonly polygon: LatLng[] | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 10000,
    description:
      'UZS; required for an active zone in modes zone and zone_distance',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly price?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 50000,
    description: 'Minimum items sum; null or 0 = none (stored as null)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly minOrderSum?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 150000,
    description: 'Items sum from which delivery is free; null = never',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly freeFromSum?: number | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  readonly isActive?: boolean;
}

/** PUT /branch/:id/delivery-zones/order: every zone of the branch, top (wins where zones overlap) first. */
export class DeliveryZoneOrderDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMaxSize(MAX_ZONES_PER_BRANCH)
  @IsUUID('all', { each: true })
  readonly ids: string[];
}

export class DeliveryZoneViewDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'number' } },
    nullable: true,
    description: 'null = the whole venue delivery area',
  })
  polygon: LatLng[] | null;
  @ApiProperty({ description: '0 = top of the list' }) position: number;
  @ApiProperty({ type: Number, nullable: true }) price: number | null;
  @ApiProperty({ type: Number, nullable: true }) minOrderSum: number | null;
  @ApiProperty({ type: Number, nullable: true }) freeFromSum: number | null;
  @ApiProperty() isActive: boolean;
}

export const ZONE_WARNING_CODES = [
  'zones_overlap',
  'zone_outside_area',
  'no_delivery_area',
] as const;

export class DeliveryZoneWarningDto {
  @ApiProperty({
    enum: ZONE_WARNING_CODES,
    description:
      'zones_overlap: two active drawn zones share ground (the higher one wins there); zone_outside_area: a zone reaches beyond the venue delivery area (that part is not served); no_delivery_area: the venue has no delivery area, nothing is served',
  })
  code: (typeof ZONE_WARNING_CODES)[number];
  @ApiPropertyOptional({ type: [String], description: 'zones_overlap' })
  zoneIds?: string[];
  @ApiPropertyOptional({ description: 'zone_outside_area' })
  zoneId?: string;
}

/** The zones of one branch with the owner's warnings: the answer of every zone route. */
export class DeliveryZonesViewDto {
  @ApiProperty({ format: 'uuid' }) branchId: string;
  @ApiProperty() deliveryEnabled: boolean;
  @ApiProperty({ type: [DeliveryZoneViewDto] }) zones: DeliveryZoneViewDto[];
  @ApiProperty({
    type: [DeliveryZoneWarningDto],
    description: 'Never block saving',
  })
  warnings: DeliveryZoneWarningDto[];
}
