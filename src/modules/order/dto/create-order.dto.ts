import {
  PAYMENT_METHODS,
  type PaymentMethod,
} from '../domain/delivery-payment';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class OrderModifierDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  readonly groupId: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  readonly optionIds: string[];
}

export class OrderItemDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  readonly itemId: string;

  @ApiProperty({ minimum: 1, maximum: 50 })
  @IsInt()
  @Min(1)
  @Max(50)
  readonly quantity: number;

  @ApiPropertyOptional({ type: [OrderModifierDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => OrderModifierDto)
  readonly modifiers?: OrderModifierDto[];
}

export class CreateOrderDto {
  @ApiProperty({ enum: ['delivery', 'pickup'] })
  @IsIn(['delivery', 'pickup'])
  readonly fulfillmentMode: 'delivery' | 'pickup';

  @ApiPropertyOptional({
    description:
      'pickup: required (the pickup branch). delivery: ignored, the server picks the nearest open branch that delivers to the address',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  readonly branchId?: string;

  @ApiPropertyOptional({
    description: 'delivery uchun majburiy: mijozning saqlangan manzili',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  readonly addressId?: string;

  @ApiProperty({ example: '+998901234567' })
  @Matches(/^\+998\d{9}$/, { message: 'phone must be +998XXXXXXXXX' })
  readonly phone: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  readonly comment?: string;

  @ApiProperty({
    enum: PAYMENT_METHODS,
    description:
      'One of GET /checkout-config paymentMethods for the chosen mode; otherwise 422 payment_method_unavailable. card is no longer offered (docs/PAYMENTS.md): always 422 payment_method_unavailable',
  })
  @IsIn(PAYMENT_METHODS)
  readonly paymentMethod: PaymentMethod;

  @ApiProperty({ type: [OrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  readonly items: OrderItemDto[];

  @ApiPropertyOptional({
    description:
      "Mijoz ko'rgan jami summa. Serverdagi bilan farq qilsa 409 price_changed",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  readonly expectedTotal?: number;

  @ApiPropertyOptional({
    description:
      'Required for delivery (400 validation_error without it): the fee the guest saw (GET /delivery/quote `fee`). Differs from the price the server counts → 409 delivery_fee_changed with the new quote in details. Ignored for pickup',
  })
  @ValidateIf((o: CreateOrderDto) => o.fulfillmentMode === 'delivery')
  @IsDefined()
  @IsInt()
  @Min(0)
  readonly expectedDeliveryFee?: number;

  @ApiPropertyOptional({
    description:
      'cash only: the amount the guest pays with, so change can be brought; not less than the total',
    example: 200000,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  readonly cashChangeFrom?: number;
}
