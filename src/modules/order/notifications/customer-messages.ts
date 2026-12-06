import type { Lang } from 'src/infra/http/request-helpers';

/** The currency label after a sum; any other currency is written by its code */
const CURRENCY_LABEL: Record<Lang, Record<string, string>> = {
  ru: { UZS: 'сум' },
  uz: { UZS: "so'm" },
  en: { UZS: 'UZS' },
};

/** "113 000 сум": groups of three by a plain space, the label in the guest's language */
export function guestSum(amount: number, currency: string, lang: Lang): string {
  const n = new Intl.NumberFormat('ru-RU')
    .format(amount)
    .replace(/\u00A0|\u202F/g, ' ');
  return `${n} ${CURRENCY_LABEL[lang][currency] ?? currency}`;
}

/** "06.12.2026 14:05" in Tashkent time: the moment a refund came back */
export function guestMoment(at: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tashkent',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}

/**
 * Texts a customer gets about their order (Telegram today; the functions know nothing about the
 * channel). Uzbek is Latin script. Keep the three languages equal in meaning. The refund texts are those of the
 * order page of the site (docs/PAYMENTS.md, 4.4; xmenu-client messages, "refundPending", "refunded").
 */
export interface CustomerTexts {
  paymentReceived: (n: number) => string;
  accepted: (n: number) => string;
  preparing: (n: number) => string;
  onTheWay: (n: number) => string;
  onTheWayWith: (n: number, courier: string) => string;
  ready: (n: number) => string;
  readyForCourier: (n: number) => string;
  courierAtDoor: (n: number) => string;
  returned: (n: number) => string;
  handedToExternal: (n: number, service: string) => string;
  completed: (n: number) => string;
  cancelledByVenue: (n: number) => string;
  /** refund_pending and refund_manual alike: for the guest the money is on its way back */
  refunding: (sum: string) => string;
  refunded: (n: number, sum: string, at: string) => string;
}

export const CUSTOMER_TEXTS: Record<Lang, CustomerTexts> = {
  ru: {
    paymentReceived: (n) =>
      `💳 Оплата получена. Заказ №${n} отправлен в ресторан`,
    accepted: (n) => `✅ Ресторан принял заказ №${n}`,
    preparing: (n) => `👨‍🍳 Заказ №${n} готовится`,
    onTheWay: (n) => `🛵 Курьер везёт заказ №${n}`,
    onTheWayWith: (n, c) => `🛵 Заказ №${n} в пути, курьер ${c}`,
    ready: (n) => `🛍 Заказ №${n} готов к выдаче`,
    readyForCourier: (n) => `📦 Заказ №${n} готов и ждёт курьера`,
    courierAtDoor: (n) =>
      `📵 Курьер у двери с заказом №${n} и не может до вас дозвониться`,
    returned: (n) => `↩️ Заказ №${n} возвращён в ресторан`,
    handedToExternal: (n, s) => `🚕 Заказ №${n} передан в службу доставки ${s}`,
    completed: (n) => `🎉 Заказ №${n} выполнен. Приятного аппетита!`,
    cancelledByVenue: (n) => `😔 Заказ №${n} отменён рестораном.`,
    refunding: (sum) =>
      `Возвращаем ${sum} на карту, с которой вы платили. Срок зачисления зависит от банка карты.`,
    refunded: (n, sum, at) =>
      `💸 Заказ №${n}: ${sum} возвращены на карту ${at}. Если деньги не пришли, обратитесь в банк карты.`,
  },
  uz: {
    paymentReceived: (n) =>
      `💳 To'lov qabul qilindi. №${n} buyurtma restoranga yuborildi`,
    accepted: (n) => `✅ Restoran №${n} buyurtmani qabul qildi`,
    preparing: (n) => `👨‍🍳 №${n} buyurtma tayyorlanmoqda`,
    onTheWay: (n) => `🛵 Kuryer №${n} buyurtmani olib kelmoqda`,
    onTheWayWith: (n, c) => `🛵 №${n} buyurtma yo'lda, kuryer ${c}`,
    ready: (n) => `🛍 №${n} buyurtma topshirishga tayyor`,
    readyForCourier: (n) => `📦 №${n} buyurtma tayyor va kuryerni kutmoqda`,
    courierAtDoor: (n) =>
      `📵 Kuryer №${n} buyurtma bilan eshik oldida, sizga qo'ng'iroq qila olmayapti`,
    returned: (n) => `↩️ №${n} buyurtma restoranga qaytarildi`,
    handedToExternal: (n, s) =>
      `🚕 №${n} buyurtma ${s} yetkazib berish xizmatiga topshirildi`,
    completed: (n) => `🎉 №${n} buyurtma bajarildi. Yoqimli ishtaha!`,
    cancelledByVenue: (n) =>
      `😔 №${n} buyurtma restoran tomonidan bekor qilindi.`,
    refunding: (sum) =>
      `Siz to'lagan kartaga ${sum} qaytarilmoqda. Pul tushish muddati karta bankiga bog'liq.`,
    refunded: (n, sum, at) =>
      `💸 №${n} buyurtma: ${sum} ${at} da kartaga qaytarildi. Pul kelmasa, karta bankiga murojaat qiling.`,
  },
  en: {
    paymentReceived: (n) =>
      `💳 Payment received. Order #${n} has been sent to the restaurant`,
    accepted: (n) => `✅ The restaurant accepted order #${n}`,
    preparing: (n) => `👨‍🍳 Order #${n} is being prepared`,
    onTheWay: (n) => `🛵 The courier is on the way with order #${n}`,
    onTheWayWith: (n, c) => `🛵 Order #${n} is on the way, courier ${c}`,
    ready: (n) => `🛍 Order #${n} is ready for pickup`,
    readyForCourier: (n) =>
      `📦 Order #${n} is ready and waiting for the courier`,
    courierAtDoor: (n) =>
      `📵 The courier is at your door with order #${n} and cannot reach you`,
    returned: (n) => `↩️ Order #${n} was returned to the restaurant`,
    handedToExternal: (n, s) =>
      `🚕 Order #${n} was handed to the delivery service ${s}`,
    completed: (n) => `🎉 Order #${n} is completed. Enjoy your meal!`,
    cancelledByVenue: (n) => `😔 Order #${n} was cancelled by the restaurant.`,
    refunding: (sum) =>
      `We are returning ${sum} to the card you paid with. How soon it arrives depends on your card's bank.`,
    refunded: (n, sum, at) =>
      `💸 Order #${n}: ${sum} was returned to your card at ${at}. If the money has not arrived, contact your card's bank.`,
  },
};
