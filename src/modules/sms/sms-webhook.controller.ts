import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipPublicRateLimit } from 'src/infra/http/public-rate-limit';
import { Public } from 'src/modules/auth/decorators/public.decorator';
import { SMSXABARNOMA_WEBHOOK_PATH } from './providers/smsxabarnoma-sms.provider';
import { SmsDeliveryReportService } from './sms-delivery-report.service';

/**
 * Delivery reports of smsxabarnoma (callbackUrl of every SMS). The secret in the path is the only check (the
 * provider does not sign reports); contract: docs/API.md, "Служебные маршруты".
 */
@ApiExcludeController()
@Public()
@SkipPublicRateLimit()
@Controller(SMSXABARNOMA_WEBHOOK_PATH.replace(/^\//, ''))
export class SmsWebhookController {
  constructor(private readonly reports: SmsDeliveryReportService) {}

  @Post(':secret')
  @HttpCode(200)
  async report(@Param('secret') secret: string, @Body() body: unknown) {
    await this.reports.receive(secret, body);
    return { ok: true };
  }
}
