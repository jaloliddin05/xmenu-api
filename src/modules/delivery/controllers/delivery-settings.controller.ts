import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { ErrorResponse } from 'src/infra/errors/error-response.dto';
import {
  requireStaffOrganizationId,
  type StaffRequest,
} from 'src/infra/http/request-helpers';
import { StaffAccess } from 'src/modules/auth/access/staff-access.decorator';
import {
  DeliveryFeeBreakdownDto,
  DeliveryFeeCheckDto,
  DeliverySettingsDto,
  DeliverySettingsViewDto,
} from '../dto/delivery-settings.dto';
import { LiveReadOnly } from 'src/modules/live/live-read-only.decorator';
import { DeliverySettingsService } from '../services/delivery-settings.service';

/** Owner (dashboard): the delivery pricing of the venue and the price calculator (docs/DELIVERY.md, 2-3, 9). */
@ApiTags('Organization')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({
  type: ErrorResponse,
  description: 'No or invalid owner token',
})
@ApiForbiddenResponse({
  type: ErrorResponse,
  description:
    'The user has no organization, or the role lacks the venue permission (operators)',
})
@ApiNotFoundResponse({
  type: ErrorResponse,
  description: 'Not your organization (any other id looks missing)',
})
@Controller('organization')
export class DeliverySettingsController {
  constructor(private readonly settings: DeliverySettingsService) {}

  @StaffAccess('venue', { orgParam: 'id' })
  @Get(':id/delivery-settings')
  @ApiOperation({
    summary:
      'Delivery pricing of the venue: mode and its parameters, rounding step, distance coefficient',
  })
  @ApiOkResponse({ type: DeliverySettingsViewDto })
  get(@Param('id') _id: string, @Req() req: StaffRequest) {
    return this.settings.view(requireStaffOrganizationId(req));
  }

  @StaffAccess('venue', { orgParam: 'id' })
  @Put(':id/delivery-settings')
  @ApiOperation({
    summary:
      'Replace the delivery pricing of the venue (every field); takes effect for the next quote and order',
  })
  @ApiOkResponse({ type: DeliverySettingsViewDto })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'validation_error',
  })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponse,
    description:
      'zone_price_required: mode zone or zone_distance while active zones have no price (details.zoneIds)',
  })
  replace(
    @Param('id') _id: string,
    @Body() dto: DeliverySettingsDto,
    @Req() req: StaffRequest,
  ) {
    return this.settings.replace(requireStaffOrganizationId(req), dto);
  }

  @StaffAccess('venue', { orgParam: 'id' })
  @Post(':id/delivery-settings/check')
  @LiveReadOnly()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Price calculator: the price for a straight-line distance and an items sum, with every step of the formula; settings and zone from the body or the saved settings and no zone limits. Writes nothing',
  })
  @ApiOkResponse({ type: DeliveryFeeBreakdownDto })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'validation_error',
  })
  check(
    @Param('id') _id: string,
    @Body() dto: DeliveryFeeCheckDto,
    @Req() req: StaffRequest,
  ) {
    return this.settings.check(requireStaffOrganizationId(req), dto);
  }
}
