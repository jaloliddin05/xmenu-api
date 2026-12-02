import type { StepUpAction } from './step-up.decorator';

const PROVIDER_NAMES: Record<string, string> = {
  click: 'Click',
  payme: 'Payme',
};

/** What changed, in the words of the SMS (no values, no technical details). */
function changeText(action: StepUpAction, provider?: string): string {
  switch (action) {
    case 'payment_keys_changed': {
      const name = provider ? PROVIDER_NAMES[provider] : undefined;
      return name
        ? `изменены платёжные ключи ${name}`
        : 'изменены платёжные ключи';
    }
    case 'telegram_bot_changed':
      return 'подключён новый Telegram-бот';
    case 'telegram_bot_removed':
      return 'отключён Telegram-бот';
    case 'iiko_key_changed':
      return 'изменён ключ iiko';
    case 'iiko_disconnected':
      return 'отключена iiko';
    case 'organization_deleted':
    case 'account_deleted':
      return '';
  }
}

/**
 * SMS to the owner after a critical action. One SMS part (Cyrillic: 70 characters, docs/SMS-TEMPLATES.md), so no
 * venue name: the owner has one venue, and no free text of the venue reaches the platform's sender (audit S-06).
 */
export function ownerSecuritySms(
  action: StepUpAction,
  provider?: string,
): string {
  if (action === 'organization_deleted')
    return 'Xmenu: удалено заведение. Не вы? Смените пароль и напишите в поддержку';
  if (action === 'account_deleted')
    return 'Xmenu: удалён аккаунт владельца. Не вы? Напишите в поддержку.';
  return `Xmenu: ${changeText(action, provider)}. Не вы? Смените пароль.`;
}
