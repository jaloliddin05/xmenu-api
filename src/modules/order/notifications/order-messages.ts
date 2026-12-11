import { isKitchenStep } from '../domain/kitchen';
import { isOnlineMethod, paidAtDoor } from '../domain/delivery-payment';
import type { Lang } from 'src/infra/http/request-helpers';
import { CUSTOMER_TEXTS, guestSum } from './customer-messages';
import type { OrderWithItems } from '../services/order-view';
import {
  nextRestaurantStatus,
  OrderStatusName,
  PAYMENT_EXPIRED_REASON,
} from '../domain/order-state-machine';

/**
 * Telegram xabarlari matni (sof funksiyalar). parse_mode=HTML: foydalanuvchi
 * kiritgan har qanday matn (taom nomi, izoh, manzil) esc() dan o'tadi —
 * aks holda `<` yoki `&` Telegram'ning butun xabarni rad etishiga olib keladi.
 */
export const esc = (s: string | null | undefined): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

export const fmtSum = (n: number): string =>
  `${new Intl.NumberFormat('ru-RU').format(n).replace(/\u00A0|\u202F/g, ' ')} сум`;

const STATUS_LABEL: Record<OrderStatusName, string> = {
  awaiting_payment: '💳 Ожидает оплаты',
  payment_failed: '⚠️ Оплата не прошла',
  pending_acceptance: '🆕 Ждёт подтверждения',
  accepted: '✅ Принят',
  preparing: '👨‍🍳 Готовится',
  on_the_way: '🛵 В пути',
  ready: '🛍 Готов к выдаче',
  problem_at_door: '🚪 Проблема у двери',
  completed: '🏁 Выполнен',
  cancelled: '❌ Отменён',
  returned_to_restaurant: '↩️ Возвращён в ресторан',
  handed_to_external: '↗️ Передан внешней службе',
};

export const statusLabel = (
  s: OrderStatusName,
  fulfillment: 'delivery' | 'pickup' = 'pickup',
) =>
  s === 'ready' && fulfillment === 'delivery'
    ? '📦 Готов, ждёт курьера'
    : STATUS_LABEL[s];

const PAYMENT_LABEL = {
  cash: 'Наличными',
  card: 'Картой курьеру',
  click: 'Click',
  payme: 'Payme',
} as const;

export function buildRestaurantText(order: OrderWithItems): string {
  const lines: string[] = [];
  lines.push(
    `<b>Заказ №${order.number}</b> · ${statusLabel(order.status as OrderStatusName, order.fulfillment)}`,
  );
  lines.push(
    `🏪 ${esc(order.branch.title)} · ${order.fulfillment === 'delivery' ? '🛵 Доставка' : '🛍 Самовывоз'}`,
  );

  const paid = order.payment_status === 'paid';
  lines.push(
    `💳 ${PAYMENT_LABEL[order.payment_method]}${paidAtDoor(order.payment_method) ? '' : paid ? ' — оплачено' : ' — не оплачено'}`,
  );
  if (order.cash_change_from != null)
    lines.push(`💵 Сдача с ${fmtSum(order.cash_change_from)}`);
  lines.push('');

  for (const item of [...order.items].sort((a, b) => a.position - b.position)) {
    const extras = [...item.options]
      .sort((a, b) => a.position - b.position)
      .map((o) => esc(o.name));
    lines.push(
      `• ${esc(item.name)} ×${item.quantity} — ${fmtSum(item.unit_price * item.quantity)}`,
    );
    if (extras.length) lines.push(`   <i>${extras.join(', ')}</i>`);
  }
  lines.push('');
  if (order.delivery_fee > 0)
    lines.push(`Доставка: ${fmtSum(order.delivery_fee)}`);
  lines.push(`<b>Итого: ${fmtSum(order.total)}</b>`);
  lines.push('');
  if (order.phone) lines.push(`📞 ${esc(order.phone)}`);

  const a = order.address_snapshot as {
    address?: string;
    entrance?: string;
    floor?: string;
    apartment?: string;
    comment?: string;
  } | null;
  if (order.fulfillment === 'delivery' && a?.address) {
    const details = [
      a.entrance && `подъезд ${a.entrance}`,
      a.floor && `этаж ${a.floor}`,
      a.apartment && `кв. ${a.apartment}`,
    ]
      .filter(Boolean)
      .join(', ');
    lines.push(`📍 ${esc(a.address)}${details ? ` (${esc(details)})` : ''}`);
    if (a.comment) lines.push(`🧭 ${esc(a.comment)}`);
  }
  if (order.comment) lines.push(`💬 ${esc(order.comment)}`);

  if (order.status === 'cancelled') {
    lines.push('');
    lines.push(`Причина: ${esc(order.cancel_reason ?? '—')}`);
  }
  return lines.join('\n');
}

