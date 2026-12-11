import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { TelegramApiService } from 'src/modules/order/services/telegram-api.service';
import { buildGuestDataErasedText } from 'src/modules/order/notifications/order-messages';
import {
  TelegramApiError,
  TelegramClient,
  telegramErrorText,
} from 'src/modules/telegram/telegram-client';
import { TelegramBotService } from 'src/modules/telegram/telegram-bot.service';
import {
  COURIER_TEXTS,
  courierLang,
} from 'src/modules/courier/domain/courier-texts';

/** A Telegram failure worth another attempt (flood limit, Telegram down, no answer): the queue retries the job. */
export class GuestMessageErasureRetry extends Error {}

const notModified = (e: TelegramApiError) =>
  /not modified/i.test(e.description);
const retryable = (e: TelegramApiError) =>
  e.errorCode === undefined || e.errorCode === 429 || e.errorCode >= 500;

/**
 * Edits the bot messages of an anonymized order that show the guest's phone, name or address: the card in the branch
 * chat (platform bot, customer_order.tg_chat_id / tg_message_id) and the cards in the couriers' chats (venue bot,
 * courier_card). Best effort: a message that is gone or cannot be edited, or a venue without its bot, is logged with
 * the order id and skipped; only failures that may pass are thrown for a retry. Editing to the same text again is
 * harmless, so a repeated job is safe. Other bot messages carry no guest data (number, status, courier name).
 */
@Injectable()
export class GuestMessageErasureService {
  private readonly logger = new Logger('GuestMessageErasure');

  constructor(
    private readonly prisma: PrismaService,
    private readonly platformBot: TelegramApiService,
    private readonly bots: TelegramBotService,
    private readonly telegram: TelegramClient,
  ) {}

  async erase(orderId: string): Promise<void> {
    const order = await this.prisma.customer_order.findUnique({
      where: { id: orderId },
      select: {
        number: true,
        organization_id: true,
        tg_chat_id: true,
        tg_message_id: true,
        courier_cards: {
          select: {
            chat_id: true,
            message_id: true,
            courier: { select: { language_code: true } },
          },
        },
      },
    });
    if (!order) return;

    if (order.tg_chat_id && order.tg_message_id) {
      const outcome = await this.platformBot.editMessageTextWithOutcome(
        order.tg_chat_id,
        order.tg_message_id,
        buildGuestDataErasedText(order.number),
        null,
      );
      // Failures are logged by TelegramApiService (Telegram's own description only)
      if (outcome.retryable)
        throw new GuestMessageErasureRetry(
          `order ${orderId}: branch chat card not edited yet`,
        );
    }

    if (order.courier_cards.length === 0) return;
    // A token that no longer decrypts is refused with platform_misconfigured: the cards cannot be edited either way
    const bot = await this.bots
      .forTenant(order.organization_id)
      .catch((e: unknown) => {
        this.logger.warn(
          `Order ${orderId}: venue bot unusable: ${telegramErrorText(e)}`,
        );
        return null;
      });
    if (!bot) {
      this.logger.warn(
        `Order ${orderId}: no venue bot, ${order.courier_cards.length} courier cards not edited`,
      );
      return;
    }
    for (const card of order.courier_cards) {
      const lang = courierLang(card.courier.language_code);
      try {
        await this.telegram.call(bot.token, 'editMessageText', {
          chat_id: card.chat_id,
          message_id: card.message_id,
          text: COURIER_TEXTS[lang].guestDataErased(order.number),
          reply_markup: { inline_keyboard: [] },
        });
      } catch (e) {
        if (!(e instanceof TelegramApiError)) throw e;
        if (notModified(e)) continue;
        this.logger.warn(
          `Order ${orderId}: courier card not edited: ${telegramErrorText(e)}`,
        );
        if (retryable(e))
          throw new GuestMessageErasureRetry(
            `order ${orderId}: courier card not edited yet`,
          );
      }
    }
  }
}
