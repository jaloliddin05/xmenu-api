import { Module } from '@nestjs/common';
import { PrismaModule } from '../_prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { OpsNotifierService } from '../order/notifications/ops-notifier.service';
import { TelegramApiService } from '../order/services/telegram-api.service';
import { TranslationController } from './translation.controller';
import { TranslationService } from './translation.service';
import { TranslationBudgetService } from './translation-budget.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [TranslationController],
  providers: [
    TranslationService,
    TranslationBudgetService,
    // Own instances for the alerts (stateless), as SmsModule does
    TelegramApiService,
    OpsNotifierService,
  ],
  exports: [TranslationService],
})
export class TranslationModule {}
