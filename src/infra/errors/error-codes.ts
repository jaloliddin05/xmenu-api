/**
 * Every error code the API answers with. Front-ends pick the text shown to people by `code`;
 * `message` is a neutral English hint for developers and is never shown.
 *
 * Rules (docs/API.md, "Ошибки"): a code is never renamed and never reused for another meaning. A new
 * meaning gets a new code; the old one stays here with `deprecated` naming its replacement and is
 * no longer thrown. docs/ERRORS.md is generated from this file (npm run openapi).
 */
export interface ErrorCodeSpec {
  status: number;
  /** Default `message` (English, for developers) */
  message: string;
  /** When it happens (docs/ERRORS.md, Russian like the rest of the docs) */
  when: string;
  /** Keys of `details` that may be sent; anything else is dropped by the filter */
  details?: readonly string[];
  /** Sent with `fields[]` (one entry per failed field) */
  fields?: true;
  /** Sent with `retryAfter` and the Retry-After header */
  retryAfter?: true;
  /** No longer thrown: the code that replaced it */
  deprecated?: string;
}

const spec = <T extends Record<string, ErrorCodeSpec>>(codes: T) => codes;

export const ERROR_CODES = spec({
  // Generic: framework errors and resources without a dedicated code
  bad_request: {
    status: 400,
    message: 'Bad request',
    when: 'Запрос не разобран, а точного кода нет',
  },
  invalid_body: {
    status: 400,
    message: 'Request body is not valid JSON',
    when: 'Тело запроса не JSON или обрезано',
  },
  validation_error: {
    status: 400,
    message: 'Validation failed',
    when: 'Тело, query или файл не прошли проверку; поля в `fields`',
    fields: true,
  },
  unauthorized: {
    status: 401,
    message: 'Authentication required',
    when: 'Нет токена сотрудника (владельца или оператора), он неверен, вход завершён или пользователь отключён; неверный секрет вебхука',
  },
  forbidden: {
    status: 403,
    message: 'Forbidden',
    when: 'Действие недоступно этому пользователю: у роли нет нужного права (оператор в настройках, деньгах, сотрудниках), у маршрута нет правила, нет заведения, не администратор платформы; владельца нельзя отключить',
  },
  not_found: {
    status: 404,
    message: 'Not found',
    when: 'Ресурс не найден или принадлежит другому заведению; неизвестный маршрут',
  },
  payload_too_large: {
    status: 413,
    message: 'Payload too large',
    when: 'Файл или тело больше лимита',
    details: ['maxBytes'],
  },
  unsupported_media_type: {
    status: 415,
    message: 'Unsupported media type',
    when: 'Неподдерживаемый `Content-Type`',
  },
  rate_limited: {
    status: 429,
    message: 'Too many requests',
    when: 'Превышен лимит запросов (по IP, номеру или пользователю; заказов гостя за час)',
    retryAfter: true,
  },
  internal_error: {
    status: 500,
    message: 'Internal server error',
    when: 'Непредвиденная ошибка сервера; подробности только в логе по `requestId`',
  },
  unavailable: {
    status: 503,
    message: 'Service temporarily unavailable',
    when: 'Временный сбой (очередь, база); повторить позже',
  },
  platform_misconfigured: {
    status: 503,
    message: 'This feature is not configured on the platform',
    when: 'Функция выключена настройкой платформы (не заведения); `details.feature`: `telegram_bot`, `delivery_link`, `sms`, `domains`, `payments`, `translation`, `order_notifications`, `pos`, `web_push`',
    details: ['feature'],
  },

  // Tenant
  tenant_required: {
    status: 400,
    message: 'X-Tenant-Id header is required',
    when: 'Клиентский запрос без заголовка `X-Tenant-Id`',
  },
  tenant_not_found: {
    status: 404,
    message: 'Tenant not found',
    when: 'Нет активного заведения с таким id (или передан slug вместо id)',
  },
  tenant_inactive: {
    status: 403,
    message: 'Tenant is inactive',
    when: 'Заведение отключено',
  },
  tenant_mismatch: {
    status: 403,
    message: 'Token belongs to another tenant',
    when: 'Токен клиента выдан другим заведением',
  },

  // Customer auth
  invalid_phone: {
    status: 400,
    message: 'Invalid phone number',
    when: 'Номер не `+998XXXXXXXXX`',
  },
  invalid_code: {
    status: 400,
    message: 'Invalid code',
    when: 'Неверный код или код не той длины',
  },
  code_expired: {
    status: 400,
    message: 'Code expired',
    when: 'Код истёк или уже использован; приглашение оператора отменено или уже принято',
  },
  too_many_attempts: {
    status: 429,
    message: 'Too many attempts',
    when: 'Исчерпаны попытки ввода кода (код сгорает) или вход владельца заблокирован',
    retryAfter: true,
  },
  invalid_name: {
    status: 400,
    message: 'Invalid name',
    when: 'Имя клиента пустое или слишком длинное',
  },
  language_not_supported: {
    status: 422,
    message: 'Language not supported',
    when: 'Язык клиента не ru, uz или en либо не включён у заведения',
  },
  registration_expired: {
    status: 400,
    message: 'Registration expired',
    when: 'Заявки нет: истекла, уже подтверждена или неизвестный id',
  },
  invalid_registration_token: {
    status: 400,
    message: 'Invalid registration token',
    when: 'Токен шага с именем неверен или истёк',
  },
  invalid_refresh_token: {
    status: 401,
    message: 'Invalid refresh token',
    when: 'Refresh-токен неизвестен, отозван, истёк или использован повторно',
  },
  missing_token: {
    status: 401,
    message: 'Access token is required',
    when: 'Клиентский маршрут без `Authorization: Bearer`',
  },
  token_expired: {
    status: 401,
    message: 'Access token expired',
    when: 'Access-токен клиента истёк (обновить через refresh)',
  },
  invalid_token: {
    status: 401,
    message: 'Invalid access token',
    when: 'Access-токен клиента неверен или сессия отозвана',
  },
  customer_blocked: {
    status: 403,
    message: 'Customer is blocked',
    when: 'Клиент заблокирован заведением',
  },
  sms_unavailable: {
    status: 503,
    message: 'SMS provider did not accept the message',
    when: 'Провайдер SMS не ответил или отказал; лимиты отправки откатываются',
  },
  sms_limit: {
    status: 429,
    message: 'Daily SMS limit reached',
    when: 'Исчерпан суточный лимит SMS платформы или заведения; `retryAfter` до полуночи по Ташкенту',
    retryAfter: true,
  },
  translation_limit: {
    status: 429,
    message: 'Daily translation limit reached',
    when: 'Исчерпан суточный лимит автоперевода заведения или платформы; `retryAfter` до полуночи по Ташкенту',
    retryAfter: true,
  },
  telegram_unavailable: {
    status: 503,
    message: 'Telegram verification is unavailable',
    when: 'У заведения нет бота или бот не смог доставить код; предложить SMS',
  },
  invalid_telegram_data: {
    status: 401,
    message: 'Invalid Telegram data',
    when: '`initData` Mini App не прошла проверку подписи или устарела',
  },

  // Owner (staff) auth and account
  invalid_credentials: {
    status: 401,
    message: 'Invalid phone or password',
    when: 'Вход владельца: неверный телефон или пароль (ответ одинаковый)',
  },
  phone_taken: {
    status: 409,
    message: 'Phone is already registered',
    when: 'Номер уже принадлежит подтверждённому сотруднику (подтверждение регистрации)',
  },
  wrong_password: {
    status: 400,
    message: 'Current password does not match',
    when: 'Смена пароля или повторное подтверждение (`POST /auth/step-up`): пароль неверен',
  },
  step_up_required: {
    status: 403,
    message: 'Confirm the action with the password',
    when: 'Критичное действие владельца без действующего `X-Step-Up-Token`: заголовка нет, токен неверный, просрочен, выдан для другого входа или другого действия; `details.action`: действие, для которого нужен токен (`POST /auth/step-up` с этим `action`)',
    details: ['action'],
  },
  owner_has_organization: {
    status: 409,
    message: 'Delete the venue first',
    when: 'Удаление аккаунта владельца, у которого есть заведение: сначала удаляется заведение (`DELETE /organization/:id`), аккаунт уходит вместе с ним',
  },
  too_many_invitations: {
    status: 429,
    message: 'Too many open invitations',
    when: 'Приглашение оператора: у заведения уже 10 открытых приглашений; отменить ненужные или дождаться, пока истекут (24 ч)',
  },

  // Addresses
  invalid_address: {
    status: 400,
    message: 'Invalid address',
    when: 'Адрес клиента не прошёл проверку',
  },
  address_not_found: {
    status: 404,
    message: 'Address not found',
    when: 'Адреса нет у этого клиента',
  },
  address_limit_reached: {
    status: 409,
    message: 'Address limit reached',
    when: 'У клиента уже максимум сохранённых адресов',
  },

  // Orders (docs/ORDERS_API.md)
  invalid_order: {
    status: 400,
    message: 'Invalid order',
    when: 'Заказ не собирается (пустой, неверное количество, нет адреса или филиала); `details.items` по позициям',
    details: ['items'],
  },
  invalid_modifiers: {
    status: 422,
    message: 'Invalid modifiers',
    when: 'Неизвестная группа или вариант допа, повтор, не выбран обязательный',
    details: ['items'],
  },
  item_unavailable: {
    status: 409,
    message: 'Some items are unavailable',
    when: 'Блюда нет, оно скрыто или в стоп-листе кассы у филиала; `details.items` (`reason`: `not_available` | `stop_list`)',
    details: ['items'],
  },
  price_changed: {
    status: 409,
    message: 'Prices have changed',
    when: '`expectedTotal` не совпал с суммой по ценам из базы; новые цены в `details`',
    details: ['items', 'subtotal', 'deliveryFee', 'total'],
  },
  delivery_fee_changed: {
    status: 409,
    message: 'Delivery fee has changed',
    when: '`expectedDeliveryFee` не совпал с ценой доставки по текущим настройкам; новый расчёт в `details` (поля ответа `GET /delivery/quote` и `total`)',
    details: [
      'branchId',
      'zoneId',
      'distanceM',
      'fee',
      'feeBeforeFree',
      'isFree',
      'freeFromSum',
      'freeRemaining',
      'minOrderSum',
      'shortfall',
      'total',
    ],
  },
  zone_price_required: {
    status: 422,
    message: 'Delivery zone needs a price',
    when: 'Режим цены `zone` или `zone_distance`, а у активной зоны нет цены; `details.zoneIds`: зоны без цены',
    details: ['zoneIds'],
  },
  delivery_zone_limit: {
    status: 409,
    message: 'Too many delivery zones',
    when: 'У филиала уже 20 зон доставки; `details.limit`',
    details: ['limit'],
  },
  delivery_zone_invalid_polygon: {
    status: 422,
    message: 'Delivery zone polygon is invalid',
    when: 'Контур зоны не годится: меньше 3 или больше 500 точек, точка вне Узбекистана, самопересечение, вторая «Вся зона доставки» у филиала; причина в `fields[].code`',
    fields: true,
  },
  delivery_enabled_without_zone: {
    status: 422,
    message: 'Delivery needs an active zone',
    when: 'Доставку филиала нельзя включить или оставить включённой без активной зоны (включение, выключение или удаление последней зоны)',
  },
  min_order_not_reached: {
    status: 422,
    message: 'Order is below the minimum amount',
    when: 'Сумма без доставки меньше минимальной; `details.minAmount`, `details.shortBy` (сколько не хватает)',
    details: ['minAmount', 'shortBy'],
  },
  out_of_delivery_zone: {
    status: 422,
    message: 'Address is outside the delivery zone',
    when: 'Адрес вне общей зоны доставки заведения или вне активных зон филиалов с доставкой, или у адреса нет координат',
  },
  fulfillment_unavailable: {
    status: 422,
    message: 'Fulfillment type is not available',
    when: 'Тип получения выключен у заведения',
  },
  branch_closed: {
    status: 409,
    message: 'Branch is closed',
    when: 'Филиал закрыт сейчас; `details.opensAt`: ближайшее открытие, ISO 8601 с датой и поясом филиала (как в `GET /branches`), `null`, если в 7 дней открытий нет',
    details: ['opensAt'],
  },
  branch_hours_not_set: {
    status: 422,
    message: 'Branch has no opening hours',
    when: 'У филиала нет расписания',
  },
  payment_method_unavailable: {
    status: 422,
    message: 'Payment method is not available',
    when: 'Способ оплаты не подключён у заведения',
  },
  idempotency_key_required: {
    status: 400,
    message: 'Idempotency-Key header is required',
    when: '`POST /orders` без заголовка `Idempotency-Key`',
  },
  idempotency_key_reused: {
    status: 409,
    message: 'Idempotency key was used for another request',
    when: 'Тот же ключ с другим телом',
  },
  too_many_active_orders: {
    status: 429,
    message: 'Too many active orders',
    when: 'У клиента слишком много незавершённых заказов',
    retryAfter: true,
  },
  cancel_not_allowed: {
    status: 409,
    message: 'Order can no longer be cancelled',
    when: 'Клиент отменяет заказ, который уже принят',
  },
  payment_not_retryable: {
    status: 409,
    message: 'Payment cannot be retried',
    when: 'Повтор оплаты для заказа не в том статусе',
  },
  order_not_found: {
    status: 404,
    message: 'Order not found',
    when: 'Заказа нет у этого клиента или заведения',
  },
  order_status_conflict: {
    status: 409,
    message: 'Action is not available in the current order status',
    when: 'Владелец: действие с заказом недоступно в его статусе; `details.status`',
    details: ['status'],
  },
  settled_with_required: {
    status: 400,
    message: 'How the guest paid is required to hand over this order',
    when: 'Оператор выдаёт заказ с оплатой при получении (`cash`) без `settledWith` (`cash` или `card`)',
  },
  refund_not_manual: {
    status: 409,
    message: 'The refund of this order does not wait for a person',
    when: 'Отметка «деньги возвращены вручную» для заказа, оплата которого не в `refund_manual`; `details.paymentStatus`',
    details: ['paymentStatus'],
  },
  order_courier_locked: {
    status: 409,
    message: 'The courier has picked up the order',
    when: 'Назначить другого курьера или снять курьера после «Забрал» нельзя: только «Не могу доставить» курьера или решение оператора (вернуть, отменить)',
  },
  courier_phone_taken: {
    status: 409,
    message: 'A courier with this phone exists',
    when: 'У заведения уже есть активный курьер с этим телефоном',
  },
  courier_inactive: {
    status: 409,
    message: 'The courier is disabled',
    when: 'Курьер отключён: назначить, пригласить или изменить его нельзя',
  },
  courier_not_on_shift: {
    status: 409,
    message: 'The courier is not on shift',
    when: 'Назначить заказ можно только курьеру на смене',
  },
  order_courier_assigned: {
    status: 409,
    message: 'A courier is assigned to the order',
    when: 'Передать заказ внешней службе можно только без своего курьера: сначала снять его',
  },
  shift_not_awaiting_reconciliation: {
    status: 409,
    message: 'The shift does not wait for reconciliation',
    when: 'Сверить наличные можно один раз и только у закончившейся смены (`awaiting_reconciliation`); `details.status` — статус смены сейчас',
    details: ['status'],
  },
  external_payment_not_pending: {
    status: 409,
    message: 'No payment mark is pending for the order',
    when: 'Отметить оплату можно один раз и только у переданного внешней службе заказа с наличными',
  },
  courier_has_active_orders: {
    status: 409,
    message: 'The courier has unfinished orders',
    when: 'Закрыть смену нельзя, пока на курьере есть незавершённые заказы; `details.activeOrders`',
    details: ['activeOrders'],
  },
  has_active_orders: {
    status: 409,
    message: 'There are unfinished orders',
    when: 'Удалить аккаунт гостя или заведение нельзя, пока есть незавершённые заказы (включая ожидающие оплаты); `details.activeOrders`',
    details: ['activeOrders'],
  },
  delivery_unavailable_no_zone: {
    status: 422,
    message: 'Delivery zone is not set',
    when: 'У заведения не нарисована зона доставки',
    deprecated: 'delivery_not_configured',
  },
  delivery_not_configured: {
    status: 422,
    message: 'Delivery pricing is not set',
    when: 'Доставка не настроена: у заведения нет общей зоны доставки или ни у одного филиала доставка не включена с активной зоной',
  },
  ordering_channel_disabled: {
    status: 422,
    message: 'Ordering channel is disabled',
    when: 'Канал «доставка» выключен (заказ или код входа гостю по SMS)',
  },
  ordering_not_published: {
    status: 422,
    message: 'Ordering is not published',
    when: 'Канал включён, но не опубликован (заказ или код входа гостю по SMS)',
  },

  // Venue settings and publication
  settings_missing: {
    status: 500,
    message: 'Venue settings are missing',
    when: 'Нет строки настроек заведения (ошибка данных, не клиента)',
  },
  invalid_settings: {
    status: 400,
    message: 'Invalid settings',
    when: 'Настройки заведения противоречат друг другу; поля в `fields`',
    fields: true,
  },
  invalid_slug: {
    status: 400,
    message: 'Invalid slug',
    when: 'Slug не по правилам (формат, UUID, зарезервирован)',
  },
  slug_taken: {
    status: 409,
    message: 'Slug is already taken',
    when: 'Slug занят другим заведением',
  },
  telegram_bot_required: {
    status: 422,
    message: 'Connect the venue Telegram bot first',
    when: 'Режим `miniapp`/`both` без подключённого бота',
  },
  delivery_payment_last_method: {
    status: 409,
    message: 'The provider is the last payment method at delivery',
    when: 'Отключение Click/Payme (`POST /payment-provider/:provider/disable`, `PUT` с `isEnabled: false`) оставило бы доставку без способа оплаты: сначала включить наличные или карту курьеру (или своих курьеров)',
  },
  miniapp_required: {
    status: 403,
    message: 'The venue takes orders only in its Telegram Mini App',
    when: 'Режим `miniapp`: заказ или вход гостя без заголовка `X-Telegram-Init-Data`; открыть заведение в Telegram',
  },
  miniapp_init_data_invalid: {
    status: 403,
    message: 'Telegram Mini App data is invalid or expired',
    when: 'Режимы `miniapp`/`both`: `X-Telegram-Init-Data` не подписан ботом заведения или устарел; переоткрыть Mini App',
  },
  publication_incomplete: {
    status: 409,
    message: 'Publication checklist is not complete',
    when: 'Публикация: не выполнены пункты чеклиста; `details.missing`',
    details: ['missing'],
  },

  // Venue bot
  invalid_bot_token: {
    status: 400,
    message: 'Telegram did not accept the bot token',
    when: 'Токен бота не по формату или Telegram его не принял',
  },
  bot_already_connected: {
    status: 409,
    message: 'This bot is connected to another venue',
    when: 'Бот уже подключён к другому заведению',
  },
  bot_not_connected: {
    status: 404,
    message: 'The venue has no connected Telegram bot',
    when: 'Операция с профилем бота без подключённого бота',
  },
  webhook_setup_failed: {
    status: 400,
    message: 'Telegram refused the webhook',
    when: 'Telegram не принял адрес вебхука бота',
  },
  webhook_url_not_https: {
    status: 400,
    message: 'Webhook URL is not https',
    when: 'Адрес API платформы не https',
    deprecated: 'platform_misconfigured',
  },

  // Venue domains
  invalid_host: {
    status: 400,
    message: 'Invalid host name',
    when: 'Домен не является именем хоста; поле в `fields`',
    fields: true,
  },
  reserved_host: {
    status: 400,
    message: 'Reserved host name',
    when: 'IP-адрес или зарезервированная зона; поле в `fields`',
    fields: true,
  },
  platform_host: {
    status: 400,
    message: 'Host belongs to the platform domain',
    when: 'Домен платформы или любой хост под ним; поле в `fields`',
    fields: true,
  },
  domain_taken: {
    status: 409,
    message: 'The domain is verified by another venue',
    when: 'Домен подтверждён другим заведением',
  },
  domain_not_found: {
    status: 404,
    message: 'Domain not found',
    when: 'Домена нет у этого заведения',
  },
  domain_already_added: {
    status: 409,
    message: 'The venue already has this domain',
    when: 'Домен уже добавлен этим заведением',
  },
  domain_limit_reached: {
    status: 422,
    message: 'Domain limit reached',
    when: 'У заведения уже максимум доменов; `details.limit`',
    details: ['limit'],
  },
  domain_verification_failed: {
    status: 422,
    message: 'Ownership check failed',
    when: 'Проверка TXT не прошла; `details.reason`: `record_not_found` | `token_mismatch` | `dns_error`, `details.record` ожидаемая запись',
    details: ['reason', 'record'],
  },

  // Translation
  telegram_request_failed: {
    status: 502,
    message: 'Telegram rejected the request',
    when: 'Bot API отказал в применении пункта профиля бота (`code` пункта в `lastSync`); текст ответа только в логе',
  },
  translation_failed: {
    status: 502,
    message: 'Translation service failed',
    when: 'Сервис перевода не ответил или ответил не по формату',
  },
  translation_unavailable: {
    status: 503,
    message: 'Translation is not configured',
    when: 'Перевод не настроен на платформе',
    deprecated: 'platform_misconfigured',
  },

  // POS integration (iiko, docs/API.md, "Интеграция с кассой (iiko)")
  pos_not_connected: {
    status: 404,
    message: 'The POS is not connected',
    when: 'Интеграция с кассой не начата (нет ключа) или шаг требует предыдущего',
  },
  pos_key_invalid: {
    status: 422,
    message: 'The POS rejected the API key',
    when: 'iiko не выдал маркер по ключу ресторана (неверный, отозван или истёк)',
  },
  pos_access_denied: {
    status: 422,
    message: 'The POS key has no access',
    when: 'У ключа iiko нет прав на метод или организацию, либо адрес сервера не разрешён (ответ iiko 403)',
  },
  pos_module_missing: {
    status: 422,
    message: 'The POS delivery module is not enabled',
    when: 'В организации iiko не подключён модуль доставки (ответ iiko 402 или нет лицензии)',
  },
  pos_access_blocked: {
    status: 422,
    message: 'The POS account is blocked',
    when: 'Доступ к iiko заблокирован (подписка, ответ iiko 423)',
  },
  pos_unavailable: {
    status: 502,
    message: 'The POS did not answer',
    when: 'iiko не ответил, ответил не по формату, ограничил частоту запросов или вернул ошибку сервера; повторить позже',
  },
  pos_external_menu_missing: {
    status: 422,
    message: 'The POS has no external menu',
    when: 'В iiko не настроено внешнее меню (или выбранного больше нет): подключение на шаге «Меню» не завершается',
  },
  pos_links_invalid: {
    status: 422,
    message: 'Invalid POS links',
    when: 'Связи с iiko не сходятся со справочниками iiko или правилами; `fields[]`',
    fields: true,
  },
  pos_setup_incomplete: {
    status: 409,
    message: 'The POS setup is incomplete',
    when: 'Включение интеграции до прохождения всех шагов и проверок; `details.missing` (шаги и проверки)',
    details: ['missing'],
  },
  pos_managed_field: {
    status: 409,
    message: 'This field is managed by the POS',
    when: 'Правка поля, которое ведёт iiko (имя на языке iiko, цена, допы, категория), или удаление позиции из iiko; `fields[]`',
    fields: true,
  },
  pos_courier_mode_locked: {
    status: 409,
    message: 'Courier mode cannot change now',
    when: 'Смена режима курьеров при незавершённых заказах доставки',
  },
  pos_order_state_conflict: {
    status: 409,
    message: 'The order is not in a state for this action',
    when: 'Действие с передачей заказа в iiko не подходит к её состоянию: «Повторить» не для `failed`, «Внесён вручную» для уже переданного, улица для заказа, который её не ждёт, или заказ уже завершён',
  },
  pos_couriers_managed: {
    status: 409,
    message: 'Couriers of this venue are managed in the POS',
    when: 'Курьерская функция Xmenu (курьеры, смены, назначение, внешняя служба, отчёт по курьерам) у заведения в режиме «курьеры iiko»',
  },
  pos_status_managed: {
    status: 409,
    message: 'The status of this order is managed by the POS',
    when: 'Оператор отмечает шаг кухни («Готовится», «Готов») у заказа, переданного в iiko, без `override: true`; `details.status`',
    details: ['status'],
  },
  pos_menu_locked: {
    status: 409,
    message: 'The menu comes from the POS',
    when: 'Создание блюда, категории, группы допов или опции в группе из iiko, пока iiko подключён (включён или ждёт переподключения): меню приходит из iiko',
  },
  pos_busy: {
    status: 409,
    message: 'The POS integration is busy, try again shortly',
    when: 'Отключение iiko, пока идёт импорт меню или обновление стоп-листа и он не закончился за 10 с',
  },
});

export type ErrorCode = keyof typeof ERROR_CODES;

export const ERROR_CODE_LIST = Object.keys(ERROR_CODES) as ErrorCode[];

/** `details.feature` of platform_misconfigured. */
export type MisconfiguredFeature =
  | 'telegram_bot'
  | 'delivery_link'
  | 'sms'
  | 'domains'
  | 'payments'
  | 'translation'
  | 'order_notifications'
  | 'pos'
  | 'web_push';

export const isErrorCode = (code: unknown): code is ErrorCode =>
  typeof code === 'string' && Object.hasOwn(ERROR_CODES, code);

/** Code of a framework HttpException that carries none of its own. */
export function codeForStatus(status: number): ErrorCode {
  const byStatus: Record<number, ErrorCode> = {
    400: 'bad_request',
    401: 'unauthorized',
    403: 'forbidden',
    404: 'not_found',
    413: 'payload_too_large',
    415: 'unsupported_media_type',
    429: 'rate_limited',
    503: 'unavailable',
  };
  return byStatus[status] ?? (status >= 500 ? 'internal_error' : 'bad_request');
}
