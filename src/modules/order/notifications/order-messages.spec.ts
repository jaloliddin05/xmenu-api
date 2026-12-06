import { CUSTOMER_TEXTS, guestMoment, guestSum } from './customer-messages';
import {
  buildCustomerText,
  buildDeliveryAlertText,
  buildRestaurantKeyboard,
  buildRefundManualText,
  buildPaymentRefundedText,
  buildRestaurantText,
  CALLBACK,
  callbackData,
  esc,
  fmtSum,
} from './order-messages';
import type { OrderWithItems } from '../services/order-view';
import { ORDER_STATUSES } from '../domain/order-state-machine';

const order = (over: Record<string, unknown> = {}): OrderWithItems =>
  ({
    id: '11111111-1111-1111-1111-111111111111',
    number: 1042,
    status: 'pending_acceptance',
    fulfillment: 'delivery',
    payment_method: 'click',
    payment_status: 'paid',
    phone: '+998901234567',
    comment: 'без <лука> & соуса',
    address_snapshot: {
      address: 'Шамол оти 42',
      entrance: '2',
      floor: '5',
      apartment: '17',
      comment: 'ворота синие',
    },
    service_fee: 16000,
    total: 113000,
    cancel_reason: null,
    cancelled_by: null,
    branch: { id: 'b', title: 'Mant <24/7>', address: 'x' },
    items: [
      {
        name: 'Мант & соус',
        quantity: 2,
        unit_price: 48500,
        position: 0,
        options: [
          { name: 'Катык', position: 0 },
          { name: 'Лазжон', position: 1 },
        ],
      },
    ],
    ...over,
  }) as unknown as OrderWithItems;

describe('restaurant message', () => {
  it('escapes all user-controlled text (HTML parse mode)', () => {
    const text = buildRestaurantText(order());
    expect(text).toContain('Mant &lt;24/7&gt;');
    expect(text).toContain('Мант &amp; соус');
    expect(text).toContain('без &lt;лука&gt; &amp; соуса');
    expect(text).not.toMatch(/<лука>/);
  });

  it('shows items with modifiers, totals, payment state and address details', () => {
    const text = buildRestaurantText(order());
    expect(text).toContain('Заказ №1042');
    expect(text).toContain('Мант &amp; соус ×2 — 97 000 сум');
    expect(text).toContain('Катык, Лазжон');
    expect(text).toContain('Итого: 113 000 сум');
    expect(text).toContain('Click — оплачено');
    expect(text).toContain('подъезд 2, этаж 5, кв. 17');
  });

  it('esc / fmtSum', () => {
    expect(esc('<a&b>')).toBe('&lt;a&amp;b&gt;');
    expect(esc(null)).toBe('');
    expect(fmtSum(1234567)).toBe('1 234 567 сум');
  });
});

