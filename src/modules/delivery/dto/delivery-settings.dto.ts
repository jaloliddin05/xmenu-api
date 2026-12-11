import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DELIVERY_PRICING_MODES,
  type DeliveryPricingMode,
  ROUNDING_STEPS,
} from '../domain/delivery-fee';

const MAX_SUM = 100_000_000;

/** PUT /organization/:id/delivery-settings: the whole pricing of the venue (docs/DELIVERY.md, sections 2-3). */
export class DeliverySettingsDto {
  @ApiProperty({
    enum: DELIVERY_PRICING_MODES,
    description:
      'fixed: fixedPrice; zone: the zone price; distance: basePrice + per km; zone_distance: the zone price + per km',
  })
  @IsIn(DELIVERY_PRICING_MODES)
  readonly pricingMode: DeliveryPricingMode;

  @ApiProperty({ example: 10000, description: 'UZS, mode fixed' })
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly fixedPrice: number;

  @ApiProperty({ example: 8000, description: 'UZS, mode distance' })
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly basePrice: number;

  @ApiProperty({
    example: 3,
    description:
      'Whole km included in the base price (modes distance, zone_distance)',
  })
  @IsInt()
  @Min(0)
  @Max(100)
  readonly includedKm: number;

  @ApiProperty({
    example: 2000,
    description:
      'UZS for every km over includedKm, counted per metre, then the total is rounded up',
  })
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly perKmPrice: number;

  @ApiProperty({ enum: ROUNDING_STEPS, example: 1000 })
  @IsIn(ROUNDING_STEPS)
  readonly roundingStep: number;

  @ApiProperty({
    example: 1300,
    minimum: 1000,
    maximum: 2000,
    description: 'Straight line x this / 1000 (1.3 by default)',
  })
  @IsInt()
  @Min(1000)
  @Max(2000)
  readonly distanceCoeffPermille: number;
}

export class DeliverySettingsViewDto extends DeliverySettingsDto {}

/** Zone parameters for the price check; omitted ones are not set. */
export class CheckZoneDto {
  @ApiPropertyOptional({ type: Number, nullable: true, example: 10000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly price?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 50000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly minOrderSum?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 150000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly freeFromSum?: number | null;
}

/** POST /organization/:id/delivery-settings/check: the price calculator (docs/DELIVERY.md, section 9). */
export class DeliveryFeeCheckDto {
  @ApiProperty({
    example: 4000,
    description:
      'Straight-line distance in metres; the coefficient is applied as for a guest',
  })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  readonly distanceM: number;

  @ApiProperty({
    example: 100000,
    description: 'Items sum after discounts, UZS',
  })
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly itemsSum: number;

  @ApiPropertyOptional({
    type: DeliverySettingsDto,
    description:
      'Settings to try before saving them; the saved ones when omitted',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliverySettingsDto)
  readonly settings?: DeliverySettingsDto;

  @ApiPropertyOptional({ type: CheckZoneDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CheckZoneDto)
  readonly zone?: CheckZoneDto;
}

/** The price and every step of the formula (docs/DELIVERY.md, section 5). */
export class DeliveryFeeBreakdownDto {
  @ApiProperty({ example: 4000, description: 'Straight line, metres' })
  rawM: number;
  @ApiProperty({ example: 5200, description: 'After the coefficient, metres' })
  dM: number;
  @ApiProperty({ example: 2200, description: 'Metres over includedKm' })
  extraM: number;
  @ApiProperty({ example: 4400, description: 'Surcharge for extraM, UZS' })
  extra: number;
  @ApiProperty({ example: 12400, description: 'Price before rounding' })
  base: number;
  @ApiProperty({ example: 13000 })
  feeBeforeFree: number;
  @ApiProperty({ example: 13000, description: '0 when free' })
  fee: number;
  @ApiProperty()
  isFree: boolean;
  @ApiProperty({ type: Number, nullable: true, example: 50000 })
  freeRemaining: number | null;
  @ApiProperty({ example: 0 })
  shortfall: number;
  @ApiProperty()
  orderable: boolean;
}
