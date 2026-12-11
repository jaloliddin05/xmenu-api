import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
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
  DeliveryZoneInputDto,
  DeliveryZoneOrderDto,
  DeliveryZonesViewDto,
} from '../dto/delivery-zone.dto';
import { DeliveryZoneService } from '../services/delivery-zone.service';

const WRITE_ERRORS =
  'delivery_zone_invalid_polygon (fields[].code: too_few_points, too_many_points, invalid_point, outside_uzbekistan, self_intersection, whole_area_exists), zone_price_required (an active zone without a price in mode zone or zone_distance), delivery_enabled_without_zone (the last active zone of a delivering branch)';

/**
 * Owner (dashboard): delivery zones of a branch (docs/DELIVERY.md, sections 2, 4, 9). Every answer is the whole
 * list of the branch with warnings (overlaps, zones beyond the venue delivery area).
 */
@ApiTags('Branch')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({
  type: ErrorResponse,
  description: 'No or invalid owner token',
})
@ApiForbiddenResponse({
  type: ErrorResponse,
  description: 'The role lacks the venue permission (operators)',
})
@ApiNotFoundResponse({
  type: ErrorResponse,
  description: 'Not your branch or no such zone (another venue looks missing)',
})
@Controller('branch')
export class DeliveryZoneController {
  constructor(private readonly zones: DeliveryZoneService) {}

  @StaffAccess('venue')
  @Get(':id/delivery-zones')
  @ApiOperation({
    summary: 'Delivery zones of the branch in their order, with warnings',
  })
  @ApiOkResponse({ type: DeliveryZonesViewDto })
  list(@Param('id', ParseUUIDPipe) id: string, @Req() req: StaffRequest) {
    return this.zones.list(requireStaffOrganizationId(req), id);
  }

  @StaffAccess('venue')
  @Post(':id/delivery-zones')
  @ApiOperation({
    summary:
      'Add a zone at the bottom of the list (polygon null = the whole venue delivery area); at most 20 per branch',
  })
  @ApiCreatedResponse({
    type: DeliveryZonesViewDto,
    description: 'The whole list of the branch with the new zone',
  })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'validation_error',
  })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'delivery_zone_limit: the branch has 20 zones',
  })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponse,
    description: WRITE_ERRORS,
  })
  create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeliveryZoneInputDto,
    @Req() req: StaffRequest,
  ) {
    return this.zones.create(requireStaffOrganizationId(req), id, dto);
  }

  @StaffAccess('venue')
  @Put(':id/delivery-zones/order')
  @ApiOperation({
    summary:
      'Order of the zones: every zone id of the branch once, top first (the top one wins where zones overlap)',
  })
  @ApiOkResponse({ type: DeliveryZonesViewDto })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'validation_error (ids: mismatch)',
  })
  reorder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeliveryZoneOrderDto,
    @Req() req: StaffRequest,
  ) {
    return this.zones.reorder(requireStaffOrganizationId(req), id, dto.ids);
  }

  @StaffAccess('venue')
  @Put(':id/delivery-zones/:zoneId')
  @ApiOperation({ summary: 'Replace a zone (every field)' })
  @ApiOkResponse({ type: DeliveryZonesViewDto })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'validation_error',
  })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponse,
    description: WRITE_ERRORS,
  })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: DeliveryZoneInputDto,
    @Req() req: StaffRequest,
  ) {
    return this.zones.update(requireStaffOrganizationId(req), id, zoneId, dto);
  }

  @StaffAccess('venue')
  @Delete(':id/delivery-zones/:zoneId')
  @ApiOperation({ summary: 'Delete a zone' })
  @ApiOkResponse({ type: DeliveryZonesViewDto })
  @ApiUnprocessableEntityResponse({
    type: ErrorResponse,
    description:
      'delivery_enabled_without_zone: the last active zone of a delivering branch',
  })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Req() req: StaffRequest,
  ) {
    return this.zones.remove(requireStaffOrganizationId(req), id, zoneId);
  }
}