describe('restaurant keyboard', () => {
  it("pending → accept / reject; callback data fits Telegram's 64 byte limit", () => {
    const kb = buildRestaurantKeyboard(order())!;
    const [accept, reject] = kb.inline_keyboard[0];
    expect(accept.callback_data).toBe(
      'o:a:pending_acceptance:11111111-1111-1111-1111-111111111111',
    );
    expect(reject.callback_data).toBe(
      'o:r:pending_acceptance:11111111-1111-1111-1111-111111111111',
    );
    for (const b of kb.inline_keyboard.flat())
      expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
  });

  it('every button carries the status it was drawn for and fits 64 bytes whatever the status', () => {
    const id = '11111111-1111-1111-1111-111111111111';
    for (const status of ORDER_STATUSES)
      for (const prefix of Object.values(CALLBACK))
        expect(
          Buffer.byteLength(callbackData(prefix, status, id)),
        ).toBeLessThanOrEqual(64);
    expect(
      buildRestaurantKeyboard(
        order({ status: 'preparing', fulfillment: 'pickup' }),
      )!.inline_keyboard[0][0].callback_data,
    ).toBe(`o:n:preparing:${id}`);
  });

  it('follows the order through the kitchen and ends with no buttons', () => {
    expect(
      buildRestaurantKeyboard(
        order({ status: 'accepted' }),
      )!.inline_keyboard[0][0].callback_data.startsWith('o:n:accepted:'),
    ).toBe(true);
    expect(
      buildRestaurantKeyboard(
        order({ status: 'preparing', fulfillment: 'pickup' }),
      )!.inline_keyboard[0][0].text,
    ).toContain('Готов к выдаче');
    expect(
      buildRestaurantKeyboard(
        order({ status: 'ready', fulfillment: 'pickup' }),
      ),
    ).not.toBeNull();
    expect(buildRestaurantKeyboard(order({ status: 'completed' }))).toBeNull();
    // A delivery stops at "ready": picked up and delivered are the courier's buttons, not the branch chat's
    expect(
      buildRestaurantKeyboard(
        order({ status: 'accepted', fulfillment: 'delivery' }),
      )!.inline_keyboard[0][0].text,
    ).toContain('Готов');
    for (const status of ['ready', 'on_the_way', 'problem_at_door'] as const)
      expect(
        buildRestaurantKeyboard(order({ status, fulfillment: 'delivery' })),
      ).toBeNull();
    expect(buildRestaurantKeyboard(order({ status: 'cancelled' }))).toBeNull();
    expect(
      buildRestaurantKeyboard(order({ status: 'awaiting_payment' })),
    ).toBeNull();
  });

  it('the kitchen queue: a delivery gets "started cooking", then "ready"; the button carries its status', () => {
    const queue = { trackPreparation: true, posControlled: false };
    const accepted = buildRestaurantKeyboard(
      order({ status: 'accepted', fulfillment: 'delivery' }),
      queue,
    )!.inline_keyboard[0][0];
    expect(accepted.text).toContain('Начали готовить');
    expect(accepted.callback_data.startsWith('o:n:accepted:')).toBe(true);
    const preparing = buildRestaurantKeyboard(
      order({ status: 'preparing', fulfillment: 'delivery' }),
      queue,
    )!.inline_keyboard[0][0];
    expect(preparing.text).toContain('Готов');
    expect(preparing.callback_data.startsWith('o:n:preparing:')).toBe(true);
    // Turned off while the order was cooking: it still gets "ready"
    expect(
      buildRestaurantKeyboard(
        order({ status: 'preparing', fulfillment: 'delivery' }),
      )!.inline_keyboard[0][0].callback_data.startsWith('o:n:preparing:'),
    ).toBe(true);
  });

  it('an order iiko leads has no kitchen button; accept, reject and "handed over" stay', () => {
    const iiko = { trackPreparation: true, posControlled: true };
    for (const [status, fulfillment] of [
      ['accepted', 'delivery'],
      ['preparing', 'delivery'],
      ['accepted', 'pickup'],
      ['preparing', 'pickup'],
    ] as const)
      expect(
        buildRestaurantKeyboard(order({ status, fulfillment }), iiko),
      ).toBeNull();
    expect(
      buildRestaurantKeyboard(order({ status: 'pending_acceptance' }), iiko)!
        .inline_keyboard[0],
    ).toHaveLength(2);
    expect(
      buildRestaurantKeyboard(
        order({ status: 'ready', fulfillment: 'pickup' }),
        iiko,
      ),
    ).not.toBeNull();
  });
});

