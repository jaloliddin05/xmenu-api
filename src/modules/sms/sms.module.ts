import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SMS_PROVIDER } from './providers/sms-provider.interface';
import { ConsoleSmsProvider } from './providers/console-sms.provider';
import { EskizSmsProvider } from './providers/eskiz-sms.provider';
import { SmsxabarnomaSmsProvider } from './providers/smsxabarnoma-sms.provider';
import { TelegramSmsProvider } from './providers/telegram-sms.provider';
import { PrismaModule } from 'src/modules/_prisma/prisma.module';
import { OpsNotifierService } from 'src/modules/order/notifications/ops-notifier.service';
import { TelegramApiService } from 'src/modules/order/services/telegram-api.service';
import { BudgetedSmsProvider, SmsBudgetService } from './sms-budget.service';
import { resolveSmsProviderName } from './sms-config';
import { SmsMessageStore } from './sms-message.store';
import { SMS_MESSAGE_LOG } from './sms-tokens';
import { SmsAlertService } from './sms-alert.service';
import { SmsDailyService } from './sms-daily.service';
import { SmsDailyQueue } from './sms-daily.queue';
import { SmsDeliveryReportService } from './sms-delivery-report.service';
import { SmsWebhookController } from './sms-webhook.controller';

export {
  isSmsConfigured,
  resolveSmsProviderName,
  smsEnvIssues,
} from './sms-config';
export type { SmsProviderName } from './sms-config';

@Module({
  imports: [
    PrismaModule,
    HttpModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        timeout: configService.get('HTTP_TIMEOUT'),
        maxRedirects: configService.get('HTTP_MAX_REDIRECTS'),
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [SmsWebhookController],
  providers: [
    ConsoleSmsProvider,
    EskizSmsProvider,
    SmsxabarnomaSmsProvider,
    TelegramSmsProvider,
    // Own instances for the alerts (stateless): OrderCoreModule imports this module, not the other way round
    TelegramApiService,
    OpsNotifierService,
    SmsBudgetService,
    SmsAlertService,
    { provide: SMS_MESSAGE_LOG, useClass: SmsMessageStore },
    SmsDailyService,
    SmsDailyQueue,
    SmsDeliveryReportService,
    {
      provide: SMS_PROVIDER,
      // Whatever the provider, every SMS goes through the daily ceilings and gets a delivery record
      useFactory: (
        c: ConsoleSmsProvider,
        e: EskizSmsProvider,
        x: SmsxabarnomaSmsProvider,
        t: TelegramSmsProvider,
        budget: SmsBudgetService,
        log: SmsMessageStore,
        alerts: SmsAlertService,
      ) => {
        const chosen = { console: c, eskiz: e, smsxabarnoma: x, telegram: t }[
          resolveSmsProviderName()
        ];
        return new BudgetedSmsProvider(chosen, budget, log, alerts);
      },
      inject: [
        ConsoleSmsProvider,
        EskizSmsProvider,
        SmsxabarnomaSmsProvider,
        TelegramSmsProvider,
        SmsBudgetService,
        SMS_MESSAGE_LOG,
        SmsAlertService,
      ],
    },
  ],
  exports: [SMS_PROVIDER, SmsBudgetService],
})
export class SmsModule {}