export type InlineKeyboard = {
  inline_keyboard: { text: string; callback_data: string }[][];
};

/**
 * Callback data: o:a|o:r|o:n:<status the button was drawn for>:<orderId>. The status makes a repeated or late
 * press harmless: the order moves only from that status (Telegram limit 64 bytes; the longest status
 * pending_acceptance gives 4 + 18 + 1 + 36 = 59). Buttons drawn before carry no status (o:n:<orderId>).
 */
export const CALLBACK = {
  accept: 'o:a:',
  reject: 'o:r:',
  next: 'o:n:',
  /** Hand over an order paid on receipt: banknotes (o:hc:) or a card (o:hk:) (docs/PAYMENTS.md, section 5) */
  handCash: 'o:hc:',
  handCard: 'o:hk:',
} as const;

export const callbackData = (
  prefix: (typeof CALLBACK)[keyof typeof CALLBACK],
  status: OrderStatusName,
  orderId: string,
) => `${prefix}${status}:${orderId}`;

/**
 * Button for the restaurant's next step, by the status it leads to; a delivery stops at "ready" (the courier moves it
 * on) and passes "preparing" with the venue's kitchen queue.
 */
const NEXT_LABEL: Record<
  'delivery' | 'pickup',
  Partial<Record<OrderStatusName, string>>
> = {
  delivery: { preparing: '👨‍🍳 Начали готовить', ready: '📦 Готов' },
  pickup: {
    preparing: '👨‍🍳 Начали готовить',
    ready: '🛍 Готов к выдаче',
    completed: '🏁 Выдан клиенту',
  },
};

/** What the card buttons depend on besides the order (order/domain/kitchen.ts). */
export interface KeyboardContext {
  /** The venue's kitchen queue in effect: a delivery passes "preparing" */
  trackPreparation: boolean;
  /** iiko leads the kitchen steps: no kitchen button (the dashboard marks them by hand if needed) */
  posControlled: boolean;
}

export function buildRestaurantKeyboard(
  order: Pick<OrderWithItems, 'id' | 'status' | 'fulfillment'> & {
    payment_method: string;
  },
  ctx: KeyboardContext = { trackPreparation: false, posControlled: false },
): InlineKeyboard | null {
  const status = order.status as OrderStatusName;
  if (status === 'pending_acceptance') {
    return {
      inline_keyboard: [
        [
          {
            text: '✅ Принять',
            callback_data: callbackData(CALLBACK.accept, status, order.id),
          },
          {
            text: '❌ Отклонить',
            callback_data: callbackData(CALLBACK.reject, status, order.id),
          },
        ],
      ],
    };
  }
  const next = nextRestaurantStatus(
    status,
    order.fulfillment,
    ctx.trackPreparation,
  );
  const label = next ? NEXT_LABEL[order.fulfillment][next] : undefined;
  // Handing over an order paid on receipt says how the guest paid (settled_with)
  if (next === 'completed' && paidAtDoor(order.payment_method)) {
    return {
      inline_keyboard: [
        [
          {
            text: '🏁 Выдан · наличные',
            callback_data: callbackData(CALLBACK.handCash, status, order.id),
          },
          {
            text: '🏁 Выдан · картой',
            callback_data: callbackData(CALLBACK.handCard, status, order.id),
          },
        ],
      ],
    };
  }
  if (next && label && !(ctx.posControlled && isKitchenStep(status, next))) {
    return {
      inline_keyboard: [
        [
          {
            text: label,
            callback_data: callbackData(CALLBACK.next, status, order.id),
          },
        ],
      ],
    };
  }
  return null;
}