describe('customer message languages', () => {
  it.each([
    ['ru', /№1042/, 'готовится'],
    ['uz', /№1042/, 'tayyorlanmoqda'],
    ['en', /#1042/, 'prepared'],
  ] as const)('%s', (lang, num, word) => {
    const text = buildCustomerText(order({ status: 'preparing' }), null, lang)!;
    expect(text).toMatch(num);
    expect(text).toContain(word);
  });

  it('keeps the refund note in every language and Latin script for uz', () => {
    const cancelled = order({
      status: 'cancelled',
      cancelled_by: 'restaurant',
      payment_status: 'refund_pending',
    });
    for (const lang of ['ru', 'uz', 'en'] as const)
      expect(
        buildCustomerText(cancelled, 'pending_acceptance', lang),
      ).toContain('\n');
    expect(
      buildCustomerText(cancelled, 'pending_acceptance', 'uz'),
    ).not.toMatch(/[\u0400-\u04FF]/);
  });
});

describe('customer message', () => {
  it('tells about payment only on the awaiting_payment → pending_acceptance step', () => {
    expect(buildCustomerText(order(), 'awaiting_payment')).toContain(
      'Оплата получена',
    );
    expect(buildCustomerText(order(), null)).toBeNull();
  });

  it('does not message a customer about their own cancellation; mentions the refund otherwise', () => {
    expect(
      buildCustomerText(
        order({ status: 'cancelled', cancelled_by: 'customer' }),
        'accepted',
      ),
    ).toBeNull();
    expect(
      buildCustomerText(
        order({
          status: 'cancelled',
          cancelled_by: 'restaurant',
          payment_status: 'refund_pending',
        }),
        'pending_acceptance',
      ),
    ).toContain('Возвращаем 113 000 сум на карту');
    expect(
      buildCustomerText(
        order({
          status: 'cancelled',
          cancelled_by: 'restaurant',
          payment_method: 'cash',
          payment_status: 'not_required',
        }),
        'pending_acceptance',
      ),
    ).not.toContain('Возвращаем');
  });

  it('a refund that waits for a person is "returning" for the guest too, with the sum (docs/PAYMENTS.md, 4.4)', () => {
    const manual = order({
      status: 'cancelled',
      cancelled_by: 'restaurant',
      payment_method: 'payme',
      payment_status: 'refund_manual',
    });
    expect(buildCustomerText(manual, 'accepted')).toContain(
      'Возвращаем 113 000 сум на карту, с которой вы платили',
    );
    expect(buildCustomerText(manual, 'accepted', 'uz')).toContain(
      "113 000 so'm qaytarilmoqda",
    );
    expect(buildCustomerText(manual, 'accepted', 'en')).toContain(
      'We are returning 113 000 UZS',
    );
  });

  it('a paid delivery returned to the restaurant: the refund line only when the money goes back', () => {
    const returned = (payment_status: string) =>
      buildCustomerText(
        order({
          status: 'returned_to_restaurant',
          payment_method: 'click',
          payment_status,
        }),
        'problem_at_door',
      );
    expect(returned('refund_pending')).toContain('Возвращаем');
    expect(returned('paid')).not.toContain('Возвращаем');
  });
});

describe('guest refund texts', () => {
  it('the refunded message carries the sum and the Tashkent time', () => {
    const at = guestMoment(new Date('2026-12-06T09:05:00Z'));
    expect(at).toBe('06.12.2026 14:05');
    expect(
      CUSTOMER_TEXTS.ru.refunded(7, guestSum(50000, 'UZS', 'ru'), at),
    ).toBe(
      '💸 Заказ №7: 50 000 сум возвращены на карту 06.12.2026 14:05. Если деньги не пришли, обратитесь в банк карты.',
    );
    expect(CUSTOMER_TEXTS.uz.refunded(7, '1', at)).not.toMatch(/[Ѐ-ӿ]/);
    expect(guestSum(1, 'USD', 'en')).toBe('1 USD');
  });
});

describe('customer message for delivery steps', () => {
  const delivery = (status: string, over: Record<string, unknown> = {}) =>
    order({ status, fulfillment: 'delivery', payment_method: 'cash', ...over });
  it('ready: "waiting for the courier" once, not again after "cannot deliver"', () => {
    expect(buildCustomerText(delivery('ready'), 'accepted')).toBe(
      '📦 Заказ №1042 готов и ждёт курьера',
    );
    // With the kitchen queue the order comes from "preparing"
    expect(buildCustomerText(delivery('ready'), 'preparing')).toBe(
      '📦 Заказ №1042 готов и ждёт курьера',
    );
    expect(buildCustomerText(delivery('preparing'), 'accepted')).toBe(
      '👨‍🍳 Заказ №1042 готовится',
    );
    expect(buildCustomerText(delivery('ready'), 'on_the_way')).toBeNull();
    expect(
      buildCustomerText(
        order({ status: 'ready', fulfillment: 'pickup' }),
        'preparing',
      ),
    ).toContain('готов к выдаче');
  });
  it('on the way with the courier name; at the door only when the guest does not answer; returned', () => {
    expect(
      buildCustomerText(delivery('on_the_way'), 'ready', 'ru', 'Bekzod'),
    ).toBe('🛵 Заказ №1042 в пути, курьер Bekzod');
    expect(
      buildCustomerText(
        delivery('problem_at_door', { door_problem: 'no_answer' }),
        'on_the_way',
        'uz',
      ),
    ).toContain("qo'ng'iroq qila olmayapti");
    expect(
      buildCustomerText(
        delivery('problem_at_door', { door_problem: 'refused' }),
        'on_the_way',
      ),
    ).toBeNull();
    expect(
      buildCustomerText(
        delivery('returned_to_restaurant'),
        'problem_at_door',
        'en',
      ),
    ).toBe('↩️ Order #1042 was returned to the restaurant');
  });
  it('the operator alert names the problem and the courier', () => {
    expect(buildDeliveryAlertText(1042, 'cannot_deliver', 'Bek <z>')).toContain(
      'Срочно: заказ №1042 снова готов и без курьера (курьер Bek &lt;z&gt;)',
    );
    expect(buildDeliveryAlertText(1042, 'no_answer', null)).toContain(
      'не может дозвониться',
    );
  });
});

describe('anonymized order', () => {
  it('the restaurant text has no phone line and no "null"', () => {
    const text = buildRestaurantText(order({ phone: null }));
    expect(text).not.toContain('📞');
    expect(text).not.toContain('null');
  });
});

describe('handing over an order paid on receipt (docs/PAYMENTS.md, section 5)', () => {
  const id = '11111111-1111-1111-1111-111111111111';

  it('a cash pickup ready: two buttons, banknotes or a card, each with the status it was drawn for', () => {
    const kb = buildRestaurantKeyboard(
      order({ status: 'ready', fulfillment: 'pickup', payment_method: 'cash' }),
    )!;
    expect(kb.inline_keyboard[0].map((b) => [b.text, b.callback_data])).toEqual(
      [
        ['🏁 Выдан · наличные', `o:hc:ready:${id}`],
        ['🏁 Выдан · картой', `o:hk:ready:${id}`],
      ],
    );
  });

  it('an online pickup keeps one "handed over" button', () => {
    const kb = buildRestaurantKeyboard(
      order({
        status: 'ready',
        fulfillment: 'pickup',
        payment_method: 'payme',
      }),
    )!;
    expect(kb.inline_keyboard[0].map((b) => b.callback_data)).toEqual([
      `o:n:ready:${id}`,
    ]);
  });
});

describe('refund texts for the branch chat (docs/PAYMENTS.md, 4.5)', () => {
  it('number, sum and what to do; a reminder says so; no guest data to put there', () => {
    const t = buildRefundManualText(1042, 125_000, 'payme_cabinet');
    expect(t).toContain('возврат по заказу №1042');
    expect(t).toContain('125 000 сум');
    expect(t).toContain('Payme Business');
    expect(t).toContain('Деньги возвращены вручную');
    // no PAYME_CABINET_URL: no link
    expect(t).not.toContain('<a ');
    expect(
      buildRefundManualText(
        1,
        1,
        'payme_cabinet',
        false,
        'https://cab.example/',
      ),
    ).toContain('<a href="https://cab.example/">');
    expect(
      buildRefundManualText(
        1,
        1,
        'retries_exhausted',
        false,
        'https://cab.example/',
      ),
    ).not.toContain('<a ');
    expect(buildRefundManualText(7, 1000, 'provider_rejected', true)).toContain(
      'Напоминание',
    );
    expect(buildPaymentRefundedText(7)).toContain('Payme вернул деньги');
  });
});
