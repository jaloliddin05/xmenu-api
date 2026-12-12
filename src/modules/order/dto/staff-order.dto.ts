import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ORDER_STATUSES } from '../domain/order-state-machine';

const SETTLED_WITH = ['cash', 'card'] as const;

/**
 * The status the operator saw (a board card, a button): the order moves only while it is still in it, otherwise
 * 409 order_status_conflict with details.status. Without it the action works as before (repeat = 200).
 */
export class ExpectedStatusDto {
  @ApiPropertyOptional({
    enum: ORDER_STATUSES,
    description:
      'The status the operator acted on; another current status → 409 order_status_conflict',
  })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  readonly expectedStatus?: (typeof ORDER_STATUSES)[number];
}

/** A kitchen step ("advance", a status): with iiko leading the order only with override (docs/IIKO.md). */
export class KitchenStepDto extends ExpectedStatusDto {
  @ApiPropertyOptional({
    description:
      'Mark a kitchen step (preparing, ready) of an order iiko leads anyway; without it 409 pos_status_managed. Written to the history',
  })
  @IsOptional()
  @IsBoolean()
  readonly override?: boolean;

  @ApiPropertyOptional({
    enum: SETTLED_WITH,
    description:
      'Handing over (completed) an order paid on receipt (paymentMethod cash or card): how the guest paid; required there, otherwise 400 settled_with_required (docs/PAYMENTS.md, section 5). Ignored for online orders',
  })
  @IsOptional()
  @IsIn(SETTLED_WITH)
  readonly settledWith?: (typeof SETTLED_WITH)[number];
}

export class RejectOrderDto extends ExpectedStatusDto {
  @ApiPropertyOptional({
    example: 'out_of_stock',
    description:
      'Required to cancel a paid order after accepting it (400 validation_error, field reason, code required)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  readonly reason?: string;

  @ApiPropertyOptional({
    default: true,
    description:
      'A paid order cancelled after accepting: return the money to the guest (default). false keeps paymentStatus paid (the money is not returned through Xmenu). Before accepting a paid order is always refunded',
  })
  @IsOptional()
  @IsBoolean()
  readonly refund?: boolean;
}

/** POST /order/:id/refund/manual: the venue returned the money by hand (docs/PAYMENTS.md, 4.5) */
export class ManualRefundDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description:
      'A note for the history (how the money was returned); no guest data',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  readonly note?: string;
}

/**
 * Statuses the restaurant sets itself. Delivery: accepted → ready, and returned_to_restaurant after a problem
 * at the door; "on the way" and "delivered" are the courier's (bot buttons). Pickup: preparing, ready,
 * completed; `ready` from accepted passes preparing in the same request (both steps in the journal).
 * Cancelling is POST /order/:id/reject with a reason.
 */
const STAFF_SETTABLE = [
  'accepted',
  'preparing',
  'ready',
  'completed',
  'returned_to_restaurant',
] as const;

export class SetOrderStatusDto extends KitchenStepDto {
  @ApiProperty({ enum: STAFF_SETTABLE })
  @IsIn(STAFF_SETTABLE)
  readonly status: (typeof STAFF_SETTABLE)[number];

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      'returned_to_restaurant: why the order came back (the history). Required for an order paid online (paymentStatus paid): 400 validation_error, field reason, code required',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  readonly reason?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'returned_to_restaurant of an order paid online: true returns the money to the guest the way a cancel does (Click by itself, Payme by hand in its cabinet); by default the payment stays paid (docs/PAYMENTS.md, 4.1). Ignored for other statuses',
  })
  @IsOptional()
  @IsBoolean()
  readonly refund?: boolean;
}

/** An empty query value (`?limit=`) counts as not sent. */
const blankToUndefined = ({ value }: { value: unknown }) =>
  value === '' ? undefined : value;

export const STAFF_ORDER_LIST_MAX_LIMIT = 100;

/** Query of GET /order (every parameter the dashboard sends; the global pipe refuses unknown ones). */
export class StaffOrderListQueryDto {
  @ApiPropertyOptional({
    description:
      'Comma-separated: pending_acceptance,accepted (unknown names are ignored)',
  })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  readonly status?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  readonly branchId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  readonly courierId?: string;

  @ApiPropertyOptional({
    description: 'true: delivery orders accepted or ready without a courier',
  })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  readonly unassigned?: string;

  @ApiPropertyOptional({
    description:
      'Comma-separated states of the transfer to iiko: failed,needs_street (docs/API.md, "Передача заказа в iiko")',
  })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  readonly posState?: string;

  @ApiPropertyOptional({
    enum: ['today'],
    description:
      'today: only orders that reached a final status today (Asia/Tashkent), each by its own moment (finishedAt); with status, only those final statuses',
  })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsIn(['today'])
  readonly finished?: 'today';

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'id of the last order of the previous page',
  })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  readonly cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: STAFF_ORDER_LIST_MAX_LIMIT,
    description: 'Page size, 30 when omitted',
  })
  @IsOptional()
  @Transform(blankToUndefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(STAFF_ORDER_LIST_MAX_LIMIT)
  readonly limit?: number;
}