/** Mijozga Telegram orqali yuboriladigan matn (mijoz tilida); null — yubormaymiz. */
export function buildCustomerText(
  order: Pick<
    OrderWithItems,
    | 'number'
    | 'status'
    | 'payment_method'
    | 'payment_status'
    | 'cancelled_by'
    | 'total'
  > &
    Partial<Pick<OrderWithItems, 'cancel_reason' | 'currency'>> &
    Partial<
      Pick<OrderWithItems, 'fulfillment' | 'door_problem' | 'external_service'>
    >,
  from: OrderStatusName | null,
  lang: Lang = 'ru',
  courierName: string | null = null,
): string | null {
  const t = CUSTOMER_TEXTS[lang];
  // An online payment on its way back (refund_manual too: for the guest it is the same, docs/PAYMENTS.md, 4.4)
  const refund =
    isOnlineMethod(order.payment_method) &&
    ['refund_pending', 'refund_manual', 'refunded'].includes(
      order.payment_status,
    )
      ? `
${t.refunding(guestSum(order.total, order.currency ?? 'UZS', lang))}`
      : '';
  const n = order.number;
  switch (order.status) {
    case 'pending_acceptance':
      return from === 'awaiting_payment' ? t.paymentReceived(n) : null;
    case 'accepted':
      return t.accepted(n);
    case 'preparing':
      return t.preparing(n);
    case 'on_the_way':
      return courierName ? t.onTheWayWith(n, esc(courierName)) : t.onTheWay(n);
    case 'ready':
      if (order.fulfillment !== 'delivery') return t.ready(n);
      // "Cannot deliver" puts the order back to ready: the guest does not need that step again
      return from === 'accepted' || from === 'preparing'
        ? t.readyForCourier(n)
        : null;
    case 'problem_at_door':
      return order.door_problem === 'no_answer' ? t.courierAtDoor(n) : null;
    case 'returned_to_restaurant':
      return `${t.returned(n)}${refund}`;
    case 'handed_to_external':
      return t.handedToExternal(n, esc(order.external_service ?? ''));
    case 'completed':
      return t.completed(n);
    case 'cancelled': {
      if (order.cancelled_by === 'customer') return null; // сам отменил — он это видит в приложении
      // The guest left an unpaid order in payment_failed (PAYMENT_FAILED_TTL_HOURS): the timeline shows it
      if (order.cancel_reason === PAYMENT_EXPIRED_REASON) return null;
      return `${t.cancelledByVenue(n)}${refund}`;
    }
    default:
      return null;
  }
}

/**
 * The branch chat card of an order whose personal data was removed (the guest deleted the account or the retention
 * period passed): the number stays so the chat history still makes sense, no buttons.
 */
export function buildGuestDataErasedText(number: number): string {
  return `Заказ №${number}\nДанные гостя удалены`;
}

/** Urgent message to the branch chat about a delivery problem (docs/DELIVERY.md, "Проблемные ситуации"). */
export function buildDeliveryAlertText(
  number: number,
  kind: 'no_answer' | 'refused' | 'cannot_deliver',
  courierName: string | null,
): string {
  const who = courierName ? ` (курьер ${esc(courierName)})` : '';
  switch (kind) {
    case 'no_answer':
      return `📵 <b>Заказ №${number}: курьер у двери и не может дозвониться до гостя${who}.</b>\nЕсли гость не ответит, верните заказ в ресторан или отмените его.`;
    case 'refused':
      return `🚫 <b>Заказ №${number}: гость отказался от заказа${who}.</b>\nВерните заказ в ресторан или отмените его.`;
    case 'cannot_deliver':
      return `⚠️ <b>Срочно: заказ №${number} снова готов и без курьера${who}.</b>\nНазначьте другого курьера.`;
  }
}

