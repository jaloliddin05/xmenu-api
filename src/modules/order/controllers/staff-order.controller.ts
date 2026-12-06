import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  RefundListDto,
  StaffOrderListDto,
  StaffOrderViewDto,
} from '../dto/order-view.dto';
import {
  requireStaffOrganizationId,
  type StaffRequest,
} from 'src/infra/http/request-helpers';
import { ORDER_STATUSES, OrderStatusName } from '../domain/order-state-machine';
import { POS_ORDER_STATES } from '../services/order-view';
import {
  ExpectedStatusDto,
  KitchenStepDto,
  ManualRefundDto,
  RejectOrderDto,
  SetOrderStatusDto,
} from '../dto/staff-order.dto';
import { OrderBoardDto } from '../dto/order-board.dto';
import { OrderBoardService } from '../services/order-board.service';
import { OrderStaffService } from '../services/order-staff.service';
import { StaffAccess } from 'src/modules/auth/access/staff-access.decorator';
import { fieldError } from 'src/infra/validators/validation-errors';
import { StepUp } from 'src/modules/auth/step-up/step-up.decorator';
import { OrderRefundService } from '../services/order-refund.service';

/** Restoran paneli: kelgan buyurtmalar va ularni boshqarish. Tenant — tokendagi organization. */
@ApiTags('Orders (staff)')
@Controller('order')
export class StaffOrderController {
  constructor(
    private readonly staff: OrderStaffService,
    private readonly boards: OrderBoardService,
    private readonly refunds: OrderRefundService,
  ) {}

  @StaffAccess('orders')
  @Get()
  @ApiOperation({
    summary: "Buyurtmalar ro'yxati (yangilari birinchi, cursor pagination)",
  })
  @ApiOkResponse({ type: StaffOrderListDto })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Vergul bilan: pending_acceptance,accepted',
  })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'courierId', required: false })
  @ApiQuery({
    name: 'unassigned',
    required: false,
    description: 'true: delivery orders accepted or ready without a courier',
  })
  @ApiQuery({
    name: 'posState',
    required: false,
    description:
      'Comma-separated states of the transfer to iiko: failed,needs_street (docs/API.md, "Передача заказа в iiko")',
  })
  @ApiQuery({
    name: 'finished',
    required: false,
    enum: ['today'],
    description:
      'today: only orders that reached a final status today (Asia/Tashkent), each by its own moment (finishedAt); with status, only those final statuses',
  })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  list(
    @Req() req: StaffRequest,
    @Query('status') status?: string,
    @Query('branchId') branchId?: string,
    @Query('courierId') courierId?: string,
    @Query('unassigned') unassigned?: string,
    @Query('posState') posState?: string,
    @Query('finished') finished?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    if (finished !== undefined && finished !== 'today')
      throw fieldError('finished', 'is_in', 'finished must be today');
    const statuses = (status ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s): s is OrderStatusName =>
        (ORDER_STATUSES as readonly string[]).includes(s),
      );
    return this.staff.list(requireStaffOrganizationId(req), {
      statuses,
      branchId,
      courierId,
      unassigned: unassigned === 'true',
      posStates: (posState ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => (POS_ORDER_STATES as readonly string[]).includes(s)),
      finished,
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  // Declared before :id, whose ParseUUIDPipe would refuse "board"
  @StaffAccess('orders')
  @Get('board')
  @ApiOperation({
    summary:
      'Order board: every live order of the venue or a branch, light (no guest name, phone or history), with attention codes, the acceptance deadline and today totals',
  })
  @ApiOkResponse({ type: OrderBoardDto })
  @ApiQuery({
    name: 'branchId',
    required: false,
    description:
      'One branch (another venue’s branch: 404); all branches without it',
  })
  board(
    @Req() req: StaffRequest,
    @Query('branchId', new ParseUUIDPipe({ optional: true })) branchId?: string,
  ) {
    return this.boards.board(requireStaffOrganizationId(req), branchId);
  }

  // Declared before :id as well
  @StaffAccess('orders')
  @Get('refunds')
  @ApiOperation({
    summary:
      'Refunds that wait for a person ("Нужен возврат", docs/PAYMENTS.md 4.5): orders in paymentStatus refund_manual, the oldest first, no guest data',
  })
  @ApiOkResponse({ type: RefundListDto })
  @ApiQuery({ name: 'status', required: true, enum: ['refund_manual'] })
  listRefunds(@Req() req: StaffRequest, @Query('status') status?: string) {
    if (status !== 'refund_manual')
      throw fieldError('status', 'is_in', 'status must be refund_manual');
    return this.refunds.list(requireStaffOrganizationId(req));
  }

  @StaffAccess('orders')
  @Get(':id')
  @ApiOperation({ summary: 'Buyurtma tafsiloti (mijoz, status tarixi bilan)' })
  @ApiOkResponse({ type: StaffOrderViewDto })
  get(@Req() req: StaffRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.get(requireStaffOrganizationId(req), id);
  }

  @StaffAccess('orders')
  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Qabul qilish' })
  @ApiOkResponse({ type: StaffOrderViewDto })
  accept(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExpectedStatusDto,
  ) {
    return this.staff.act(
      requireStaffOrganizationId(req),
      id,
      { type: 'accept' },
      req.user.id,
      dto.expectedStatus,
    );
  }

  @StaffAccess('orders')
  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Rad etish (to'langan bo'lsa pul qaytariladi)" })
  @ApiOkResponse({ type: StaffOrderViewDto })
  reject(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectOrderDto,
  ) {
    return this.staff.act(
      requireStaffOrganizationId(req),
      id,
      { type: 'reject', reason: dto.reason, refund: dto.refund },
      req.user.id,
      dto.expectedStatus,
    );
  }

  @StaffAccess('orders')
  @Post(':id/advance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Keyingi bosqichga o'tkazish (tayyorlanmoqda → yo'lda/tayyor → yakunlandi)",
  })
  @ApiOkResponse({ type: StaffOrderViewDto })
  advance(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: KitchenStepDto,
  ) {
    return this.staff.act(
      requireStaffOrganizationId(req),
      id,
      { type: 'next', settledWith: dto.settledWith },
      req.user.id,
      dto.expectedStatus,
      dto.override,
    );
  }

  @StaffAccess('orders')
  @StepUp('refund_marked_manual')
  @Post(':id/refund/manual')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'The money was returned by hand (docs/PAYMENTS.md, 4.5): paymentStatus refund_manual → refunded, refund.source manual; otherwise 409 refund_not_manual',
  })
  @ApiOkResponse({ type: StaffOrderViewDto })
  async markRefundedManually(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ManualRefundDto,
  ) {
    const organizationId = requireStaffOrganizationId(req);
    await this.refunds.markManual(organizationId, id, req.user.id, dto.note);
    return this.staff.get(organizationId, id);
  }

  @StaffAccess('orders')
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Aniq holatga o'tkazish (holatlar mashinasi ruxsat bergan taqdirda)",
  })
  @ApiOkResponse({ type: StaffOrderViewDto })
  setStatus(
    @Req() req: StaffRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetOrderStatusDto,
  ) {
    return this.staff.act(
      requireStaffOrganizationId(req),
      id,
      {
        type: 'set',
        status: dto.status,
        settledWith: dto.settledWith,
        refund: dto.refund,
        reason: dto.reason,
      },
      req.user.id,
      dto.expectedStatus,
      dto.override,
    );
  }
}
