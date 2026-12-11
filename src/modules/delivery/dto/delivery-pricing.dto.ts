import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export const MAX_ZONES = 20;
export const MAX_ZONE_POINTS = 200;
export const MAX_DELIVERY_KM = 100;
export const MAX_FEE = 10_000_000;
export const MAX_SUM = 100_000_000;

/** Missing or null: no free delivery. */
const FreeFrom = () =>
  ValidateIf((_o, value: unknown) => value !== null && value !== undefined);

export class DeliveryZoneDto {
  @ApiProperty({
    type: 'array',
    items: {
      type: 'array',
      items: { type: 'number' },
      minItems: 2,
      maxItems: 2,
    },
    minItems: 3,
    maxItems: MAX_ZONE_POINTS,
    example: [
      [41.3, 69.2],
      [41.3, 69.3],
      [41.35, 69.25],
    ],
    description: '[[lat, lng], ...], 3 to 200 points',
  })
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(MAX_ZONE_POINTS)
  readonly polygon: number[][];

  @ApiProperty({ example: 10000, description: 'Delivery fee (sum)' })
  @IsInt()
  @Min(0)
  @Max(MAX_FEE)
  readonly price: number;

  @ApiProperty({
    example: 50000,
    description: 'Minimum order subtotal without delivery (sum)',
  })
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly minOrder: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 150000,
    description: 'Free delivery from this subtotal; null: never free',
  })
  @FreeFrom()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly freeFrom?: number | null;
}

export class DeliveryDistanceDto {
  @ApiProperty({ example: 8000, description: 'Price up to includedKm (sum)' })
  @IsInt()
  @Min(0)
  @Max(MAX_FEE)
  readonly basePrice: number;

  @ApiProperty({ example: 2, description: 'Kilometres in the base price' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_DELIVERY_KM)
  readonly includedKm: number;

  @ApiProperty({
    example: 1500,
    description: 'Added for every started kilometre over includedKm (sum)',
  })
  @IsInt()
  @Min(0)
  @Max(MAX_FEE)
  readonly pricePerKm: number;

  @ApiProperty({
    example: 10,
    description:
      'Farthest delivery in a straight line (km), inclusive; not less than includedKm',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.1)
  @Max(MAX_DELIVERY_KM)
  readonly maxKm: number;

  @ApiProperty({ example: 50000 })
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly minOrder: number;

  @ApiPropertyOptional({ type: Number, nullable: true, example: null })
  @FreeFrom()
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly freeFrom?: number | null;
}

/**
 * Delivery pricing of one branch, replaced as a whole. Zones in priority order: where they overlap the first
 * one applies. The distance rule prices addresses outside every zone. No zones and no distance rule: the
 * branch does not deliver.
 */
export class DeliveryPricingDto {
  @ApiProperty({ type: [DeliveryZoneDto], maxItems: MAX_ZONES })
  @IsArray()
  @ArrayMaxSize(MAX_ZONES)
  @ValidateNested({ each: true })
  @Type(() => DeliveryZoneDto)
  readonly zones: DeliveryZoneDto[];

  @ApiPropertyOptional({ type: DeliveryDistanceDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeliveryDistanceDto)
  readonly distance?: DeliveryDistanceDto | null;
}

/** The stored pricing (GET and PUT answer). */
export class DeliveryPricingViewDto {
  @ApiProperty({ type: [DeliveryZoneDto] }) zones: DeliveryZoneDto[];
  @ApiProperty({ type: DeliveryDistanceDto, nullable: true })
  distance: DeliveryDistanceDto | null;
}

export class DeliveryPointQueryDto {
  @ApiProperty({ example: 41.31 })
  @Type(() => Number)
  @IsLatitude()
  readonly lat: number;

  @ApiProperty({ example: 69.25 })
  @Type(() => Number)
  @IsLongitude()
  readonly lng: number;

  @ApiPropertyOptional({
    example: 60000,
    description: 'Order subtotal without delivery (sum); 0 when omitted',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SUM)
  readonly subtotal?: number;
}

/** Quote rules: a branch zone or distance rule, or the venue default price (an area gap no branch covers). */
const QUOTE_RULES = ['zone', 'distance', 'default'] as const;

/** GET /branch/:id/delivery-pricing/check: what this branch charges for the address, hours not considered. */
export class DeliveryPriceCheckDto {
  @ApiProperty({ description: 'The branch delivers to the address' })
  covered: boolean;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Address inside the venue delivery area; null when no area is set',
  })
  inArea: boolean | null;
  @ApiProperty({
    enum: ['out_of_delivery_zone', 'fulfillment_unavailable'],
    nullable: true,
    description:
      'Why the branch does not deliver there (fulfillment_unavailable: the branch takes no delivery); null when covered',
  })
  reason: 'out_of_delivery_zone' | 'fulfillment_unavailable' | null;
  @ApiProperty({
    enum: QUOTE_RULES,
    nullable: true,
    description:
      'zone or distance: a branch rule; default: the venue default price (inside the area, no branch rule)',
  })
  rule: 'zone' | 'distance' | 'default' | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Index in zones; null for the distance and default rules',
  })
  zoneIndex: number | null;
  @ApiProperty({ example: 3.21, description: 'Straight line, km (0.01)' })
  distanceKm: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Rounded up to the venue step; 0 when free',
  })
  deliveryFee: number | null;
  @ApiProperty({ type: Number, nullable: true }) freeFrom: number | null;
  @ApiProperty({ type: Number, nullable: true }) minOrder: number | null;
  @ApiProperty({ description: 'How much the subtotal misses to minOrder' })
  shortBy: number;
}

export const QUOTE_REASONS = [
  'ordering_channel_disabled',
  'ordering_not_published',
  'fulfillment_unavailable',
  'delivery_not_configured',
  'out_of_delivery_zone',
  'branch_closed',
  'branch_hours_not_set',
  'min_order_not_reached',
] as const;
export type QuoteReason = (typeof QUOTE_REASONS)[number];

/**
 * GET /delivery/quote (docs/DELIVERY.md, section 6): the delivery price for the cart, by the same choice and
 * formula as POST /orders. Informational: the order recounts it and answers 409 delivery_fee_changed when it
 * differs from expectedDeliveryFee.
 */
export class DeliveryQuoteDto {
  @ApiProperty({
    description:
      'The order can be placed with this address and items sum (reason is null)',
  })
  available: boolean;
  @ApiProperty({
    enum: QUOTE_REASONS,
    nullable: true,
    description:
      'Error code (docs/ERRORS.md) explaining why not; with min_order_not_reached the price fields are filled',
  })
  reason: QuoteReason | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  branchId: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  zoneId: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 5200,
    description: 'Straight line x the venue coefficient, metres',
  })
  distanceM: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 13000,
    description: 'Price to pay, 0 when free; send it as expectedDeliveryFee',
  })
  fee: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 13000,
    description: 'Price before the free threshold',
  })
  feeBeforeFree: number | null;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Shown as "Бесплатно", not "0 сум"',
  })
  isFree: boolean | null;
  @ApiProperty({ type: Number, nullable: true, example: 150000 })
  freeFromSum: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 50000,
    description:
      'How much more to order for free delivery; null when the zone is never free',
  })
  freeRemaining: number | null;
  @ApiProperty({ type: Number, nullable: true, example: 50000 })
  minOrderSum: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0,
    description: 'How much the items sum misses to minOrderSum',
  })
  shortfall: number | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'With branch_closed: the earliest opening, ISO 8601 with date and offset (null: none in 7 days)',
  })
  nextOpenAt: string | null;
}