/** A delivery timer ran out (domain/delivery-timers.ts): what the branch chat is told. */
export function buildDeliveryTimerText(
  number: number,
  kind: 'pickup' | 'road' | 'door',
  courierName: string | null,
): string {
  const who = courierName ? ` (курьер ${esc(courierName)})` : '';
  switch (kind) {
    case 'pickup':
      return courierName
        ? `⏰ <b>Заказ №${number} готов, но курьер его ещё не забрал${who}.</b>`
        : `⏰ <b>Заказ №${number} готов и ждёт курьера.</b>
Назначьте курьера или передайте заказ внешней службе.`;
    case 'road':
      return `🕐 <b>Заказ №${number} долго в пути${who}.</b>
Свяжитесь с курьером.`;
    case 'door':
      return `⌛ <b>Заказ №${number}: время ожидания у двери вышло${who}.</b>
Верните заказ в ресторан или отмените его.`;
  }
}

/** What the branch chat is told about an order of a venue with iiko (docs/IIKO.md, "Ошибки и сбои"). */
export type PosAlert =
  | { kind: 'retrying'; reason: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'needs_street' }
  | { kind: 'sent'; posNumber: string | null }
  | { kind: 'cancelled' }
  | { kind: 'conflict'; posStatus: string }
  | { kind: 'delivered_push_failed' }
  | { kind: 'statuses_late' }
  | { kind: 'cancel_in_pos' };

/** Reasons a POS order failed (pos_order.error), as the operator reads them. */
const POS_REASON: Record<string, string> = {
  pos_unavailable: 'iiko не отвечает',
  pos_not_taken: 'касса iiko не взяла заказ (проверьте, что касса включена)',
  pos_rejected_stop_list: 'iiko отклонил заказ: позиция в стоп-листе',
  pos_rejected_price: 'iiko не принял цену позиции (возможно, «Доставка»)',
  pos_rejected_data: 'iiko отклонил данные заказа',
  pos_key_invalid:
    'ключ API iiko отозван или истёк: владельцу нужно переподключить iiko',
  pos_module_missing: 'в iiko не подключён модуль доставки',
  pos_access_denied: 'у ключа API iiko нет нужных прав',
  pos_access_blocked: 'доступ к iiko заблокирован (подписка)',
  unmapped_branch: 'филиал не связан с группой терминалов iiko',
  unmapped_item: 'позиции заказа нет во внешнем меню iiko',
  unmapped_payment: 'способ оплаты не связан с типом оплаты iiko',
  unmapped_delivery_item: 'не выбрана позиция «Доставка» iiko',
};

export const posReasonText = (reason: string): string =>
  POS_REASON[reason] ?? 'ошибка iiko';

export function buildPosAlertText(number: number, alert: PosAlert): string {
  switch (alert.kind) {
    case 'retrying':
      return `⚠️ <b>Заказ №${number} пока не передан в iiko</b>: ${posReasonText(alert.reason)}.\nПовторяем автоматически.`;
    case 'failed':
      return `🚨 <b>Заказ №${number} не передан в iiko</b>: ${posReasonText(alert.reason)}.\nНажмите «Повторить» в карточке заказа или внесите заказ в iiko вручную.`;
    case 'needs_street':
      return `📍 <b>Заказ №${number}: выберите улицу из справочника iiko</b> в карточке заказа, иначе он не уйдёт в iiko.`;
    case 'sent':
      return `✅ Заказ №${number} передан в iiko${alert.posNumber ? ` (№ ${esc(alert.posNumber)} в iiko)` : ''}.`;
    case 'cancelled':
      return `❌ <b>Заказ №${number} отменён в iiko.</b>\nСвяжитесь с гостем.`;
    case 'conflict':
      return `⚠️ <b>Заказ №${number}: статус в iiko (${esc(alert.posStatus)}) не совпадает со статусом в Xmenu.</b>\nПроверьте заказ в iiko.`;
    case 'delivered_push_failed':
      return `⚠️ <b>Заказ №${number}: iiko не принял статус «Доставлен».</b>\nОтметьте доставку в iiko вручную.`;
    case 'statuses_late':
      return `⚠️ <b>Заказ №${number}: iiko не присылает статусы.</b>
Статус обновлён проверкой и может приходить с опозданием до 15 минут. Сверяйте заказ с iiko.`;
    case 'cancel_in_pos':
      return `⚠️ <b>Заказ №${number} отменён в Xmenu, но уже передан в iiko.</b>\nОтмените его в iiko вручную.`;
  }
}

