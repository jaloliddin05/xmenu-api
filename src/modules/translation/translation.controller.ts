import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { TranslationService } from './translation.service';
import { TranslationDto } from './dto';
import { RateLimitService } from '../auth/services/rate-limit.service';
import { translationIpRate, translationRate } from './translation.limits';
import {
  rateLimitKeyIp,
  requestCtx,
  requireStaffOrganizationId,
  type StaffRequest,
} from 'src/infra/http/request-helpers';
import { AppException } from 'src/infra/errors/app-exception';
import { StaffAccess } from 'src/modules/auth/access/staff-access.decorator';

@ApiTags('Translation')
@Controller('translation')
export class TranslationController {
  constructor(
    private readonly translationService: TranslationService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @StaffAccess('venue')
  @Post()
  @ApiOperation({
    summary:
      'Translate menu text (owner token required; rate limited per owner, 429 rate_limited; daily ceilings per venue and platform, 429 translation_limit; unknown promptName, 400 validation_error)',
  })
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() data: TranslationDto,
    @Req() req: StaffRequest & Request,
  ) {
    const userId = req?.user?.id;
    if (!userId) throw new AppException('unauthorized');
    const { limit, ttlSeconds } = translationRate();
    const ipRate = translationIpRate();
    await this.rateLimit.hit([
      { key: `translation:user:${userId}`, limit, ttlSeconds },
      {
        key: `translation:ip:${rateLimitKeyIp(requestCtx(req).ip)}`,
        ...ipRate,
      },
    ]);
    return await this.translationService.translate(
      data.text,
      data.promptName,
      requireStaffOrganizationId(req),
    );
  }
}
