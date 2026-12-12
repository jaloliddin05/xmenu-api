import { Module } from '@nestjs/common';
import { PrismaModule } from '../_prisma/prisma.module';
import { TelegramModule } from '../telegram/telegram.module';
import { TelegramApiService } from '../order/services/telegram-api.service';
import { GuestMessageErasureProcessor } from './guest-message-erasure.processor';
import { GuestMessageErasureQueue } from './guest-message-erasure.queue';
import { GuestMessageErasureService } from './guest-message-erasure.service';
import { PrivacyRetentionQueue } from './privacy-retention.queue';
import { PrivacyRetentionService } from './privacy-retention.service';

/**
 * Retention periods of personal data (docs/PRIVACY-FACTS.md) and the editing of bot messages of anonymized orders;
 * account deletion lives in CustomerModule.
 */
@Module({
  imports: [PrismaModule, TelegramModule],
  providers: [
    PrivacyRetentionService,
    PrivacyRetentionQueue,
    GuestMessageErasureQueue,
    GuestMessageErasureService,
    GuestMessageErasureProcessor,
    TelegramApiService,
  ],
})
export class PrivacyModule {}