export type RefundManualReasonName =
  | 'payme_cabinet'
  | 'provider_rejected'
  | 'retries_exhausted'
  | 'provider_unknown';

/** What the venue does about a refund that waits for a person (docs/PAYMENTS.md, 4.5) */
const REFUND_TODO: Record<RefundManualReasonName, string> = {
  payme_cabinet:
    'Payme не возвращает деньги автоматически. Отмените платёж в кабинете Payme Business: найдите чек по сумме и времени и нажмите «Отмена».',
  provider_rejected:
    'Click отказал в автоматическом возврате (платёж прошлого месяца, отказ банка карты или не онлайн-карта). Верните деньги гостю сами.',
  retries_exhausted:
    'Click не ответил на запрос возврата, повторы закончились. Проверьте платёж в кабинете Click и верните деньги гостю.',
  provider_unknown:
    'Xmenu не может вернуть этот платёж автоматически. Верните деньги гостю сами.',
};

/**
 * A refund waits for a person: the order number, the sum and what to do; no guest data. `reminder` = the daily
 * repeat while it is still not marked.
 */
export function buildRefundManualText(
  number: number,
  total: number,
  reason: RefundManualReasonName,
  reminder = false,
  paymeCabinetUrl?: string,
): string {
  return [
    `${reminder ? '⏰ Напоминание: нужен' : '💸 Нужен'} <b>возврат по заказу №${number}</b> · ${fmtSum(total)}`,
    REFUND_TODO[reason],
    // PAYME_CABINET_URL: a link only when it is set (docs/PAYMENTS.md, 4.3 p. 1)
    ...(reason === 'payme_cabinet' && paymeCabinetUrl
      ? [`<a href="${esc(paymeCabinetUrl)}">Открыть кабинет Payme Business</a>`]
      : []),
    'После возврата нажмите «Деньги возвращены вручную» в карточке заказа в дашборде.',
  ].join('\n');
}

/** Payme returned the money of an order that was not handed over yet: the order is cancelled (PAYMENTS.md, 4.3) */
export const buildPaymentRefundedText = (number: number): string =>
  `❌ <b>Заказ №${number} отменён: Payme вернул деньги гостю.</b>\nНе выдавайте заказ.`;

/** The menu could not be imported from iiko: every branch chat is told once per failure episode. */
export const POS_MENU_IMPORT_TEXT =
  '⚠️ <b>Меню из iiko не обновилось.</b>\nГости видят прошлое меню. Проверьте внешнее меню и доступ к iiko; владелец может обновить меню вручную в дашборде: «Интеграции → iiko».';

/**
 * iiko stopped accepting the connection of the venue: every branch chat is told once. The cause may
 * be the venue's key or the platform's application (the platform is alerted too), so both are named.
 */
export const POS_RECONNECT_TEXT =
  '🔌 <b>iiko не принял подключение заведения.</b>\nЗаказы принимаются, но в iiko не уходят. Владельцу нужно проверить ключ API в iikoWeb и переподключить iiko в дашборде: «Интеграции → iiko». Если ключ верный, мы уже разбираемся.';

/** Answers of the platform bot to `/bind CODE` in a chat (branch chat binding). */
export const BIND_TEXT = {
  bound: (branchTitle: string) =>
    `✅ Чат привязан к филиалу «${esc(branchTitle)}». Сюда будут приходить новые заказы.`,
  invalid: 'Код неверный или устарел. Получите новый код в дашборде.',
  tooMany: 'Слишком много попыток. Попробуйте позже.',
  groupOnly:
    'Привязать можно только группу. Добавьте бота в группу филиала и отправьте команду там.',
  usage: 'Отправьте команду с кодом из дашборда: /bind КОД',
} as const;
