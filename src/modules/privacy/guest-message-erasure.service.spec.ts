import { TelegramApiError } from 'src/modules/telegram/telegram-client';
import {
  GuestMessageErasureRetry,
  GuestMessageErasureService,
} from './guest-message-erasure.service';

type Card = { chat_id: string; message_id: number; lang: string | null };

function setup(
  opts: {
    order?: boolean;
    branchCard?: boolean;
    cards?: Card[];
    bot?: 'ok' | 'none' | 'broken';
    branchOutcome?: { result: unknown; retryable?: true };
    courierCall?: jest.Mock;
  } = {},
) {
  const prisma = {
    customer_order: {
      findUnique: jest.fn(async () =>
        opts.order === false
          ? null
          : {
              number: 42,
              organization_id: 'org1',
              tg_chat_id: opts.branchCard === false ? null : '-100',
              tg_message_id: opts.branchCard === false ? null : 7,
              courier_cards: (opts.cards ?? []).map((c) => ({
                chat_id: c.chat_id,
                message_id: c.message_id,
                courier: { language_code: c.lang },
              })),
            },
      ),
    },
  };
  const platformBot = {
    editMessageTextWithOutcome: jest.fn(
      async () => opts.branchOutcome ?? { result: true },
    ),
  };
  const bots = {
    forTenant: jest.fn(async () => {
      if (opts.bot === 'broken') throw new Error('token does not decrypt');
      return opts.bot === 'none' ? null : { token: 'T' };
    }),
  };
  const telegram = { call: opts.courierCall ?? jest.fn(async () => true) };
  const service = new GuestMessageErasureService(
    prisma as never,
    platformBot as never,
    bots as never,
    telegram as never,
  );
  return { service, platformBot, bots, telegram };
}

const fail = (e: Error) =>
  jest.fn(async () => {
    throw e;
  });
const tgError = (description: string, code?: number) =>
  new TelegramApiError('editMessageText', description, code);

describe('GuestMessageErasureService.erase', () => {
  it('edits the branch chat card to "guest data deleted" without buttons', async () => {
    const s = setup();
    await s.service.erase('o1');
    expect(s.platformBot.editMessageTextWithOutcome).toHaveBeenCalledWith(
      '-100',
      7,
      'Заказ №42\nДанные гостя удалены',
      null,
    );
    // No courier cards: the venue bot is not even looked up
    expect(s.bots.forTenant).not.toHaveBeenCalled();
  });

  it('edits every courier card with the venue bot in the courier language', async () => {
    const s = setup({
      cards: [
        { chat_id: 'c1', message_id: 11, lang: 'en' },
        { chat_id: 'c2', message_id: 12, lang: null },
      ],
    });
    await s.service.erase('o1');
    expect(s.telegram.call).toHaveBeenCalledWith('T', 'editMessageText', {
      chat_id: 'c1',
      message_id: 11,
      text: 'Order #42\nGuest data deleted',
      reply_markup: { inline_keyboard: [] },
    });
    expect(s.telegram.call).toHaveBeenCalledWith(
      'T',
      'editMessageText',
      expect.objectContaining({
        chat_id: 'c2',
        text: 'Заказ №42\nДанные гостя удалены',
      }),
    );
  });

  it('an order without messages, or one that is gone, needs nothing', async () => {
    const none = setup({ branchCard: false });
    await none.service.erase('o1');
    expect(none.platformBot.editMessageTextWithOutcome).not.toHaveBeenCalled();
    const gone = setup({ order: false });
    await expect(gone.service.erase('o1')).resolves.toBeUndefined();
  });

  it('a branch card Telegram refused for good is skipped, a flood limit is retried', async () => {
    const refused = setup({ branchOutcome: { result: null } });
    await expect(refused.service.erase('o1')).resolves.toBeUndefined();
    const flood = setup({ branchOutcome: { result: null, retryable: true } });
    await expect(flood.service.erase('o1')).rejects.toBeInstanceOf(
      GuestMessageErasureRetry,
    );
  });

  it('a courier card: "not modified", a deleted message and a blocked bot are done', async () => {
    const cards = [{ chat_id: 'c1', message_id: 11, lang: 'ru' }];
    for (const e of [
      tgError('Bad Request: message is not modified', 400),
      tgError('Bad Request: message to edit not found', 400),
      tgError('Forbidden: bot was blocked by the user', 403),
    ])
      await expect(
        setup({ cards, courierCall: fail(e) }).service.erase('o1'),
      ).resolves.toBeUndefined();
  });

  it('a courier card: a 429, a 5xx or no answer is retried', async () => {
    const cards = [{ chat_id: 'c1', message_id: 11, lang: 'ru' }];
    for (const e of [
      tgError('Too Many Requests: retry after 5', 429),
      tgError('Bad Gateway', 502),
      tgError('ETIMEDOUT'),
    ])
      await expect(
        setup({ cards, courierCall: fail(e) }).service.erase('o1'),
      ).rejects.toBeInstanceOf(GuestMessageErasureRetry);
  });

  it('no venue bot or a broken one: the courier cards are skipped, nothing throws', async () => {
    const cards = [{ chat_id: 'c1', message_id: 11, lang: 'ru' }];
    for (const bot of ['none', 'broken'] as const) {
      const s = setup({ cards, bot });
      await expect(s.service.erase('o1')).resolves.toBeUndefined();
      expect(s.telegram.call).not.toHaveBeenCalled();
    }
  });
});
