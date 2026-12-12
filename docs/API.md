# Xmenu API: справочник

Машиночитаемый контракт: `docs/openapi.json` (генерируется `npm run openapi`, тот же документ, что на `/docs`; в
production `/docs` открыт только при `SWAGGER_ENABLED=true`, по умолчанию нет).
Здесь то, чего в OpenAPI не видно: сценарии, коды ошибок, лимиты. Подробно по доменам:

- заказы клиента: `ORDERS_API.md`, устройство заказов на бэкенде: `BACKEND_ORDERS.md`;
- филиалы: `BRANCHES_API.md`;
- бот заведения и подтверждение номера через Telegram: `TELEGRAM_VERIFICATION.md`;
- ревалидация QR и сайта доставки: `REVALIDATE.md`.

## Два контура авторизации

| | Сотрудники (staff: владелец и операторы, админка) | Клиенты (доставка) |
|---|---|---|
| Пути | `/auth/*` и все прочие эндпоинты админки | `/auth/customer/*`, `/customers/*`, `/orders/*` |
| Тенант | заведение сотрудника из access-токена | заголовок `X-Tenant-Id: <organization.id>` (UUID; slug не принимается) |
| Права | роль сотрудника, правило у каждого маршрута (см. «Сотрудники и права») | только свои данные клиента |

## Ошибки

Одна форма для обоих контуров и любого эндпоинта (схема `ErrorResponse` в OpenAPI, ответ `default` у каждой
операции):

```json
{ "code": "validation_error", "message": "theme.brand: brand must be a hex color",
  "status": 400, "fields": [{ "field": "theme.brand", "code": "matches", "message": "brand must be a hex color" }],
  "requestId": "3f1c2a8e-5b7d-4e0a-9c61-2d4f8b7a1e90" }
```

| Поле | Что это |
|---|---|
| `code` | стабильный код в snake_case из одного реестра (`src/infra/errors/error-codes.ts`); полный список с HTTP-статусом, условиями и `details`: `docs/ERRORS.md` (генерируется `npm run openapi`) |
| `message` | подсказка разработчику по-английски; не для показа людям. Текст на экране фронт выбирает по `code` из своего словаря, неизвестный `code` даёт общий текст |
| `status` | тот же HTTP-статус |
| `fields?` | ошибки полей: `field` путь в запросе (`mapCenter.lat`, `languages[1]`, `file`), `code` правило в snake_case (`matches`, `is_in`, `min`, `max`, `is_int`, `max_length`, `required`, `unknown_field` для лишнего поля, доменные `not_in_languages`, `outside_bounds`…), `message` подсказка разработчику |
| `retryAfter?` | секунды до повтора (429), вместе с заголовком `Retry-After` |
| `details?` | данные отдельных кодов, только ключи из реестра (`branch_closed`: `opensAt`, `price_changed`: новые цены…) |
| `requestId` | id запроса, тот же в заголовке `X-Request-Id`; по нему подробности в логе сервера. Входящий `X-Request-Id` от прокси сохраняется, если похож на id (`[A-Za-z0-9-]{8,64}`) |

Ответ с ошибкой всегда `Cache-Control: no-store`.

**Что не попадает в ответ.** Имена переменных окружения, пути, стектрейсы, тексты исключений, ответы внешних
сервисов (Telegram, Click, Payme, OpenAI, Eskiz) и ошибки базы уходят только в лог вместе с `requestId`. Исключения
фреймворка (неизвестный маршрут, `ParseUUIDPipe`, multer) сохраняют статус, но получают код по статусу
(`not_found`, `bad_request`…) и сообщение из реестра; всё прочее непредвиденное: `500 internal_error` без деталей.
Битый JSON: `400 invalid_body`.
Каждый ответ с ошибкой пишет в лог одну строку `[requestId] МЕТОД маршрут статус code`: `warn` для 4xx, `error` с
причиной и стеком для 5xx. Маршрут это шаблон (`/products/:id`, без значений), тела запроса в строке нет, телефоны
в тексте причины маскируются. По «Коду для поддержки» запись находится всегда. `npm run check:user-texts` (шаг CI) проверяет сообщения ошибок и тексты бота.

**Функция выключена настройкой платформы.** Если не хватает настройки платформы (не заведения), ответ
`503 platform_misconfigured` с `details.feature`:

| `feature` | Когда |
|---|---|
| `telegram_bot` | `PUT /telegram-bot`: адрес API платформы не https или ключ шифрования токенов не задан; проверка `initData` без бота заведения и платформенного бота; сохранённый токен бота не расшифровывается (сменён или потерян `PAYMENT_CONFIG_KEY`, значение повреждено): `telegram/start`, проверка `initData`, вебхук бота, `PUT /telegram-bot/profile` и `sync`. Владельцу нужно подключить бота заново (`DELETE` работает) |
| `payments` | сохранение ключей Click/Payme без ключа шифрования |
| `sms` | `otp/request` и регистрация владельца: у выбранного SMS-провайдера нет учётных данных (сбой самого провайдера остаётся `503 sms_unavailable`) |
| `domains` | добавление своего домена без `PLATFORM_DOMAIN` (только development: production без него не стартует) |
| `translation` | `/translation` без ключа OpenAI |
| `order_notifications` | вебхук платформенного бота заказов без секрета |
| `web_push` | `GET /push/public-key` без ключей VAPID (только development: production без них не стартует) |
| `delivery_link` | не ошибка запроса: пункт синхронизации кнопки меню бота `{ status: "skipped", code: "platform_misconfigured", feature: "delivery_link" }` без адреса сайта доставки |

Какие функции выключены и почему, бэкенд печатает при старте (development) или не стартует (production);
без запуска: `npm run check:env`.

**Правила кодов.** Код не переименовывается и не используется повторно для другого смысла. Новый смысл получает
новый код; старый остаётся в реестре с пометкой `deprecated` (в `docs/ERRORS.md` зачёркнут, указана замена) и больше
не отдаётся. Устаревшие сейчас: `webhook_url_not_https` и `translation_unavailable` (оба → `platform_misconfigured`).

## Авторизация владельцев

Пока телефон не подтверждён, ничего не создаётся в БД: заявка на регистрацию ждёт в Redis (30 минут, каждая
повторная отправка продлевает). Код случайный, хранится только его HMAC, в ответах и токенах его нет.
Параметры кода общие с клиентами: `OTP_LENGTH` (6), `OTP_TTL_SECONDS` (300), `OTP_MAX_ATTEMPTS` (5),
`OTP_COOLDOWN_SECONDS` (60). Доставка кода через `SMS_PROVIDER`.

### 1. `POST /auth/register` → 201

```json
{
  "phone": "+998901234567",
  "password": "8-72 символа",
  "name": "Demo Cafe",
  "type": "restaurant | cafe | fast_food | coffee_shop | other",
  "first_name": "Aziz",
  "last_name": "Karimov"
}
```

Ответ: `{ "registrationId": "uuid", "resendAfter": 60, "codeLength": 6, "expiresIn": 300 }`.
`registrationId` не секрет: он нужен, чтобы код подтверждал именно эту заявку. Вторая регистрация на тот же номер
получает свой id и свой код и первую не перехватывает.

Ответ, статус, лимиты и время ответа **одинаковы** для свободного и уже зарегистрированного номера (`409 phone_taken` в
этом потоке нет): по регистрации нельзя узнать, есть ли номер. Если на номер уже есть аккаунт, заявка создаётся так же,
но вместо кода на номер уходит SMS «У вас уже есть аккаунт Xmenu: войдите или восстановите пароль». Кода, который можно
ввести, у такой заявки нет: `check-code` с любым кодом отвечает `400 invalid_code` и после 5 промахов блокируется, как
для обычной заявки. Повторная отправка (`resend-code`) шлёт то же сообщение. Сбой провайдера SMS (`503 sms_unavailable`) тоже
одинаков для обоих случаев.

### 2. `POST /auth/resend-code` → 200

`{ "registrationId": "uuid" }` → `{ "resendAfter": 60, "expiresIn": 300 }`. Старый код перестаёт работать.

### 3. `POST /auth/check-code` → 200

`{ "registrationId": "uuid", "code": "123456" }` (код строкой: ведущие нули значимы).
Создаёт владельца, заведение (slug из названия) и строки настроек `organization_settings` и
`organization_order_settings` со значениями платформы по умолчанию (см. «Настройки заведения»), сразу входит:
`{ "success": true, "user": { ..., "organization": { ... } }, "accessToken": "...", "refreshToken": "..." }`.
Заявка одноразовая.

### 4. `POST /auth/login` → 200

`{ "login": "+998901234567", "password": "..." }` → `{ "accessToken", "refreshToken", "user" }`.
Телефон можно прислать с пробелами, без `+`. Неизвестный номер, неподтверждённый аккаунт и неверный пароль дают
одинаковый ответ `401 invalid_credentials` за одинаковое время. Оператор входит так же; отключённый оператор
отвечает как неизвестный номер. В `user` приходят `role` и `permissions` (раздел «Сотрудники и права»).

### 5. `POST /auth/refresh` → 200

`{ "refreshToken": "..." }` (в теле, не в заголовке) → `{ accessToken, refreshToken }`. Refresh-токен непрозрачный,
хранится хешем в `staff_session` и **одноразовый**: каждый refresh выдаёт новый, старый сгорает (фронт обязан
сохранить новый). Повтор старого токена в течение 30 с (потерянный ответ, параллельные запросы) ещё работает; позже
это считается кражей: отзывается весь вход. Неизвестный, отозванный, истёкший токен или токен удалённого или
неактивного пользователя → `401 invalid_refresh_token`. Срок: 7 дней от последнего refresh, не больше 30 дней от
входа (`STAFF_REFRESH_TTL_DAYS`, `STAFF_SESSION_ABSOLUTE_DAYS`).

### 6. `POST /auth/logout` → 204

`{ "refreshToken": "..." }` отзывает вход (всю цепочку refresh-токенов этого входа); другие устройства не трогает.
Всегда 204: без токена, с неизвестным или уже отозванным токеном тоже. Access-токен отозванного входа перестаёт
приниматься сразу (см. «Сессии»); фронт всё равно удаляет его сам.

### 7. `POST /auth/password/forgot` → 200

`{ "phone": "+998901234567" }` → `{ "resendAfter": 60, "codeLength": 6, "expiresIn": 300 }`. Ответ, лимиты и время
ответа **одинаковы** для зарегистрированного и неизвестного номера (и для неактивного аккаунта): по ответу нельзя
узнать, есть ли номер. Код уходит только владельцу существующего аккаунта, тем же каналом и с теми же параметрами, что
при регистрации (хеш, срок, попытки, пауза, лимиты по номеру и IP). Пауза и лимиты по номеру ведутся отдельно для каждой
цели (регистрация, сброс пароля) и не зависят от того, есть ли аккаунт; счётчик IP общий. SMS отправляется
в фоне, ответ не ждёт провайдера, поэтому сбой доставки в этом ответе не виден (`sms_unavailable` не бывает). Повторный
запрос выдаёт новый код, старый перестаёт работать. Формат номера проверяется: `400 invalid_phone`.

### 8. `POST /auth/password/reset` → 204

`{ "phone": "+998901234567", "code": "123456", "newPassword": "8-72 символа" }`. Код одноразовый и привязан к номеру,
код регистрации не подходит. Ошибки: `invalid_code`, `code_expired` (в том числе для неизвестного номера, у которого
кода нет), `too_many_attempts` (5 неверных кодов, код сгорает), `rate_limited`, `validation_error` (короткий пароль).
После успеха пароль заменён, **все** входы владельца отозваны (refresh-токены и access-токены), блокировка входа по
номеру снята, событие `staff_password_reset` записано в журнал. Токены не выдаются: дальше обычный `POST /auth/login`.

### 9. `POST /auth/password/change` → 204 (нужен access-токен)

`{ "currentPassword": "...", "newPassword": "8-72 символа" }`. Неверный текущий пароль (и аккаунт без пароля):
`400 wrong_password`; не больше 5 попыток за 15 мин на владельца и 20 на IP (`429 rate_limited`). После успеха
отозваны все входы, кроме текущего. Заменяет прежний `PUT /user/change-password/:id`, которого больше нет.

### 10. Сессии (нужен access-токен)

Вход = цепочка refresh-токенов (`family_id`); его id лежит в access-токене как `sid`. Access-токены без `sid` не
принимаются (`401 unauthorized`).

- `GET /auth/sessions` → 200, массив `{ id, device, browser, os, ipMasked, lastActiveAt, createdAt, current }`.
  `device`: `desktop | mobile | tablet | unknown`, `browser` и `os` (`null`, если не распознаны) разбираются из
  User-Agent; `ipMasked`: `203.0.*.*` для IPv4, первые две группы и `*` для IPv6; `lastActiveAt`: последний refresh
  входа (запросы с одним access-токеном между refresh не учитываются), `createdAt`: время входа, `current`: вход,
  из которого сделан запрос. Только свои, неотозванные и неистёкшие.
- `DELETE /auth/sessions/{id}` → 204: завершает один вход (можно и текущий, это выход). Чужой, неизвестный или уже
  завершённый `id` → `404 not_found`, ничего не меняется; не UUID → `400`.
- `DELETE /auth/sessions` → 204: завершает все входы, кроме текущего.

Завершённый вход: его refresh-токен отвечает `401 invalid_refresh_token`, его access-токен отвечает
`401 unauthorized` сразу (метка в Redis `staff:sid:revoked:<sid>` на срок жизни access-токена,
`JWT_ACCESS_TOKEN_EXPIRATION_TIME`). События журнала: `staff_session_revoked`, `staff_sessions_revoked_all`,
`staff_password_changed`.

### 11. `POST /auth/step-up` → 200 (нужен access-токен): повторное подтверждение

Критичные действия владельца требуют свежего ввода пароля. `{ "password": "...", "action": "organization_deleted" }` →
`{ "stepUpToken", "expiresIn": 300 }`. `action`: одно из действий таблицы ниже (обычно `details.action` из ответа
`403 step_up_required`), иначе `400 validation_error` с полем `action`. Токен отправляется заголовком `X-Step-Up-Token`
вместе с обычным `Authorization`; он привязан к пользователю, к текущему входу (`sid`) и к этому действию (`act`),
действует 5 минут и в эти 5 минут принимается для этого действия сколько угодно раз. Подтверждение одного действия
другое не открывает: токен «удалить аккаунт» на удаление заведения не годится. Подпись HS256 отдельным
секретом `STAFF_STEP_UP_SECRET`, `aud` `xmenu:step-up`: access-токен и токен клиента вместо него не принимаются.

- Неверный пароль: `400 wrong_password`, событие `staff_step_up_failed`. Не больше 5 неверных паролей за 15 минут на
  пользователя, дальше `429 rate_limited` с `retryAfter` (и для верного пароля, пока окно не кончится). Верный пароль
  попытку не тратит. Блокировку входа по телефону step-up не трогает. Успех: событие `staff_step_up`.
- Маршрут с пометкой `step-up` в матрице без заголовка, с неверным, просроченным токеном или токеном другого входа,
  пользователя или действия: `403 step_up_required` с `details.action` (какое действие подтвердить), до обработчика
  запрос не доходит. Проверка идёт после права: оператору
  такие маршруты по-прежнему `403 forbidden`, чужое заведение `404`.
- Защищены (`@StepUp`, `src/modules/auth/step-up/step-up.decorator.ts`; тест сверяет список):

  | Маршрут | Событие в `staff_auth_event` |
  |---|---|
  | `PUT /payment-provider/{provider}` | `staff_payment_keys_changed` (`meta.provider`) |
  | `POST /payment-provider/{provider}/disable` | `staff_payment_keys_changed` (`meta.provider`) |
  | `PUT /telegram-bot` | `staff_telegram_bot_changed` |
  | `DELETE /telegram-bot` | `staff_telegram_bot_removed` |
  | `PUT /integrations/iiko/key` | `staff_iiko_key_changed` |
  | `DELETE /integrations/iiko` | `staff_iiko_disconnected` |
  | `DELETE /organization/{id}` | `staff_organization_deleted` |
  | `DELETE /user/{id}` | `staff_account_deleted` |
  | `POST /order/{id}/refund/manual` | `staff_refund_marked_manual` |
  | `POST /organization/{id}/staff` | `staff_operator_invited` |
  | `POST /organization/{id}/staff/{memberId}/disable` | `staff_operator_revoked` |
  | `POST /organization/{id}/domains` | `staff_domain_added` |
  | `POST /organization/{id}/domains/{domainId}/verify` | `staff_domain_verified` |
  | `PUT /organization/{id}/slug` | `staff_slug_changed` |

  `action` в `POST /auth/step-up` равен событию без префикса `staff_` (`operator_invited`, `slug_changed`…).

- После успешного ответа: строка в `staff_auth_event` (`meta: { action, provider? }`, значений ключей и токенов нет) и
  SMS владельцу нет (DevSMS шлёт только коды). Неуспешное действие не записывается. Списка этих событий в API нет
  (только журнал в БД).
- Смены телефона владельца в API нет.

`user` в ответах `login` и `check-code` (и `GET /user/me`): `id, phone, email, first_name, last_name, url, isActive,
created_at, avatar_id` и `organization { id, name, slug, type, is_active, logo { id, url }, banner { id, url },
translations [{ id, lang, description }] }`. Хеша пароля, `owner_id`, `order_seq`, `int_id` и путей файлов на диске
нет.

### Коды ошибок

| HTTP | `code` | Когда |
|---|---|---|
| 400 | `validation_error` | тело не прошло DTO (пароль короче 8, неизвестный `type`...), поля в `fields` |
| 400 | `invalid_phone` | номер не `+998XXXXXXXXX` |
| 400 | `wrong_password` | `password/change`: неверный текущий пароль; `step-up`: неверный пароль |
| 403 | `step_up_required` | критичное действие без действующего `X-Step-Up-Token` (раздел 11) |
| 400 | `invalid_code` | неверный код или код не той длины (попытка не тратится, если формат неверен) |
| 400 | `code_expired` | код истёк или уже использован |
| 400 | `registration_expired` | заявки нет: истекла, уже подтверждена или неизвестный `registrationId` |
| 401 | `invalid_credentials` | вход: неверный телефон или пароль |
| 401 | `invalid_refresh_token` | refresh: токен неизвестен, отозван, истёк или использован повторно |
| 401 | `unauthorized` | access-токен без `sid`, завершённого входа или удалённого пользователя |
| 404 | `not_found` | `DELETE /auth/sessions/{id}`: чужой, неизвестный или уже завершённый вход |
| 409 | `phone_taken` | `check-code`: номер успел стать аккаунтом между заявкой и подтверждением (нужен верный код; из `register` не приходит) |
| 429 | `too_many_attempts` | 5 неверных кодов (код сгорает) или блокировка входа (номер с этого IP или номер целиком) |
| 429 | `rate_limited` | лимиты отправки кода, регистраций, проверок или входов по IP |
| 429 | `sms_limit` | исчерпан суточный потолок SMS платформы; `retryAfter` до полуночи по Ташкенту; заявка не сохраняется, сброс пароля отвечает так же для любого номера |
| 503 | `sms_unavailable` | провайдер SMS не ответил; заявка не сохраняется, лимиты откатываются |
| 503 | `platform_misconfigured` | `details.feature: sms`: у SMS-провайдера платформы нет учётных данных; заявка не сохраняется |

### Лимиты

| Что | Лимит |
|---|---|
| Отправка кода на номер | 1 раз в 60 с, 5 в час, 10 в сутки (на номер и цель: регистрация и сброс пароля считаются отдельно) |
| Отправка кода с IP | 30 в час |
| Регистраций с IP | 10 в час |

Значения по умолчанию боевые. Тестовый стек поднимает их переменными `OTP_PHONE_HOURLY_LIMIT`, `OTP_PHONE_DAILY_LIMIT`,
`OTP_IP_HOURLY_LIMIT` (отправка кода) и `STAFF_REGISTER_IP_HOURLY_LIMIT` (регистрации); в production их менять нельзя.
Пауза 60 с задаётся `OTP_COOLDOWN_SECONDS`. Лимиты одинаковы для зарегистрированных и неизвестных номеров.
| Проверок кода | 10 за 15 мин на номер+IP, 60 за 15 мин на IP |
| Попыток входа с IP | 20 за 15 мин |
| Сброс пароля: проверка кода | 10 за 15 мин на номер+IP, 60 за 15 мин на IP |
| Смена пароля | 5 попыток за 15 мин на владельца, 20 на IP |
| Step-up | 5 неверных паролей за 15 мин на владельца |
| Вход: номер с одного IP | 5 неудач за 15 мин → блокировка 60 с, далее 120, 240... до 1 ч; уровень сбрасывается после суток без блокировок; успешный вход с этого IP обнуляет счётчик пары |
| Вход: номер с любых IP | 20 неудач за 15 мин → блокировка 60 с, далее удвоение до 15 мин; уровень сбрасывается после часа без блокировок; успешный вход его не обнуляет |
| SMS в сутки (сутки по Ташкенту) | `SMS_DAILY_LIMIT_PLATFORM` на платформу (коды и уведомления владельцев считаются только сюда), `SMS_DAILY_LIMIT_TENANT` на заведение (коды гостей, SMS филиалу при эскалации); на 80% одна тревога в ops-чат за сутки, сверх потолка `429 sms_limit` и ещё одна тревога |

Счётчики входа ведутся и для несуществующих номеров: блокировка не выдаёт, есть ли аккаунт. Чужой человек, перебирающий
пароль с нескольких IP, блокирует свои пары, а владельца с его IP только после мягкого порога и ненадолго. Сброс пароля
снимает все блокировки номера (с любых IP).
IP берётся из `X-Forwarded-For` только от доверенного прокси (`TRUST_PROXY`, по умолчанию `loopback`; за Caddy в Docker подсеть сети compose).

## Сотрудники и права

В заведении две роли: **владелец** (регистрирует заведение, может всё) и **оператор** (заказы, назначение курьеров,
смены; без настроек, денег, сотрудников и управления курьерами). Оператор входит в админку своим аккаунтом: тот же `POST /auth/login`, `refresh`,
`logout`, восстановление и смена пароля, сессии, что у владельца (раздел выше). Один пользователь работает в одном
заведении. Связь «пользователь → заведение, роль» хранит `organization_member` (у владельца строка `role = owner`).

### Права и правило «запрещено всё, что не разрешено»

Ответы входа (`login`, `check-code`, `invitation/accept`) и `GET /user/me` несут в `user` поля `role` (`owner` |
`operator`) и `permissions` (список прав роли); дашборд показывает экраны по `permissions`, проверка всё равно на сервере.

| Право | Что открывает | Владелец | Оператор |
|---|---|---|---|
| `account` | свой вход: `GET /user/me`, смена пароля, сессии | ✓ | ✓ |
| `profile` | свой профиль: `PUT /user/:id` (только свой id) | ✓ | ✓ |
| `orders` | заказы: список, карточка, принять, отклонить, статусы, отмена с причиной | ✓ | ✓ |
| `couriers`, `shifts` | список курьеров (для назначения) и смены со сверкой (раздел «Курьеры») | ✓ | ✓ |
| `couriers.manage` | курьеры: добавление, правка, приглашение, отключение | ✓ | — |
| `branches.read` | список филиалов (фильтр заказов) | ✓ | ✓ |
| `menu.read` | чтение меню: категории и блюда | ✓ | ✓ |
| `venue` | заведение и его настройки, изменение филиалов и меню, настройки заказов и цены доставки, платёжные ключи, домены, бот, публикация, перевод, удаление аккаунта | ✓ | — |
| `staff` | сотрудники: список, приглашение, отключение | ✓ | — |

- У каждого маршрута контура сотрудников явное правило (`@StaffAccess(право)` в коде; в OpenAPI поле `x-permission`
  у операции). Маршрут без правила отвечает `403 forbidden` и роняет тест `staff-access.matrix.spec.ts`.
- Нет права у роли → `403 forbidden` до обработчика (ничего не читается и не пишется).
- Путь с id заведения (`/organization/{id}/…`, `/category/for-select/{organizationId}`): чужой id → `404 not_found`.
  Чужие сущности (филиал, блюдо, заказ другого заведения) → `404`, как и раньше (раздел «Доступ к данным админки»).
- Отключённый оператор: любой запрос с его токеном → `401 unauthorized` сразу (роль читается из БД на каждом запросе,
  входы отозваны).
- `GET /application`: только администратор платформы (`PLATFORM_ADMIN_USER_IDS`), роль в заведении не даёт доступа.

### Приглашение оператора

1. Владелец (step-up `operator_invited`): `POST /organization/{id}/staff`
   `{ "phone": "+998901234567", "first_name": "Dilshod", "last_name"?: "…" }` → `202` без тела, после ответа список
   перечитывается. Приглашение действует 24 часа; повторное приглашение того же номера своим заведением (открытого,
   истёкшего или отменённого) продлевает его. Ничего не отправляется: владелец сам говорит оператору открыть дашборд.
   Ответ одинаков для любого номера: номер с аккаунтом (любой сотрудник, в том числе отключённый и сам владелец) или с
   открытым приглашением другого заведения приглашения не получает, в списке его нет, код по нему не уходит (событие
   `staff_invite_refused`). Лимиты: не больше 10 открытых приглашений на заведение (`429 too_many_invitations`,
   проверяется до номера; повторное приглашение уже открытого не считается новым) и 20 приглашений в час
   (`429 rate_limited`).
2. Оператор: `POST /auth/invitation/code` `{ "phone" }` → `200 { resendAfter, codeLength, expiresIn }`. Ответ, лимиты и
   время одинаковы для любого номера (как `password/forgot`): код уходит по SMS, только если у номера есть открытое
   приглашение и нет аккаунта. Лимиты отправки те же, что у регистрации (на номер и цель `invite`).
3. Оператор: `POST /auth/invitation/accept` `{ "phone", "code", "password" }` (пароль 8–72) → `200` как `check-code`:
   `{ success, user (role: operator), accessToken, refreshToken }`. Имя берётся из приглашения. Нет открытого
   приглашения, его отменили или приняли → `400 code_expired`; неверный код → `400 invalid_code`, 5 промахов →
   `429 too_many_attempts`. Проверка кода: 10 за 15 мин на номер+IP, 60 на IP.

### Сотрудники заведения (владелец)

- `GET /organization/{id}/staff` → список: владелец первым, затем операторы по дате добавления.
  `{ id, role, status, phone, firstName, lastName, invitedAt, inviteExpiresAt, activatedAt, disabledAt }`;
  `status`: `invited` (ждёт оператора), `expired` (срок вышел, пригласите снова), `active`, `disabled`.
- `POST /organization/{id}/staff/{memberId}/disable` (step-up `operator_revoked`) → `204`. Оператор отключается: аккаунт выключен, все его входы
  завершаются сразу, вход и восстановление пароля отвечают как для неизвестного номера. Приглашение отменяется.
  Повтор ничего не меняет (`204`). Владельца отключить нельзя: `403 forbidden`. Чужой `memberId` → `404`.
  Включения обратно нет: номер отключённого оператора занят (новое приглашение его молча не создаёт).

### Матрица маршрутов

Генерируется `npm run openapi` из правил в коде; CI проверяет, что она не устарела. «Заведение в пути»: параметр,
который должен быть id своего заведения. «Пароль»: `step-up` — нужен `X-Step-Up-Token` (раздел «Авторизация
владельцев», 11).

<!-- access-matrix:start (npm run openapi) -->
| Метод | Путь | Право | Заведение в пути | Пароль | Владелец | Оператор |
|---|---|---|---|---|---|---|
| POST | `/additional-product` | `venue` |  |  | ✓ | — |
| DELETE | `/additional-product/{id}` | `venue` |  |  | ✓ | — |
| PUT | `/additional-product/{id}` | `venue` |  |  | ✓ | — |
| POST | `/additional-product/group` | `venue` |  |  | ✓ | — |
| DELETE | `/additional-product/group/{id}` | `venue` |  |  | ✓ | — |
| PUT | `/additional-product/group/{id}` | `venue` |  |  | ✓ | — |
| GET | `/application` | администратор платформы |  |  | — | — |
| POST | `/auth/password/change` | `account` |  |  | ✓ | ✓ |
| DELETE | `/auth/sessions` | `account` |  |  | ✓ | ✓ |
| GET | `/auth/sessions` | `account` |  |  | ✓ | ✓ |
| DELETE | `/auth/sessions/{id}` | `account` |  |  | ✓ | ✓ |
| POST | `/auth/step-up` | `account` |  |  | ✓ | ✓ |
| GET | `/branch` | `branches.read` |  |  | ✓ | ✓ |
| POST | `/branch` | `venue` |  |  | ✓ | — |
| DELETE | `/branch/{id}` | `venue` |  |  | ✓ | — |
| PATCH | `/branch/{id}` | `venue` |  |  | ✓ | — |
| GET | `/branch/{id}/delivery-pricing` | `venue` |  |  | ✓ | — |
| PUT | `/branch/{id}/delivery-pricing` | `venue` |  |  | ✓ | — |
| GET | `/branch/{id}/delivery-pricing/check` | `venue` |  |  | ✓ | — |
| GET | `/branch/{id}/delivery-zones` | `venue` |  |  | ✓ | — |
| POST | `/branch/{id}/delivery-zones` | `venue` |  |  | ✓ | — |
| DELETE | `/branch/{id}/delivery-zones/{zoneId}` | `venue` |  |  | ✓ | — |
| PUT | `/branch/{id}/delivery-zones/{zoneId}` | `venue` |  |  | ✓ | — |
| PUT | `/branch/{id}/delivery-zones/order` | `venue` |  |  | ✓ | — |
| POST | `/branch/{id}/exceptions` | `venue` |  |  | ✓ | — |
| DELETE | `/branch/{id}/exceptions/{exceptionId}` | `venue` |  |  | ✓ | — |
| DELETE | `/branch/{id}/telegram-chat` | `venue` |  |  | ✓ | — |
| POST | `/branch/{id}/telegram-chat/code` | `venue` |  |  | ✓ | — |
| PUT | `/branch/{id}/working-hours` | `venue` |  |  | ✓ | — |
| GET | `/category` | `menu.read` |  |  | ✓ | ✓ |
| POST | `/category` | `venue` |  |  | ✓ | — |
| DELETE | `/category/{id}` | `venue` |  |  | ✓ | — |
| GET | `/category/{id}` | `menu.read` |  |  | ✓ | ✓ |
| PUT | `/category/{id}` | `venue` |  |  | ✓ | — |
| PATCH | `/category/{id}/activate` | `venue` |  |  | ✓ | — |
| GET | `/category/for-select/{organizationId}` | `menu.read` | `organizationId` |  | ✓ | ✓ |
| PATCH | `/category/index` | `venue` |  |  | ✓ | — |
| GET | `/couriers` | `couriers` |  |  | ✓ | ✓ |
| POST | `/couriers` | `couriers.manage` |  |  | ✓ | — |
| PATCH | `/couriers/{id}` | `couriers.manage` |  |  | ✓ | — |
| POST | `/couriers/{id}/disable` | `couriers.manage` |  |  | ✓ | — |
| POST | `/couriers/{id}/invitation` | `couriers.manage` |  |  | ✓ | — |
| PUT | `/couriers/{id}/pay-rate` | `venue` |  |  | ✓ | — |
| GET | `/couriers/pay-rates` | `venue` |  |  | ✓ | — |
| GET | `/delivery/regions` | `venue` |  |  | ✓ | — |
| GET | `/delivery/regions/{code}` | `venue` |  |  | ✓ | — |
| GET | `/events/staff` | `orders` |  |  | ✓ | ✓ |
| GET | `/external-services` | `orders` |  |  | ✓ | ✓ |
| DELETE | `/integrations/iiko` | `venue` |  | step-up | ✓ | — |
| GET | `/integrations/iiko` | `venue` |  |  | ✓ | — |
| POST | `/integrations/iiko/checks` | `venue` |  |  | ✓ | — |
| PUT | `/integrations/iiko/couriers` | `venue` |  |  | ✓ | — |
| GET | `/integrations/iiko/dictionaries` | `venue` |  |  | ✓ | — |
| POST | `/integrations/iiko/enable` | `venue` |  |  | ✓ | — |
| PUT | `/integrations/iiko/key` | `venue` |  | step-up | ✓ | — |
| PUT | `/integrations/iiko/links` | `venue` |  |  | ✓ | — |
| POST | `/integrations/iiko/menu/import` | `venue` |  |  | ✓ | — |
| POST | `/integrations/iiko/menu/preview` | `venue` |  |  | ✓ | — |
| POST | `/integrations/iiko/menu/rematch` | `venue` |  |  | ✓ | — |
| PUT | `/integrations/iiko/organization` | `venue` |  |  | ✓ | — |
| GET | `/integrations/iiko/organizations` | `venue` |  |  | ✓ | — |
| GET | `/order` | `orders` |  |  | ✓ | ✓ |
| GET | `/order-settings` | `venue` |  |  | ✓ | — |
| PUT | `/order-settings` | `venue` |  |  | ✓ | — |
| GET | `/order/{id}` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/accept` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/advance` | `orders` |  |  | ✓ | ✓ |
| DELETE | `/order/{id}/courier` | `orders` |  |  | ✓ | ✓ |
| PUT | `/order/{id}/courier` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/external` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/external-payment` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/pos/manual` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/pos/retry` | `orders` |  |  | ✓ | ✓ |
| PUT | `/order/{id}/pos/street` | `orders` |  |  | ✓ | ✓ |
| GET | `/order/{id}/pos/streets` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/refund/manual` | `orders` |  | step-up | ✓ | ✓ |
| POST | `/order/{id}/reject` | `orders` |  |  | ✓ | ✓ |
| POST | `/order/{id}/status` | `orders` |  |  | ✓ | ✓ |
| GET | `/order/board` | `orders` |  |  | ✓ | ✓ |
| GET | `/order/refunds` | `orders` |  |  | ✓ | ✓ |
| DELETE | `/organization/{id}` | `venue` | `id` | step-up | ✓ | — |
| GET | `/organization/{id}` | `venue` | `id` |  | ✓ | — |
| PUT | `/organization/{id}` | `venue` | `id` |  | ✓ | — |
| PUT | `/organization/{id}/channels` | `venue` | `id` |  | ✓ | — |
| GET | `/organization/{id}/delivery-area` | `venue` | `id` |  | ✓ | — |
| PUT | `/organization/{id}/delivery-area` | `venue` | `id` |  | ✓ | — |
| GET | `/organization/{id}/delivery-settings` | `venue` | `id` |  | ✓ | — |
| PUT | `/organization/{id}/delivery-settings` | `venue` | `id` |  | ✓ | — |
| POST | `/organization/{id}/delivery-settings/check` | `venue` | `id` |  | ✓ | — |
| GET | `/organization/{id}/domains` | `venue` | `id` |  | ✓ | — |
| POST | `/organization/{id}/domains` | `venue` | `id` | step-up | ✓ | — |
| DELETE | `/organization/{id}/domains/{domainId}` | `venue` | `id` |  | ✓ | — |
| POST | `/organization/{id}/domains/{domainId}/verify` | `venue` | `id` | step-up | ✓ | — |
| GET | `/organization/{id}/publication` | `venue` | `id` |  | ✓ | — |
| POST | `/organization/{id}/publish` | `venue` | `id` |  | ✓ | — |
| GET | `/organization/{id}/settings` | `venue` | `id` |  | ✓ | — |
| PUT | `/organization/{id}/settings` | `venue` | `id` |  | ✓ | — |
| PUT | `/organization/{id}/slug` | `venue` | `id` | step-up | ✓ | — |
| GET | `/organization/{id}/staff` | `staff` | `id` |  | ✓ | — |
| POST | `/organization/{id}/staff` | `staff` | `id` | step-up | ✓ | — |
| POST | `/organization/{id}/staff/{memberId}/disable` | `staff` | `id` | step-up | ✓ | — |
| POST | `/organization/{id}/unpublish` | `venue` | `id` |  | ✓ | — |
| POST | `/organization/check-slug` | `venue` |  |  | ✓ | — |
| GET | `/payment-provider` | `venue` |  |  | ✓ | — |
| PUT | `/payment-provider/{provider}` | `venue` |  | step-up | ✓ | — |
| POST | `/payment-provider/{provider}/disable` | `venue` |  | step-up | ✓ | — |
| GET | `/product` | `menu.read` |  |  | ✓ | ✓ |
| POST | `/product` | `venue` |  |  | ✓ | — |
| DELETE | `/product/{id}` | `venue` |  |  | ✓ | — |
| GET | `/product/{id}` | `menu.read` |  |  | ✓ | ✓ |
| PUT | `/product/{id}` | `venue` |  |  | ✓ | — |
| PATCH | `/product/{id}/activate` | `venue` |  |  | ✓ | — |
| PATCH | `/product/{id}/images` | `venue` |  |  | ✓ | — |
| DELETE | `/product/image/{id}` | `venue` |  |  | ✓ | — |
| PATCH | `/product/index` | `venue` |  |  | ✓ | — |
| GET | `/push/public-key` | `orders` |  |  | ✓ | ✓ |
| DELETE | `/push/subscriptions` | `orders` |  |  | ✓ | ✓ |
| POST | `/push/subscriptions` | `orders` |  |  | ✓ | ✓ |
| GET | `/reports/couriers` | `reports` |  |  | ✓ | — |
| GET | `/reports/external` | `reports` |  |  | ✓ | — |
| GET | `/reports/problems` | `reports` |  |  | ✓ | — |
| GET | `/shifts` | `shifts` |  |  | ✓ | ✓ |
| GET | `/shifts/{id}` | `shifts` |  |  | ✓ | ✓ |
| POST | `/shifts/{id}/close` | `shifts` |  |  | ✓ | ✓ |
| POST | `/shifts/{id}/reconcile` | `shifts` |  |  | ✓ | ✓ |
| DELETE | `/telegram-bot` | `venue` |  | step-up | ✓ | — |
| GET | `/telegram-bot` | `venue` |  |  | ✓ | — |
| PUT | `/telegram-bot` | `venue` |  | step-up | ✓ | — |
| PUT | `/telegram-bot/profile` | `venue` |  |  | ✓ | — |
| POST | `/telegram-bot/sync` | `venue` |  |  | ✓ | — |
| POST | `/translation` | `venue` |  |  | ✓ | — |
| DELETE | `/user/{id}` | `venue` |  | step-up | ✓ | — |
| PUT | `/user/{id}` | `profile` |  |  | ✓ | ✓ |
| GET | `/user/me` | `account` |  |  | ✓ | ✓ |
<!-- access-matrix:end -->

## Курьеры (владелец и оператор)

Собственные курьеры заведения (спецификация `../docs/DELIVERY.md`). Курьеры общие для всех филиалов, работают только
в чате с ботом заведения, доступа к дашборду у них нет. Маршруты: право `couriers` (список курьеров), `shifts` (смены),
`orders` (назначение, внешняя служба) у владельца и оператора; добавляет, правит, приглашает и отключает курьеров только
владелец (`couriers.manage`, оператору `403 forbidden`). Ставки оплаты курьерам только у владельца (`venue`), отчёты
тоже (`reports`, раздел «Отчёты»). Чужой курьер, смена или заказ → `404`. У заведения с курьерами iiko эти маршруты
и отчёт по курьерам отвечают `409 pos_couriers_managed` (раздел «Передача заказа в iiko»).

### Курьеры

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/couriers` | `CourierView[]`: активные первыми |
| POST | `/couriers` `{ name, phone }` (владелец) | `CourierView`; телефон уже есть у активного курьера заведения → `409 courier_phone_taken` (телефон отключённого свободен) |
| PATCH | `/couriers/{id}` `{ name?, phone? }` (владелец) | `CourierView`; отключённого менять нельзя → `409 courier_inactive` |
| POST | `/couriers/{id}/invitation` (владелец) | `{ link, expiresAt }` |
| POST | `/couriers/{id}/disable` (владелец) | `CourierView` |

`CourierView`: `{ id, name, phone, isActive, linked, state, activeOrders, shift: { id, startedAt } | null, createdAt,
disabledAt }`. `linked`: курьер открыл приглашение, бот знает его Telegram. `state`: `off_shift` (не на смене), `free`
(на смене, без заказов), `busy` (на смене, на нём `activeOrders` незавершённых заказов: принят, готов, в пути, у двери).

- **Приглашение.** Одноразовая ссылка `https://t.me/<бот>?start=c_<токен>` на 24 часа; в БД только sha256 токена.
  Новая ссылка гасит прежние неиспользованные. Нужен рабочий бот заведения, иначе `422 telegram_bot_required`;
  отключённому курьеру `409 courier_inactive`. Ссылку и QR дашборд показывает сам, бэкенд ничего не отправляет.
- **Отключение** действует сразу и обратно не включается (курьера можно добавить заново, его телефон и аккаунт Telegram
  свободны: уникальны только среди активных курьеров заведения, старая строка остаётся для истории): бот отказывает кнопкам и
  меню, неиспользованные приглашения гаснут, незавершённые заказы снимаются (до «Забрал» курьер просто снимается,
  заказ в пути или у двери возвращается в `ready` от исполнителя `system` с записью `courier_disabled:<id>`, в чат
  филиала уходит срочное сообщение), открытая смена заканчивается и ждёт сверки, курьеру приходит «Доступ отключён».

### Смены

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/shifts?status=open\|awaiting_reconciliation\|reconciled` | `ShiftView[]`, новые первыми (до 200) |
| GET | `/shifts/{id}` | `ShiftView` (экран сверки) |
| POST | `/shifts/{id}/close` | `ShiftView`; на курьере незавершённые заказы → `409 courier_has_active_orders` (`details.activeOrders`) |
| POST | `/shifts/{id}/reconcile` `{ received }` | `ShiftView`; смена не `awaiting_reconciliation` (открыта или уже сверена) → `409 shift_not_awaiting_reconciliation` (`details.status`) |

`ShiftView`: `{ id, courier: { id, name }, status, startedAt, endedAt, endedBy: 'courier' | 'staff' | null,
activeOrders, cash: { deliveries, due, card, received, discrepancy }, reconciledAt }`. Курьер начинает и заканчивает
смену в боте; одна открытая смена на курьера. Закончить смену нельзя, пока на курьере есть незавершённые заказы (ни в
боте, ни оператору). Окончание смены и назначение заказа берут одну блокировку строки открытой смены
(`SELECT … FOR UPDATE`): при одновременных «Закончить смену» и «Назначить» либо заказ назначен и смена осталась
открытой (`409 courier_has_active_orders`), либо смена закрыта и назначение отклонено (`409 courier_not_on_shift`). Закончившаяся смена получает статус `awaiting_reconciliation`. Закрытие оператором приходит
курьеру сообщением.

**Сверка наличных** (оператор и владелец):

- `cash.deliveries`: заказы, доставленные курьером за смену (заказ относится к смене, в которой его назначили).
- `cash.due` («к сдаче»): сумма `total` доставленных заказов с наличными, за которые курьер получил купюры. Не входят
  оплаченные курьеру картой (`cash.card`, без сверки), онлайн, возвращённые, отменённые и снятые с курьера.
- `POST /shifts/{id}/reconcile { received }` (целое ≥ 0) один раз: смена становится `reconciled`, в ней фиксируются
  `due` на этот момент, `received` и `discrepancy = received − due` (отрицательное: курьер сдал меньше). До сверки
  `due` считается на лету, `received` и `discrepancy` равны `null`. Исправить сверку нельзя.

### Назначение курьера на заказ

| Метод | Путь | Ответ |
|---|---|---|
| PUT | `/order/{id}/courier` `{ courierId }` | заказ (как `GET /order/{id}`) |
| DELETE | `/order/{id}/courier` | заказ |

- Только заказ доставки в `accepted` или `ready`; иначе `409 order_status_conflict`. После «Забрал» (`on_the_way`,
  `problem_at_door`) сменить или снять курьера нельзя: `409 order_courier_locked`; дальше только «Не могу доставить»
  курьера или решение оператора (вернуть в ресторан, отменить).
- Только активный курьер заведения на смене: `409 courier_inactive`, `409 courier_not_on_shift`. На курьере может быть
  несколько заказов. Повторное назначение того же курьера ничего не меняет.
- Каждое назначение, переназначение и снятие пишется в журнал заказа (`events[]`, `from = to`, `note`
  `courier_assigned:<id>` / `courier_reassigned:<id>` / `courier_unassigned:<id>`, исполнитель `restaurant` с id
  сотрудника) и обновляет карточки в чатах обоих курьеров. Гонка с нажатием курьера закрыта блокировкой по `version`
  заказа: при столкновении `409 order_status_conflict`.

### Решения оператора по проблемам

| Ситуация | Что видит оператор | Решение |
|---|---|---|
| «Не дозвонился» | `status: problem_at_door`, `doorProblem: no_answer`, срочное сообщение в чат филиала | ждать: гость ответил, курьер нажимает «Доставил»; иначе `POST /order/{id}/status { "status": "returned_to_restaurant" }` или `POST /order/{id}/reject { reason }` |
| «Отказ гостя» | `problem_at_door`, `doorProblem: refused`, `doorProblemReason`, сообщение в чат | вернуть в ресторан или отменить (как выше); «Доставил» курьеру недоступен |
| «Не могу доставить» | заказ снова `ready` без курьера, срочное сообщение «назначьте другого курьера» | `PUT /order/{id}/courier` |

Таймер ожидания у двери: раздел «Напоминания и ожидание у двери».

### Передача внешней службе

| Метод | Путь | Ответ |
|---|---|---|
| POST | `/order/{id}/external` `{ service, cost }` | заказ (как `GET /order/{id}`) |
| POST | `/order/{id}/external-payment` `{ received: boolean }` | заказ |
| GET | `/external-services` | `string[]`: названия служб заведения, недавние первыми, до 20 (подсказки в форме) |

- Только заказ доставки в `accepted` или `ready` без своего курьера: курьер назначен → `409 order_courier_assigned`
  (сначала `DELETE /order/{id}/courier`), другой статус или самовывоз → `409 order_status_conflict`. `service` 1–100
  символов, `cost` (сколько заведение заплатило службе) целое ≥ 0.
- Заказ сразу закрывается: `status: handed_to_external`, исполнитель `restaurant`, `note: external_service`. Гость
  видит `externalService` (название, без суммы) и получает «Заказ №N передан в службу доставки <название>», если ему
  может писать бот заведения.
- Заказ с оплатой при получении (`cash`, у старых заказов `card`): оператор отдельно отмечает, получило ли заведение деньги, один раз
  (`external.cashReceived`, запись в журнале `external_cash_received` / `external_cash_not_received`). Онлайн, ещё не
  переданный или уже отмеченный заказ → `409 external_payment_not_pending`. При `courierMode: external` оплаты у двери
  нет, отметка на деле нужна в режимах `both` и `own`.
- Интеграции со службами нет: в бэкенде это адаптер `external_service` за тем же интерфейсом провайдера доставки, что
  и свои курьеры.

В ответе персоналу: `external: { service, cost, handedAt, cashReceived, paymentMarkPending } | null`.

### Напоминания и ожидание у двери

Значения в `GET/PUT /order-settings` (минуты): `pickupReminderMinutes` (5, 1–60), `onTheWayAlertMinutes` (60,
10–480), `doorWaitMinutes` (10, 1–60). Оператор настроек не читает: те же три значения приходят в `GET /order` полем
`reminders { pickupReminderMinutes, onTheWayAlertMinutes, doorWaitMinutes }` (для подсветки опаздывающих заказов) и в `GET /order/board` полем `thresholds`. Сообщения оператору идут в чат филиала (тот же бот, что и заказы), курьеру в
бот заведения. Каждый таймер срабатывает один раз; смена статуса снимает его.

| Когда | Таймер от | Кому |
|---|---|---|
| `ready`, «Забрал» не нажат | `readyAt` | курьеру (если назначен) и в чат филиала; без курьера: «назначьте курьера» |
| `on_the_way` дольше заданного | `pickedUpAt` | в чат филиала |
| `problem_at_door` после «Не дозвонился» | время отметки | в чат филиала «верните или отмените»; курьеру «ждите решения, если гость ответил, нажмите «Доставил»» |

После «Отказа гостя» таймера нет: решение сразу за оператором. В ответе персоналу: `readyAt`, `pickedUpAt`,
`doorWaitEndsAt` (когда закончится ожидание у двери, только в эпизоде «Не дозвонился»), `cashCollected` (`cash` |
`card` у доставленного заказа с оплатой у двери: что курьер отметил кнопкой; то же значение в `settledWith`, раздел
«Оплата онлайн и возвраты»).

### Оплата у двери: кнопки курьера

Способы оплаты при доставке включает заведение (`deliveryPayment` в `/order-settings`, раздел «Настройки
заведения»). Заказ с `paymentMethod: cash` («Оплата при получении»; у старых заказов ещё `card`) оплачивается у двери;
кнопки «Доставил»:

| Заказ | Кнопки |
|---|---|
| `cash` | «Доставил, деньги получены», «Доставил, оплачено картой» |
| `card` (старые заказы) | «Доставил, оплачено картой», «Доставил, деньги получены» |
| онлайн | «Доставил» |

Гость решает у двери: обе кнопки есть всегда (`../../docs/PAYMENTS.md`, раздел 5). Нажатие кнопки, которой на карточке
нет (карта у онлайн-заказа), бот отклоняет («недоступно»), заказ не меняется. Отметка пишется в `cashCollected` и
`settledWith`. «К сдаче» в смене считается по отметке (`cashCollected: cash`), карта курьеру идёт в `cash.card` без
сверки.

### История заказа

`events[]` в ответе персоналу: `{ from, to, actor, actorId, actorName, actorRole, note, at }`. `actorName`: имя
сотрудника заведения (`actor: restaurant`, отключённый оператор тоже) или курьера (`actor: courier`); `actorRole`:
`owner` | `operator` у сотрудника, иначе `null`. У гостя, системы, оплаты и неизвестного id оба `null`.

### Оплата курьерам (только владелец)

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/couriers/pay-rates` | `{ venue: PayRate \| null, couriers: [{ courierId, name, isActive, rate: PayRate \| null }] }` |
| PUT | `/couriers/{id}/pay-rate` `{ rate: PayRate \| null }` | то же |

`PayRate`: `{ perDelivery, includedKm, perKm }` (суммы целые ≥ 0, км до двух знаков). Ставка заведения: `courierPay` в
`PUT /order-settings` (`null` снимает). Своя ставка курьера заменяет ставку заведения целиком. Начисление считается в
момент доставки и хранится в заказе: `perDelivery + perKm × начатые км сверх includedKm`, км по прямой от филиала до
адреса (адрес без координат: 0 км). Без ставки начисления нет. Изменение ставок касается только следующих доставок.
Оператор ставок и начислений не видит (в `CourierView` и в заказе их нет).

### Бот курьера

Курьер работает в чате с ботом заведения (тот же бот, что подтверждает номера гостей; `setWebhook` получает
`message` и `callback_query`). Бот, подключённый до появления курьеров, получит кнопки после `PUT /telegram-bot`
(повторного подключения).

- `/start c_<токен>` привязывает курьера к Telegram-пользователю: «Вы подключены курьером «<заведение>»». Повторная,
  просроченная, отозванная ссылка, ссылка другого заведения или отключённого курьера: понятный отказ. Один
  Telegram-аккаунт может быть только одним курьером заведения.
- Меню (клавиатура): «Начать смену», «Закончить смену», «Мои заказы» (присылает карточки незавершённых заказов заново).
- **Карточка заказа**: одно сообщение на заказ, правится при каждом изменении (статус, назначение, снятие). Номер и
  статус, филиал и адрес филиала, имя и телефон гостя, адрес с подъездом, этажом, квартирой и комментарием, ссылка на
  карту, состав, сумма к оплате и способ оплаты, «сдача с». Если старое сообщение не правится (удалено, старше 48 ч),
  приходит новая карточка.

| Статус заказа | Кнопки |
|---|---|
| назначен, готовится (`accepted`) | нет |
| `ready` | «Забрал»; «Забрал все (N)», если у курьера несколько готовых заказов этого филиала |
| `on_the_way`, наличные | «Доставил, деньги получены», «Доставил, оплачено картой», «Не дозвонился», «Отказ гостя» (причина: передумал, не тот заказ, недоволен качеством, другое), «Не могу доставить» |
| `on_the_way`, оплачен онлайн | «Доставил» и те же три кнопки проблем |
| `problem_at_door`, не дозвонился | «Доставил» (с наличными: «деньги получены» или «оплачено картой») |
| `problem_at_door`, отказ | нет (ждём решения оператора) |

- Завершённая карточка (доставлен, отменён, возвращён, передан службе, снят с курьера) сокращается до номера и итога:
  телефон и адрес гостя из сообщения убираются. Снятому с заказа курьеру приходит «Заказ №N снят с вас».
- Кнопку бэкенд принимает, только если нажал активный курьер, назначенный этому заказу; ответ на нажатие:
  «Готово», «Уже отмечено» (повторное нажатие ничего не меняет), «Это не ваш заказ», «Сейчас это действие
  недоступно», «Заказ уже изменился», «Эта кнопка только для курьеров ресторана», «Доступ отключён рестораном». Каждый шаг курьера идёт через
  автомат заказа и пишется в журнал с исполнителем `courier`.
- Кнопки несут статус заказа, для которого нарисована карточка (`cr:<действие>:<r|w|p>:<id>[:<причина>]`, `r` = ready,
  `w` = on_the_way, `p` = problem_at_door, до 57 байт): заказ двигается только из этого статуса, иначе «Заказ уже
  изменился» и перерисовка карточки; кнопка старого формата без статуса заказ не меняет, а перерисовывает карточку.
- Язык сообщений: `language_code` Telegram курьера (`ru`, `uz`, `en`; иное → `ru`), обновляется при каждом апдейте.
- Карточки уходят через очередь `courier-cards` (5 попыток); без очереди (`ORDER_QUEUES=off`) карточки не приходят.

## Доска заказов (владелец и оператор)

`GET /order/board?branchId=<uuid>` (право `orders`, как у `GET /order`): окно оператора (дашборд, `../docs/DELIVERY.md`,
«Окно оператора»). Все живые заказы (`pending_acceptance`, `accepted`, `preparing`, `on_the_way`, `ready`,
`problem_at_door`) заведения или одного филиала, без пагинации. Операторы к филиалам не привязаны: без `branchId` все
филиалы. `branchId` не UUID → `400`, филиал другого заведения → `404 not_found`.

Элемент облегчённый: без имени и телефона гостя, комментария, полного адреса и журнала; детали в `GET /order/{id}`.

```json
{
  "serverTime": "2026-11-24T12:00:00.000Z",
  "trackPreparation": false,
  "items": [
    {
      "id": "0b6f8a52-3c1d-4e7f-9a2b-5c6d7e8f9a0b",
      "number": 1042,
      "status": "pending_acceptance",
      "fulfillmentMode": "delivery",
      "createdAt": "2026-11-24T11:51:00.000Z",
      "statusSince": "2026-11-24T11:58:00.000Z",
      "acceptDeadlineAt": "2026-11-24T12:03:00.000Z",
      "shortAddress": "Amir Temur ko‘chasi, 15",
      "itemsCount": 5,
      "itemsPreview": [{ "name": "Плов", "quantity": 2 }, { "name": "Самса", "quantity": 3 }],
      "total": 125000,
      "currency": "UZS",
      "paymentMethod": "cash",
      "cashChangeFrom": 200000,
      "courier": null,
      "posControlled": false,
      "courierMode": "xmenu",
      "queuePosition": null,
      "attention": [],
      "version": 1
    }
  ],
  "thresholds": {
    "pickupReminderMinutes": 5, "onTheWayAlertMinutes": 60, "doorWaitMinutes": 10,
    "acceptanceTimeoutSeconds": 300, "posFailed": 0, "posReconnect": false, "posCouriers": false
  },
  "today": { "ordersCount": 37, "completedCount": 30, "revenue": 3450000, "finishedCount": 34 },
  "completedTodayCount": 30
}
```

- Порядок: по `statusSince` (дольше всех в своём статусе первым), при равенстве по номеру.
- `statusSince`: вход в текущий статус по журналу (записи без смены статуса, например назначение курьера, не считаются);
  нет записи → `createdAt`.
- `acceptDeadlineAt`: только у `pending_acceptance`: вход в `pending_acceptance` + `acceptanceTimeoutSeconds` (у онлайн-заказа
  ожидание начинается после оплаты, не с `createdAt`); в этот момент заказ отменяется автоматически. Иначе `null`.
- `shortAddress`: строка адреса доставки без подъезда, этажа, квартиры и комментария; самовывоз `null`.
- `itemsCount`: сумма количеств; `itemsPreview`: первые 4 позиции `{ name, quantity }`.
- `courier`: `{ id, name } | null` (без телефона). `version`: версия заказа, растёт с каждой сменой статуса.
- `trackPreparation` (в ответе): действующая очередь кухни заведения (настройка или подключённый iiko): доставка идёт
  `accepted → preparing → ready`; иначе `accepted → ready`. Статус элемента приходит как есть (`accepted` и `preparing`
  доска раскладывает по колонкам «Приняты» и «Готовятся»).
- `queuePosition`: место в очереди кухни среди `accepted` по времени принятия (1 = первый), только при
  `trackPreparation`; иначе `null`.
- `posControlled`: заказ ведёт iiko (интеграция подключена и заказ передан, `pos.state = sent`): шаги кухни оператор
  отмечает только с `override` (ниже). Заказ с застрявшей передачей (`pos_needs_action`) или «внесённый вручную» — `false`.
- `courierMode`: `pos`, если курьеры заведения в iiko (назначение и снятие курьера → `409 pos_couriers_managed`), иначе `xmenu`.
- Таймеры на экране считаются от `serverTime`, не от часов устройства.
- `today` по суткам Asia/Tashkent: `ordersCount` дошедшие до заведения (вошли в `pending_acceptance`), `completedCount`
  завершённые, `revenue` сумма `total` завершённых, `finishedCount` дошедшие сегодня до любого финального статуса
  (`completed`, `cancelled`, `returned_to_restaurant`, `handed_to_external`); с учётом `branchId`.
  `completedTodayCount` = `today.completedCount`.
- Завершённые за сутки списком: `GET /order?finished=today&branchId=` (полные элементы списка с `finishedAt`,
  курсорная пагинация как у списка; каждый статус по своему моменту: `completed_at`, `cancelled_at`,
  `external_handed_at`, у `returned_to_restaurant` запись журнала). Другое значение `finished` → `400 validation_error`.

`attention[]` (несколько сразу возможны; курьерские коды только у доставки и только если курьеры не у iiko,
`thresholds.posCouriers: false`):

| Код | Когда |
|---|---|
| `no_courier` | доставка `accepted` или `ready` без курьера |
| `not_picked_up` | `ready` с курьером, «Забрал» не нажат `pickupReminderMinutes` после `readyAt` |
| `long_on_the_way` | `on_the_way` дольше `onTheWayAlertMinutes` от «Забрал» |
| `at_door` | `problem_at_door` |
| `courier_returned` | `ready` без курьера после поездки (вход в `ready` из `on_the_way` или `problem_at_door`: «Не могу доставить» или курьера отключили); вместе с `no_courier` |
| `pos_needs_action` | передача в iiko застряла (`failed`, `needs_street`), любой тип заказа |
| `pos_silent` | заказ передан в iiko (`sent`), `accepted` или `preparing`, и iiko молчит 75 минут с последнего события о нём (или с передачи): обе проверки тишины ничего не дали. Дашборд предлагает «Отметить вручную» (`override`). Событие `order.attention` с этим кодом приходит после второй проверки |

Признаки пересчитываются при каждом запросе (тикер в окне их не пересчитывает: обновление приходит с опросом).

### Действия с ожидаемым статусом

`POST /order/{id}/accept`, `/advance`, `/reject`, `/status` принимают в теле `expectedStatus` (необязательно): статус, в
котором оператор видел заказ (карточка, колонка доски). Заказ в другом статусе не двигается: `409 order_status_conflict`,
`details.status` = текущий статус. Это касается и гонки: два оператора одновременно жмут «Принять» с
`expectedStatus: pending_acceptance` → один получает заказ, второй `409`. Без `expectedStatus` всё как раньше (повтор
того же действия отвечает `200`; старый дашборд и кнопки Telegram).

Самовывоз: `POST /order/{id}/status { status: "ready" }` из `accepted` проводит `accepted → preparing → ready` в одной
транзакции (перетаскивание «Готовятся → Готовы» одним запросом); в журнале оба шага, гость получает одно уведомление.
`advance` остаётся одним шагом.

Очередь кухни (`trackPreparation`): `advance` из `accepted` у доставки ведёт в `preparing`, затем в `ready`; прямой
`accepted → ready` доставки → `409 order_status_conflict`. Без очереди `preparing` у доставки недоступен; заказ, уже
оказавшийся в `preparing` (очередь выключили), доходит до `ready` как обычно.

Заказ под iiko (`posControlled`): шаги кухни (`accepted|preparing → preparing|ready`, у самовывоза и «Готов к выдаче») без
`override: true` → `409 pos_status_managed`, `details.status`. С `override: true` (тело `advance` и `status`) шаг
выполняется, в журнале `note: pos_override`, в ops-чат платформы строка с заведением и номером заказа (без данных
гостя). Принять, отклонить, отменить, «Выдан» и решения у двери не меняются. Статусы iiko двигают заказ сами (актор
`pos`, `docs/IIKO.md`; `CookingStarted` → `preparing`). Кнопок кухни у такого заказа нет и в чате филиала.

## Оплата онлайн и возвраты

Спецификация: `../../docs/PAYMENTS.md` (корневой репозиторий). Деньги идут на мерчант-аккаунт заведения; возврат только
полный. Ничего здесь не проверено на живых Click и Payme (песочниц и кабинетов нет).

**Способы оплаты.** `cash` («Оплата при получении»), `click`, `payme`. `card` (карта курьеру) больше не выбирается:
`GET /checkout-config` и `GET /tenant/config` его не отдают, `POST /orders` с ним → `422 payment_method_unavailable`;
старые заказы с `card` читаются как есть.

**Чем заплатили при получении** (`settledWith` в ответе персоналу: `cash` | `card` | `unknown` | `null`). Ставится при
переходе заказа с `cash` (или старым `card`) в `completed`:

| Кто выдаёт | Значение |
|---|---|
| оператор: `POST /order/{id}/advance` или `/status { status: "completed" }` | `settledWith` в теле (`cash` или `card`); без него `400 settled_with_required`, заказ не меняется |
| чат филиала: кнопки «🏁 Выдан · наличные» / «🏁 Выдан · картой» (`o:hc:` / `o:hk:`) | по кнопке; старая одиночная кнопка «Выдан клиенту» у такого заказа отвечает «Кнопка устарела» и перерисовывает карточку |
| курьер («Доставил, деньги получены» / «…оплачено картой») | как `cashCollected` |
| касса (iiko, актор `pos`) | `unknown` |

Онлайн-заказы `settledWith` не получают (`null`).

**Статусы оплаты** (`paymentStatus`): `not_required`, `pending`, `paid`, `failed`, `cancelled`, `refund_pending`,
`refund_manual`, `refunded`. Ответ персоналу (`GET /order/{id}`, `GET /order`) несёт настоящий статус и
`refund { manualReason, source, refundedAt, refundedByStaffId, note, providerConfirmedAt }`:

- `refund_manual` — деньги не вернулись сами, нужен человек; `refund.manualReason`: `payme_cabinet` (Payme: возврат
  только из кабинета Payme Business), `provider_rejected` (Click отказал по условиям), `retries_exhausted` (Click не
  ответил за все повторы), `provider_unknown` (нечего вызывать: нет ключей, id платежа или ни одной оплаты `paid` у
  заказа; такой заказ никогда не помечается `refunded` сам);
- `refunded` — `refund.source`: `provider` (reversal Click, `CancelTransaction` Payme) или `manual` (отметил
  сотрудник: `refundedByStaffId`, `note` до 200 символов, без данных гостя), `refundedAt`;
- `refund.providerConfirmedAt` — Payme подтвердил возврат (`CancelTransaction`); у возврата, отмеченного вручную
  раньше, ручные поля при этом не меняются.

Гость (`GET /orders/{id}`) видит `refund_manual` как `refund_pending` («возвращаем») и `refundedAt` у `refunded`.
Доска (`GET /order/board`) отдаёт `paymentStatus` у каждого заказа и `refundsWaitingCount` (сколько заказов
заведения или филиала в `refund_manual`, за любой день).

**Отмена оплаченного заказа** (`POST /order/{id}/reject`). Отмена не ждёт возврата: заказ сразу `cancelled`.

| Когда | Тело | Оплата |
|---|---|---|
| до принятия (оператор, гость, автоотмена) | — | возврат всегда |
| после принятия | `reason` обязателен (без него `400 validation_error`, поле `reason`, код `required`); `refund` (по умолчанию `true`) | `refund: false` → остаётся `paid` («деньги не возвращались») |
| `completed` | — | возврат через Xmenu невозможен |

**Возврат в ресторан** (`POST /order/{id}/status { status: "returned_to_restaurant", reason?, refund? }`, доставка из
`problem_at_door`). У оплаченного онлайн заказа (`paymentStatus: paid`) `reason` обязателен (без него `400
validation_error`, поле `reason`, код `required`), `refund` по умолчанию `false`: оплата остаётся `paid` («деньги не
возвращались»). `refund: true` возвращает деньги тем же путём, что отмена. Причина пишется в журнал (`note`).

Возврат Click → `refund_pending` и задание очереди `order-refunds`; Payme → сразу `refund_manual` / `payme_cabinet`.
Без очередей (`ORDER_QUEUES=off`) возврат Click сразу `refund_manual` / `retries_exhausted`: задание некому выполнить.

**Click** (задание `order-refunds`): платёж прошлого месяца (по времени оплаты, Asia/Tashkent; 1-го числа прошлый месяц
ещё можно) → сразу `refund_manual` / `provider_rejected`, без вызова. Иначе `GET
{CLICK_MERCHANT_API_BASE_URL}/v2/merchant/payment/status/:service_id/:payment_id` (`payment_id` = `click_paydoc_id`):
платёж уже отменён (`payment_status` из `CLICK_REVERSED_STATUSES`, сейчас `-99`, не подтверждено) → `refunded`. Иначе
`DELETE …/payment/reversal/…`: `error_code: 0` → `refunded` / `provider`; код из `CLICK_TERMS_REJECTION_CODES` (пока
пуст: коды Click неизвестны) → `refund_manual` / `provider_rejected`; сеть, таймаут, HTTP-ошибка, неизвестный код →
временная ошибка, ответ целиком в лог (без заголовка `Auth`), повтор. Повторов 4 (через 2, 5, 10 и 13 минут, ~30 минут),
после последнего `refund_manual` / `retries_exhausted`. Любое исключение на последней попытке (ключи не
расшифровались, база) и задание, упавшее мимо обработчика (зависшее, stalled), тоже ведут в `refund_manual` /
`retries_exhausted`. Ключи берутся и у выключенного провайдера (`is_enabled = false`): возврат платежа, принятого до
выключения. Код: `payment/domain/click-refund.ts`, `payment/services/refund.processor.ts`.

**Подметальщик** (повторяющееся задание `sweep` очереди `order-refunds`, раз в 15 минут, `REFUND_SWEEP_SECONDS`):
`refund_pending` старше 45 минут (`refund_requested_at`, `REFUND_STALE_SECONDS`) без живого задания `refund-<orderId>`
ставится заново один раз (отметка `refund_requeued_at`), второй раз уходит в `refund_manual` / `retries_exhausted` с
тревогой. Так закрывается задание, потерянное при недоступном Redis в момент отмены (сбой постановки пишется в лог
как `error`). Без очередей при старте процесса все `refund_pending` уходят в `refund_manual`.

**Payme** (`CancelTransaction`, `payment/stores/prisma-payme.store.ts`). API возврата у мерчанта нет: заведение
отменяет платёж в кабинете Payme Business, Payme вызывает наш `CancelTransaction`:

| Транзакция | Заказ | Ответ |
|---|---|---|
| `state 1` | любой | `-1`, заказ из `awaiting_payment` в `payment_failed` |
| `state 2` | отменён в Xmenu, `returned_to_restaurant` | `-2`, оплата `refunded` / `provider`, `providerConfirmedAt`, гостю Mini App «возвращены» |
| `state 2` | ещё не выдан (`pending_acceptance` … `problem_at_door`) | `-2`, заказ отменяется (исполнитель `payment`, причина `payment_refunded`), оплата `refunded` / `provider`, в чат филиала тревога «Payme вернул деньги, заказ отменён», гостю «возвращены» |
| `state 2` | оплата уже `refunded` (отмечено вручную раньше) | `-2`, ручные поля не меняются, ставится только `providerConfirmedAt` |
| `state 2` | `completed`, `handed_to_external` | `-31007`; статус перепроверяется под блокировкой заказа |

Выключенный Payme (`is_enabled = false`) по-прежнему принимает `CancelTransaction` и `CheckTransaction` своими
ключами: это отмена и проверка уже принятых платежей; остальные методы отвечают как при неверном пароле.

**Повторы и гонки вебхуков оплаты.** Оплата, ставшая `paid`, вебхуком больше не отменяется: Click Complete
перечитывает платёж под блокировкой заказа и самого платежа (`SELECT … FOR UPDATE`), отменяет только платёж в
`created`. Повторный (в том числе одновременный) Complete уже оплаченного платежа отвечает так же, как первый: `error: 0`
и тот же `merchant_confirm_id` (не `-4`: любая ошибка на Complete для Click значит «не оплачено»); Prepare по
оплаченному заказу по-прежнему `-4`. Повторный (и одновременный) `PerformTransaction` Payme отвечает результатом
первого (`state 2`, тот же `perform_time`). Заказ переходит в `pending_acceptance` один раз.

Второй `CreateTransaction` по заказу с открытой транзакцией → `-31008` (страница песочницы Payme). Повтор оплаты
(`POST /orders/{id}/payment/retry`) закрывает открытую транзакцию прошлой попытки у себя: `state -1`, `reason 4`;
`CheckTransaction` отдаёт это состояние.

**Нужен возврат** (право `orders`):

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/order/refunds?status=refund_manual` | `{ count, items: [{ id, number, status, total, currency, paymentMethod, refundManualReason, branchId, cancelledAt, createdAt }] }`, старые первыми, без данных гостя; другой `status` → `400` |
| POST | `/order/{id}/refund/manual` `{ note? }` | step-up (`X-Step-Up-Token`, действие `refund_marked_manual`); `refund_manual` → `refunded` / `manual`, запись в журнале (`note: refund_manual_done[: заметка]`), событие `order.changed`, гостю Mini App «деньги возвращены»; ответ — заказ персоналу. Оплата не в `refund_manual` → `409 refund_not_manual` (`details.paymentStatus`); чужой заказ → `404` |

**Уведомления** о `refund_manual` (без данных гостя: номер заказа и сумма): в чат филиала заказа (платформенный бот,
что делать простыми словами) и web push (`event: refund_manual`, «№N: нужен возврат S»); повтор раз в сутки, пока
оплата в `refund_manual` (одно отложенное задание `reminder` в очереди `order-refunds`, оно перечитывает статус и
ставит следующее); копия в ops-чат платформы при `retries_exhausted` и `provider_unknown`. У `payme_cabinet` в чате ссылка на кабинет
Payme Business, только если задан `PAYME_CABINET_URL`.

Гостю о возврате: бот заведения (Mini App) и таймлайн заказа (сайт). В боте: сообщение об отмене (и о возврате в
ресторан с возвратом денег) при `refund_pending`, `refund_manual` и `refunded` добавляет «Возвращаем {сумма} на карту, с
которой вы платили. Срок зачисления зависит от банка карты»; при переходе в `refunded` любым путём (Click, Payme
`CancelTransaction`, ручная отметка) — «Заказ №N: {сумма} возвращены на карту {время}. Если деньги не пришли,
обратитесь в банк карты» (время по Ташкенту).

**Адрес возврата после оплаты** (`return_url` Click, `c=` Payme) по каналу заказа: сайт → `https://<основной домен
заведения или {slug}.{PLATFORM_DOMAIN}>/order/{id}`; Mini App (и сайт без `PLATFORM_DOMAIN`) →
`MINIAPP_RETURN_URL` / `MINIAPP_URL`.

## Web push сотрудникам (владелец и оператор)

Уведомления о заказах в браузер или PWA дашборда, когда окно закрыто. Telegram-чат филиала остаётся запасным каналом.

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/push/public-key` | `{ publicKey }` (VAPID, base64url) для `pushManager.subscribe({ applicationServerKey })`; без ключей на платформе `503 platform_misconfigured`, `details.feature: web_push` |
| POST | `/push/subscriptions` `{ endpoint, keys: { p256dh, auth }, userAgent?, branchIds? }` | `204`; тело = `PushSubscription.toJSON()` + `navigator.userAgent` + выбор филиалов устройства |
| DELETE | `/push/subscriptions` `{ endpoint }` | `204` |

- Право `orders` (владелец и оператор). `endpoint` только `https` на хосте push-сервиса браузера: `fcm.googleapis.com`,
  `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com` (точное имя или поддомен), без логина и
  порта, до 1000 символов; другой адрес → `400 validation_error` (поле `endpoint`). Ключи base64url; лишние поля → `400`.
  Сервер отправляет только на адреса, которые разрешаются в публичные IP.
- Подписка одна на `endpoint`: повторная подписка тем же сотрудником обновляет ключи. `endpoint`, который уже
  принадлежит другому сотруднику или заведению → `403 forbidden` (дашборд снимает подписку при выходе). Лимиты: 10
  подписок на сотрудника (старейшая подписка этого сотрудника удаляется) и 50 на заведение (то же; если у сотрудника
  нет более старых, `429 rate_limited`, новая не сохраняется).
- Филиал устройства: `branchIds` (до 50 уникальных UUID филиалов своего заведения; пусто или нет поля = все филиалы).
  Привязки оператора к филиалу нет: фильтр хранится у устройства (`branch_ids` в подписке), заказ филиала X приходит
  подпискам с пустым списком или со списком, где есть X. `POST` задаёт состояние устройства целиком: повторный запрос
  с тем же `endpoint` заменяет выбор, без поля сбрасывает на «все филиалы». Филиал другого заведения или несуществующий
  → `404 not_found`, подписка не меняется; не UUID, дубликаты, больше 50 → `400 validation_error`.
- `DELETE` удаляет только свою подписку; чужой или неизвестный `endpoint` отвечает тем же `204`, ничего не удаляя.
- Выход: дашборд сам вызывает `DELETE /push/subscriptions` до `POST /auth/logout`. Сброс пароля, отключение сотрудника,
  удаление пользователя или заведения удаляют подписки на сервере.

Когда приходит (получатели: активные владельцы и операторы заведения, у кого есть подписка и чьё устройство следит за филиалом заказа или за всеми):

| Событие | Заголовок | Текст |
|---|---|---|
| заказ вошёл в `pending_acceptance` (`new_order`) | «Новый заказ №1042» | «Доставка · 5 позиций · 125 000 сум» или «Самовывоз · …» |
| курьер отметил проблему у двери (`at_door`) | «№1042: курьер у двери, гость не отвечает»; при отказе «№1042: гость отказался от заказа» | что сделать |
| курьер нажал «Не могу доставить» (`cannot_deliver`) | «№1042: курьер не может доставить» | «Заказ снова готов, назначьте другого курьера» |
| оплата заказа перешла в `refund_manual` (`refund_manual`), затем раз в сутки, пока не отмечено | «№1042: нужен возврат 125 000 сум» | «Деньги не вернулись автоматически. Откройте заказ в разделе «Нужен возврат»» |

Отключение курьера владельцем (заказ возвращается в `ready` от системы) push не шлёт, только сообщение в чат филиала.

Payload (что получает service worker; без телефона, адреса, имени и состава: уведомления идут через серверы Google,
Mozilla и Apple):

```json
{
  "title": "Новый заказ №1042",
  "body": "Доставка · 5 позиций · 125 000 сум",
  "tag": "order-0b6f8a52-3c1d-4e7f-9a2b-5c6d7e8f9a0b",
  "data": { "url": "/order?o=0b6f8a52-3c1d-4e7f-9a2b-5c6d7e8f9a0b", "orderId": "0b6f8a52-3c1d-4e7f-9a2b-5c6d7e8f9a0b", "event": "new_order" }
}
```

- Отправка: `TTL` 300 с, `Urgency: high`, `Topic` = id заказа без дефисов (непоказанное сообщение о заказе заменяется
  новым); `tag` для `showNotification` сворачивает уведомления одного заказа.
- Очередь `staff-push` (3 попытки, backoff от 5 с), переход заказа её не ждёт; повтор только для подписок с временной
  ошибкой. Одно событие одной версии заказа рассылается один раз (Redis); событие, устаревшее к моменту отправки
  (заказ уже принят), не шлётся.
- Ответ push-сервиса `404`/`410` удаляет подписку; другие ошибки увеличивают `failure_count`, в лог только хост
  push-сервиса. `403` не удаляет сразу: по RFC 8292 так отвечают на отклонённый токен VAPID (ключи платформы), а не на
  исчезнувшую подписку. Мёртвые подписки убирает ежедневная задача сроков хранения: `failure_count` ≥ 10, либо ошибки и
  больше 30 дней без успешной отправки (`last_success_at`, а если его не было, `created_at`). При `ORDER_QUEUES=off` отправка сразу, без повторов.

## События (SSE)

Живые данные на экранах меняются по событиям, а не по опросу: ни один фронт не повторяет запросы по таймеру, в том
числе при обрыве связи. Событие тонкое (что изменилось и какой id), без данных гостя; клиент по нему перечитывает то,
что показывает. Модуль `live` (`src/modules/live`).

| Метод | Путь | Кто | Что приходит |
|---|---|---|---|
| GET | `/events/staff?branchId=` | владелец и оператор (`orders`), `Authorization: Bearer` | заказы, курьеры, данные заведения, iiko, привязка чата |
| GET | `/events/guest` | гость (`Authorization` токена гостя, `X-Tenant-Id`) | `order.changed` своих заказов |
| GET | `/events/public` | без входа, `X-Tenant-Id` | `content.changed` (меню, настройки, филиалы) |
| GET | `/events/telegram-verification` | без входа, `X-Tenant-Id`, `X-Verification-Session: <sessionId>` | `verification.changed` одной сессии подтверждения |
| GET | `/events/ping` | без входа | два комментария `: ping` с паузой 2 с и конец (проверка прокси в `smoke.sh`) |

Поток читается через `fetch` и `ReadableStream` (не `EventSource`): токен и id сессии идут в заголовках и не попадают в
URL и логи. Ответ `text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no`.

```text
retry: 3000

id: 1764300000000-0
event: ready
data: {}

id: 1764300004211-0
event: order.created
data: {"orderId":"0b6f8a52-3c1d-4e7f-9a2b-5c6d7e8f9a0b","status":"pending_acceptance","version":1,"branchId":"6f1c…"}

: hb

event: bye
data: {"reason":"token_expired"}
```

- `ready` (или `resync`) приходит после открытия: клиент перечитывает всё живое, что на экране (так закрывается
  разрыв); первый `ready` после загрузки страницы клиенты пропускают (экран только что прочитан). `ready` потока
  staff несёт `{ dashboardMinVersion }`, если задана `DASHBOARD_MIN_VERSION` (иначе `{}`): дашборд старее этой версии
  обновляется сам; та же версия во всех ответах API заголовком `X-Dashboard-Min-Version` (CORS его отдаёт браузеру).
- `resync` без `id` приходит и в открытый поток: подписчик раздачи этого процесса API потерял связь с Redis и
  вернулся (события разрыва до него не дошли), клиент перечитывает всё. `id` у каждого события; переподключение с заголовком `Last-Event-ID` сначала отдаёт пропущенные события
  (буфер 5 минут, до 500 событий), затем `ready`. Id старше буфера, неразборчивый или пропущено больше 500 → `resync`
  вместо повтора.
- Сердцебиение — комментарий `: hb` каждые 25 с (не запрос клиента; без него прокси и мобильные сети рвут тихое
  соединение). Клиенты держат сторож: ни байта дольше 60 с (2,5 сердцебиения) = поток мёртв («тихий» обрыв: смена
  сети, сон устройства), клиент рвёт его и переподключается с `Last-Event-ID`; событие окна `offline` рвёт сразу.
- `bye { reason }`: `token_expired` — истёк access-токен (для потока проверки — истекла сессия), клиент обновляет токен
  и переподключается; `revoked` — вход завершён (выход, завершение сессии, сброс пароля, отключение сотрудника), поток
  закрывается сразу, без проверки по таймеру; `org_deleted` — заведение удалено, закрываются все его потоки (входы
  не завершаются), клиент не переподключается.
- Ошибки до открытия потока — обычные JSON-ошибки: `401`, `404 not_found` (филиал другого заведения, неизвестная или
  истёкшая сессия проверки), `400 validation_error` (`branchId` не UUID), `429 rate_limited` с `retryAfter`.
- Лимиты на процесс API: 5 потоков на сотрудника, 3 на гостя заведения, 50 потоков сотрудников на IP; у
  `/events/guest` свой счёт IP: `LIVE_GUEST_IP_LIMIT` (1000, страницы заказов гостей за одним адресом оператора); у `/events/public` свои: `LIVE_PUBLIC_IP_LIMIT` (1000 на IP, мобильные операторы делят адрес) и общий потолок `LIVE_PUBLIC_MAX_STREAMS` (5000 на процесс); сверх лимита `429 rate_limited` с `retryAfter`, клиент молча повторяет через 5 минут. Публичный поток, который не читает (буфер сокета переполнен, `write()` вернул `false`), сервер закрывает; клиент переподключается и перечитывает данные.
- Поток не держит транзакций и соединений с БД; после открытия ничего не читает.

| Событие | Поток | `data` | Когда |
|---|---|---|---|
| `order.created` | staff, guest | `{ orderId, status, version, branchId }` (гостю без `branchId`) | заказ дошёл до заведения (`pending_acceptance`) |
| `order.changed` | staff, guest | то же | любое изменение заказа после коммита: статус, курьер, состояние передачи в iiko |
| `order.attention` | staff | `{ orderId, status, version, branchId, code }` | признак по времени: `not_picked_up`, `long_on_the_way`, `at_door` (таймеры доставки), `pos_silent` (iiko молчит о переданном заказе после второй проверки тишины) |
| `courier.changed` | staff | `{}` | смена открыта или закрыта (бот курьера, дашборд), назначение и снятие курьера |
| `branch.chat_bound` | staff | `{ branchId }` | чат филиала привязан командой `/bind` |
| `org.changed` | staff | `{ resources, origin? }` | успешная мутация сотрудника (`LiveMutationInterceptor`); `origin` — заголовок `X-Live-Origin` вкладки, которая её сделала; без `origin` — изменение платформы (конец импорта меню iiko: `resources: [pos, menu]`) |
| `content.changed` | public | `{ scopes: [menu\|config\|branches], target: qr\|client }` | кэш страниц цели (`target`) уже сброшен после изменения публичных данных |
| `verification.changed` | verification | `{}` | контакт принят, код отправлен или попытки кончились: клиент один раз зовёт `POST /auth/customer/telegram/status` |

- Публикация только после коммита: эффекты перехода заказа (`OrderTransitionService.dispatchEffects`), назначение
  курьера, задания iiko, таймеры доставки, смены, привязка чата, ревалидация. Откат транзакции события не даёт.
- `org.changed`: каждый мутирующий маршрут сотрудника отнесён к ресурсу (`live/live-resources.ts`; тест обходит все
  маршруты). Ресурсы, которые видят гости (`menu`, `branches`, `venue`, `settings`, `pos`), ставят и сброс кэша страниц.
- Канал заведения в Redis: журнал `live:log:<orgId>` (Stream, 5 минут) и раздача `live:org:<orgId>` всем процессам API;
  отзыв входа, сброс кэшей тенанта и настроек заказа и закрытие потоков удалённого заведения (`live:ctl:*`) тоже
  идут всем процессам.
- Наблюдаемость: раз в 5 минут строка в лог `live streams staff=N guest=N public=N verification=N events_5m=N
  resyncs_5m=N failed_5m=N` (на процесс).

## Тенант: адрес → id → конфиг

Клиентские фронты (QR-меню, доставка) определяют заведение так:

1. `GET /tenant/by-slug/:slug` (публичный, без заголовков) → `{ "id": "uuid", "slug": "cafe-example" }`.
   Только активные заведения. Неизвестный, неактивный, невалидный или UUID-подобный slug → `404 tenant_not_found`.
   `Cache-Control: public, max-age=60` (slug владелец может переименовать), ошибки `no-store`.
   Сайт доставки вместо slug может передать хост, на котором его открыли: `GET /tenant/by-host/:host` (публичный) →
   `{ "id": "uuid", "slug": "mant", "name": "Mant", "primaryDomain": "order.mant.uz" }`. Тенантом считается только
   `{slug}.{PLATFORM_DOMAIN}` (ровно одна метка, те же правила slug, записи в таблице не нужно) или подтверждённый
   свой домен заведения (раздел «Домены заведения»). Регистр, порт, точка в конце и IDN нормализуются
   (`Order.Mant.uz:443` = `order.mant.uz`, `ресторан.uz` = `xn--80ajzcicfi.uz`; юникод в пути URL-кодируется).
   Неподтверждённый или неизвестный домен, другой хост платформы (`api.xmenu.uz`, `a.b.xmenu.uz`, сам `xmenu.uz`),
   неактивное заведение, IP или не-хост → `404 tenant_not_found`. `slug` бывает `null` (свой домен у заведения без
   slug). Кэш как у by-slug. Заголовки `Host` и `X-Forwarded-Host` запроса к API бэкенд тенантом не считает: хост
   приходит только параметром, от сервера сайта доставки.
2. Дальше во все клиентские запросы заголовок `X-Tenant-Id: <id>`. Принимается только UUID организации: slug в
   заголовке → `404 tenant_not_found` без запроса в БД. Нет заголовка → `400 tenant_required`, неактивное
   заведение → `403 tenant_inactive`. Id не меняется при смене slug.
3. `GET /tenant/config` (`X-Tenant-Id`, язык по `?lang=` или `Accept-Language`) → конфиг заведения.
   `Cache-Control: public, no-cache` (браузер каждый раз переспрашивает, неизменный ответ = 304 по `ETag`: свежесть
   дают события), `Vary: X-Tenant-Id, Accept-Language`.

```json
{
  "id": "uuid", "slug": "cafe-example", "name": "Demo Cafe", "primaryDomain": null, "type": "cafe",
  "logoUrl": "https://files.example/image/organization/logo.png", "bannerUrl": null,
  "description": "текст на языке ответа", "foundedYear": null,
  "theme": { "background": "#FFFFFF", "foreground": "#1A1A1A", "surface": "#FFFFFF", "mutedSurface": "#F4F4F4",
             "muted": "#6B6B6B", "brand": "#EE2E17", "brandForeground": "#FFFFFF", "danger": "#B42318",
             "serviceArea": "#EE2E17" },
  "locale": { "defaultLanguage": "ru", "languages": ["ru", "uz", "en"], "currency": "UZS" },
  "contacts": { "phone": null, "telegramUsername": null, "workingHours": null, "address": null },
  "channels": { "qr": true, "auth": { "sms": true, "telegram": false }, "delivery": { "enabled": true, "mode": "site", "published": true, "miniApp": false, "botUsername": null } },
  "fulfillment": { "modes": ["pickup"], "defaultMode": "pickup", "deliveryOffered": true, "deliveryAvailable": false,
                   "deliveryUnavailableReason": "not_configured", "courierMode": "own",
                   "deliveryPaymentMethods": ["cash"], "cashOnDelivery": true },
  "map": { "center": [41.311081, 69.240562], "centerSource": "saved", "zoom": 15, "city": "Ташкент",
           "bounds": [[41.15, 69.0], [41.45, 69.45]], "deliveryZones": [] }
}
```

- Чего владелец не заполнил, приходит `null`; сервер ничего не подставляет. Исключение — `theme`: он всегда полный
  (все 9 ключей, не `null`): цвета владельца поверх нейтральных цветов платформы (таблица ниже). Фронты своих
  нейтральных значений не держат и берут цвет из ответа.
- `primaryDomain`: самый ранний подтверждённый свой домен заведения (хост без схемы, ASCII/punycode) или `null`.
  Платформенный адрес `{slug}.{PLATFORM_DOMAIN}` работает всегда и сюда не попадает.
- `logoUrl`, `bannerUrl`: абсолютные URL от `PUBLIC_FILES_URL` (иначе `PUBLIC_API_URL`).
- `description`: на языке ответа; пустое или отсутствующее берётся на языке заведения по умолчанию, иначе `null`.
- `channels` (раздел «Каналы и публикация» ниже): `qr`: QR-меню включено владельцем (QR-фронт при `false` показывает
  «Меню недоступно», бэкенд меню не закрывает); `delivery.enabled`: владелец включил заказы (сайт и/или Mini App,
  доставка и самовывоз); `delivery.mode`: `site`, `miniapp` или `both`; `delivery.published`: заказы открыты
  (включено **и** опубликовано). При `published: false` `POST /orders` отвечает `422` (`ordering_channel_disabled` или
  `ordering_not_published`), меню, филиалы и карта отдаются как обычно (предпросмотр).
- `channels.delivery.miniApp`: у заведения есть Mini App: режим `miniapp` или `both` и бот работает (как
  `channels.auth.telegram`). `channels.delivery.botUsername`: имя бота для ссылки «Открыть в Telegram»
  (`https://t.me/<botUsername>`), только при `miniApp: true`, иначе `null`. В режиме `miniapp` вход гостя и заказ
  возможны только внутри Mini App (заголовок `X-Telegram-Init-Data`, см. «Mini App и режимы доставки»); сайт вне
  Telegram должен показать ссылку на бота вместо оформления.
- `channels.auth`: как клиент может подтвердить номер, подсказка для первого рендера; кэшируется вместе с конфигом (у
  клиента ISR), поэтому шторка входа берёт свежие значения из `GET /auth/customer/methods` (тот же расчёт, без кэша).
  `telegram`: у заведения подключён и включён бот, и его токен расшифровывается (иначе `telegram/start` отвечает `503
  telegram_unavailable` или `503 platform_misconfigured`, `feature: telegram_bot`). `sms`: у платформы настроен
  выбранный SMS-провайдер (`eskiz`: заданы `ESKIZ_EMAIL` и `ESKIZ_PASSWORD`; `telegram`: заданы `OTP_BOT` и
  `XMENU_CHAT_ID`; `console`: только вне production) или включён `OTP_DEV_MODE`; это проверка настроек, не доступности: при
  `sms: false` `otp/request` отвечает `503 platform_misconfigured` (`feature: sms`), сбой провайдера приходит ответом
  `503 sms_unavailable`. Подключение и отключение бота ставит ревалидацию `route: 'channels'`. Источник истины остаются
  сами эндпоинты.
- `fulfillment.modes`: пусто, пока `channels.delivery.published` не `true`. Иначе `pickup`, если есть активный филиал с
  самовывозом; `delivery`, если задана граница заведения и есть активный филиал с `deliveryEnabled` и активной зоной
  (раздел «Стоимость доставки»). Нет филиалов: `[]`, `defaultMode: null`. Цена и минимум доставки зависят от адреса:
  `GET /delivery/quote`; минимум самовывоза и способы оплаты в `GET /checkout-config`.
- `fulfillment.deliveryOffered`: есть активный филиал с доставкой и активной зоной (не зависит от публикации и
  границы); `false` значит,
  что доставки у заведения нет по выбору, вкладку «Доставка» не показывать. `deliveryAvailable`: доставку можно
  заказать сейчас (`modes` содержит `delivery`). `deliveryUnavailableReason`: `null`, если доступна; иначе первая
  из причин в таком порядке: `not_offered` (нет филиала с доставкой), `channel_disabled` (владелец выключил заказы),
  `not_published` (не опубликовано или пауза), `not_configured` (не задана граница заведения).
  Доставляют ли на конкретный адрес, отвечает `GET /delivery/quote`.
- `fulfillment.courierMode`: кто доставляет (`own` свои курьеры, `external` внешние службы, `both`), из
  `PUT /order-settings`. `fulfillment.deliveryPaymentMethods`: способы оплаты доставки (`cash` — оплата при
  получении, `online`): включённые заведением, без `cash` при `external`, без `online`, пока не подключён
  ни один провайдер; `card` больше не отдаётся (какие именно, отвечает `GET /checkout-config`). `fulfillment.cashOnDelivery`: в списке есть
  `cash` (самовывоз за наличные доступен всегда).
- `map.center` `[lat, lng]`: сохранённый вид карты; если его нет, середина ограничивающего прямоугольника активных зон
  доставляющих филиалов (у «Всей зоны доставки» — внешних колец границы заведения), иначе филиалов с координатами ((0, 0) пропускается). `null` только у заведения без зон и без филиалов с
  координатами. Источник в `map.centerSource`: `saved`, `zone`, `branches` (`null`, если центра нет). `map.zoom`:
  сохранённый; если центр вычислен, а zoom не сохранён, подбирается по размеру зоны или филиалов (10-17, один
  филиал 16); сохранённый центр без zoom остаётся с `zoom: null`. Чеклист публикации вид карты не требует.
- В OpenAPI `theme` (всегда полный, не `null`), `platformTheme` и `effectiveTheme` описаны схемой `FullThemeDto`
  со всеми 9 ключами.
- `map.bounds` `[[юго-запад], [северо-восток]]`. `map.deliveryZones` (**устарело**, удаляется в 23E): нарисованные
  активные зоны филиалов с доставкой `[[[lat, lng], ...], ...]` только для отрисовки («Вся зона доставки» не рисуется,
  цену и филиал для адреса даёт `GET /delivery/quote`); `[]`, если таких зон нет. Границы заведения в конфиге нет
  (раздел «Стоимость доставки», «Граница на карте гостя»).
- Поля `contacts.country` пока нет.

**Язык и валюта клиентских ответов** (`/menu`, `/branches`, `/orders`, `/tenant/config`): `?lang=`, если он есть в
`languages` заведения; иначе из `Accept-Language` язык с наибольшим `q` среди `languages` заведения (при равном `q`
раньше указанный, `q=0` означает «не этот»: `ru;q=0.1, en;q=0.9` → `en`); иначе язык заведения по умолчанию. Если
перевода нет на языке ответа, берётся язык заведения по умолчанию, затем любой. Валюта (`currency` в меню, в
`/checkout-config` и в заказе) из настроек заведения.

### Язык клиента

У клиента хранится предпочтительный язык `language` (`ru` | `uz` | `en`, `null` до первого входа; приходит в `user` ответов
входа, регистрации и `GET /customers/me`). Он нужен для SMS и уведомлений о заказе.
- Язык запроса: `?lang=` или `Accept-Language` из `languages` заведения, иначе язык заведения (как у публичных GET).
- `POST /auth/customer/register` записывает язык запроса; первый вход (`otp/verify`, `login`, `telegram/status`) ставит
  язык запроса, если он ещё `null`. Дальше он меняется только `PATCH /customers/me { language }` (можно вместе с
  `name`, хотя бы одно поле; язык не из `ru|uz|en` или не из `languages` заведения → `422 language_not_supported`).
- SMS с кодом (`otp/request`) уходит на языке запроса; узбекский латиницей. Коды владельцев (`/auth/register`,
  `/auth/resend-code`) без заведения: русский. Переменной `SMS_LOCALE` больше нет.
- Telegram-сообщения о статусе заказа и о возврате денег идут на `language` клиента; если он `null` или заведение его
  больше не предлагает, на языке заведения по умолчанию. SMS клиенту о статусе заказа бэкенд не шлёт.
- `message` в ошибках остаётся нейтральным английским; фронт переводит по `code`.

Заведение без строки настроек (ошибка данных: строки создаются при регистрации) → `500 settings_missing`.

### Вход клиента

`GET /auth/customer/methods` (заголовок `X-Tenant-Id`, без токена) → `{ "sms": true, "telegram": false }`: способы
подтвердить номер прямо сейчас, `Cache-Control: no-store`. Поля и расчёт те же, что у `channels.auth` в
`GET /tenant/config`; клиент зовёт его при открытии шторки входа, чтобы не предлагать способ, выключенный после
сборки страницы. Оба `false`: войти нельзя (причина на стороне платформы или бота заведения), шторка показывает
общий текст. Если так у опубликованного заведения с включённым каналом, бэкенд пишет об этом в лог и в ops-чат
платформы (`OPS_CHAT_ID`), не чаще раза в час на заведение (ключ Redis `ops:guest-login-unavailable:{id}`); проверка
идёт при запросах `methods`, `GET /tenant/config` и `GET /organization/:id/publication`.

`POST /auth/customer/otp/request` → `{ "resendAfter": 60, "codeLength": 6, "deliveryDelayed": false }`: поле ввода
кода строится по `codeLength`, а не по константе во фронте. `deliveryDelayed: true`: SMS-провайдер принял сообщение,
но держит его на модерации, код может прийти с задержкой (DevSMS так не отвечает, поле остаётся `false`); клиент показывает под полем
кода подсказку и сразу предлагает вход через Telegram, если он доступен (`GET /auth/customer/methods`). Провайдер
отказал или не ответил (нет денег, ключ, блокировка текста, лимит ключа, сбой сети) → `503 sms_unavailable` без
подробностей, причина в логе и в ops-чате; клиент предлагает Telegram, если он есть. Код по SMS уходит только гостям заведения, которое принимает заказы:
канал «доставка» выключен → `422 ordering_channel_disabled`, включён без публикации → `422 ordering_not_published`
(SMS не отправляется; неактивное заведение по-прежнему `403 tenant_inactive`). Исчерпан суточный потолок SMS
заведения или платформы → `429 sms_limit` с `retryAfter` до полуночи по Ташкенту. Название заведения попадает в SMS
только очищенным (`smsBrand`: буквы, цифры, пробел, дефис, апостроф, до 30 символов; похожее на адрес сайта или
телефон и пустое заменяется на «Xmenu»); все тексты SMS: `SMS-TEMPLATES.md`.

Альтернатива SMS: подтверждение номера через бота заведения, `POST /auth/customer/telegram/start` и
`POST /auth/customer/telegram/status` (сценарии, статусы и защита: `TELEGRAM_VERIFICATION.md`). Нет бота у
заведения → `503 telegram_unavailable`: показывать только SMS (заранее это видно в `GET /auth/customer/methods`).
Токен бота не расшифровывается → `503 platform_misconfigured` (`feature: telegram_bot`), `methods` в этом случае
отдаёт `telegram: false`. В режиме сайта вход завершается обычным
`otp/verify` с кодом из чата бота (длина кода в `codeLength` ответа `telegram/status`); в Mini App ответ `status: "verified"` уже содержит результат входа.

### Mini App и режимы доставки

Режим `channels.delivery.mode` применяется к шагам входа гостя (`otp/request`, `otp/verify`, `register`,
`telegram/start`, `login`) и к `POST /orders` через заголовок `X-Telegram-Init-Data` (сырая строка
`Telegram.WebApp.initData`). Заголовок проверяется только токеном бота заведения (не платформенным) и сроком
`TELEGRAM_INITDATA_MAX_AGE_SECONDS` от `auth_date` (по умолчанию 1 ч; `auth_date` больше чем на 60 с в будущем тоже
отказ; тот же срок у `initData` в теле `login`). `refresh`, `logout`, `me`, `telegram/status` режим не проверяют.

| Режим | Без заголовка | Заголовок неверный, просрочен или подписан другим ботом | Заголовок действителен |
|---|---|---|---|
| `site` | как обычно | не проверяется, как обычно | не проверяется, как обычно |
| `miniapp` | `403 miniapp_required` | `403 miniapp_init_data_invalid` | дальше обычные проверки |
| `both` | как обычно | `403 miniapp_init_data_invalid` | дальше обычные проверки |

- `miniapp`/`both` после удаления бота (режим остаётся, `DELETE /telegram-bot` его не меняет): `503 telegram_unavailable`.
- Коды 403, а не 401: клиент не должен обновлять токены и повторять запрос; `miniapp_required` → ссылка «Открыть в
  Telegram» (`channels.delivery.botUsername`), `miniapp_init_data_invalid` → переоткрыть Mini App.
- Порядок в `POST /orders`: канал и публикация (`422`) раньше режима.
- `login` (вход по привязанному Telegram): `initData` из тела тоже проходит проверку режима, если заголовка нет.
- `telegram/start` в Mini App: заголовка достаточно, без `initData` в теле он запускает режим `instant`.
- Проверенный заголовок на `otp/verify` и `register` привязывает Telegram-пользователя к клиенту, как `initData` в теле.
- Подтверждение номера в Mini App (`instant`) для нового номера кладёт Telegram-пользователя в `registrationToken`:
  `register` привязывает его сам, следующий `login` по `initData` входит сразу. Занятый другим клиентом Telegram-id не
  перехватывается.

### Удаление аккаунта гостя и сроки хранения

`DELETE /customers/me` (токен гостя, `X-Tenant-Id`) → `204`. Обезличивание сразу, одной транзакцией
(`CustomerAnonymizerService.deleteGuest`; вызывает `GuestDeletionService`):
- `customer`: `deleted_at`, `phone`, `name`, `telegram_id`, `language`, `telegram_unreachable_*` → `null`; адреса
  удаляются; все входы (сессии) удаляются; в журнале входов гостя обнуляются маска телефона, IP и User-Agent.
- Прошлые заказы гостя (`clearOrderPii`): `phone`, `comment`, `address_snapshot`, `guest_telegram_id`,
  `guest_telegram_bot_id`, `door_problem_reason`, `refund_note` → `null`; `cancel_reason` → `null`, если это текст
  человека (коды платформы `SYSTEM_CANCEL_REASONS`: `declined`, `no_response`, `customer_cancelled`, `payment_refunded`,
  `pos_cancelled`, `payment_expired` остаются); в журнале заказа (`order_status_event.note`) причина отмены и возврата
  в ресторан от `restaurant` → `null`, заметка ручного возврата `refund_manual_done: <текст>` → `refund_manual_done`;
  у передачи в iiko (`pos_order`) улица и дом → `null`. Состав, суммы, статусы, даты и коды остаются для отчётов
  заведения. Владелец и оператор видят такой заказ с `phone: null` и `customer: { name: null, phone: null }`.
- После коммита каждый живой вход гостя (`sid`) попадает в денилист на срок жизни access-токена (`sid:revoked:<sid>`,
  как при выходе): старый токен сразу получает `401 invalid_token`, открытые потоки событий гостя закрываются.
- После коммита сообщения бота с данными гостя правятся на «Данные гостя удалены» (очередь `guest-message-erasure`,
  задание на заказ, до 8 попыток при 429, 5xx и обрыве; best effort, ошибки Telegram в лог с id заказа): карточка в чате
  филиала (`customer_order.tg_chat_id`/`tg_message_id`, платформенный бот) и карточки курьеров (`courier_card`, бот
  заведения, язык курьера). Не правятся: напоминания и тревоги в чате филиала и сообщения гостю в Mini App (в них нет
  данных гостя: номер, статус, имя курьера), карточка в чате, который стал супергруппой (старое сообщение больше не
  редактируется), сообщения, которые Telegram не даёт редактировать; при `ORDER_QUEUES=off` задания не ставятся.
- Есть незавершённые заказы (включая `awaiting_payment` и `payment_failed`) → `409 has_active_orders`,
  `details.activeOrders`; ничего не меняется. Гость, которого уже нет → `404 not_found`.
- Повторный вход тем же номером создаёт нового гостя (уникальность `заведение + телефон` только среди
  неудалённых).
- Отметка о согласии на политику не хранится (решение юриста впереди).

Сроки хранения: ежедневная задача BullMQ `privacy-retention` в 03:00 по Asia/Tashkent (`modules/privacy`), пакетами по
500, идемпотентна, итог одной строкой в лог (`ORDER_QUEUES=off` её не запускает):
- заказы в любом статусе, созданные раньше `ORDER_PII_RETENTION_DAYS` (365 по умолчанию) назад, обезличиваются, как
  выше (гость остаётся), и их сообщения бота правятся той же очередью;
- гости без входа (`last_login_at`, у не входивших `created_at`) и без заказов дольше того же срока обезличиваются, как
  при удалении аккаунта (адреса и сессии удаляются, `deleted_at` ставится; тот же номер потом входит как новый гость);
- `staff_auth_event` и журнал входов гостя `customer_auth_event` старше 90 дней, `staff_session` и `customer_session`,
  истёкшие более 7 дней назад, удаляются;
- заявки с лендинга (`application`) старше `APPLICATION_RETENTION_DAYS` (365) удаляются.

Ручное удаление до запросов через интерфейс: `npm run privacy:delete-guest -- --tenant <id|slug> --phone +998…
[--apply]` (по умолчанию пробный запуск без записи; на сервере `infra/docs/DEPLOY.md`, «Удаление данных гостя»).
С `--apply` скрипт через Redis (`REDIS_URL`) кладёт входы гостя в денилист, закрывает его потоки и ставит правку
сообщений бота (правит процесс api); без Redis печатает предупреждение и только обезличивает.

`DELETE /organization/:id` (step-up) удаляет заведение жёстко, каскадом по внешним ключам: вместе с переводами, меню,
гостями, адресами, заказами и их составом и платежами, филиалами, курьерами, доменами, ботом, платёжными ключами и
интеграцией iiko (её расписания снимаются). В той же транзакции удаляются аккаунты сотрудников заведения (владелец и
операторы), у которых не осталось другого заведения: их входы завершаются сразу (access-токены перестают работать,
потоки событий закрываются), номер свободен для новой регистрации. Есть незавершённые заказы (любой нефинальный статус, включая
`awaiting_payment` и `payment_failed`) → `409 has_active_orders`, `details.activeOrders`, ничего не удаляется.
Удалённое остаётся в бэкапах до 5 недель.

Брошенный `payment_failed`: гость не оплатил повторно и не отменил за `PAYMENT_FAILED_TTL_HOURS` (24 по умолчанию) с
последнего перехода в `payment_failed` → ежечасная задача отменяет заказ (`cancelledBy: system`,
`cancelReason: payment_expired`), без сообщения гостю. После этого заказ финальный: не мешает удалению аккаунта и
обезличивается по `ORDER_PII_RETENTION_DAYS`.

### Уведомления гостю о заказе

Сообщения гостю о смене статуса заказа (принят, готовится, готов к выдаче, готов и ждёт курьера, в пути с именем
курьера, курьер у двери и не может дозвониться, возвращён в ресторан, выполнен, отменён заведением, оплата получена)
и о возврате денег. Повторное «готов» после «Не могу доставить» и «отказ гостя» гостю не пишутся. Уведомления персоналу филиала (группа филиала, эскалация) этим правилам не подчиняются.
- **Только заказы из Mini App.** `POST /orders` с действительным `X-Telegram-Init-Data` (режимы `miniapp` и `both`)
  запоминает в заказе канал `miniapp`, Telegram-id гостя из этого `initData` и бота заведения, который его подписал.
  Остальные заказы (`site`, и `both` без заголовка) уведомлений не получают, даже если у клиента привязан Telegram:
  статус гость видит на таймлайне заказа (`GET /orders/{id}`). SMS о статусе не отправляется никогда.
- **Только от того же бота.** Пишет бот заведения, через который гость открыл Mini App, в чат с этим гостем. Платформенный
  бот гостю не пишет.
- **Язык:** язык клиента, если заведение его предлагает, иначе язык заведения (раздел «Язык клиента»). Текст
  собирается в момент события.
- **Доставка:** через очередь, 5 попыток с паузой 10, 20, 40, 80 с для временных ошибок Telegram (429, 5xx, сеть).
  Без очереди (`ORDER_QUEUES=off`) одна попытка сразу.
- **Когда не доходит.** Сообщение не отправляется (или отправка прекращается), в лог пишется строка с id заказа и
  причиной, у клиента ставится отметка «Telegram недоступен» (`customer.telegram_unreachable_at` и
  `telegram_unreachable_reason`; в ответы API не попадает). Причины:

| Причина | Когда |
|---|---|
| `no_venue_bot` | у заведения сейчас нет бота: отключён, выключен или его токен не расшифровывается |
| `bot_changed` | заведение подключило другого бота, гость заказывал через прежнего |
| `forbidden` | Telegram 403: гость заблокировал бота (или не запускал его) |
| `chat_not_found` | Telegram 400 «chat not found» |
| `rejected` | другой ответ Telegram 4xx, повтор не поможет (в логе уровень `error`) |
| `retries_exhausted` | временные ошибки на всех попытках (в логе уровень `error`) |

  Первое же доставленное сообщение снимает отметку. Ошибка постановки в очередь тоже пишется в лог, сообщение тогда
  отправляется сразу.

## Бот заведения (владелец)

`GET /telegram-bot` → `{ connected, username, link, isEnabled, profile, isDefault, deliveryUrl, lastSync }`
(токен не возвращается никогда; адрес вебхука тоже: в нём внутренний ключ бота, он пишется в лог сервера при
подключении; без бота `profile`, `deliveryUrl`, `lastSync` = `null`).
`PUT /telegram-bot { "token": "123456:AA..." }` проверяет токен через `getMe`, ставит webhook с секретом, хранит токен
зашифрованным (`PAYMENT_CONFIG_KEY`), затем сам настраивает бота (см. ниже) и отвечает полным статусом. Сбой настройки
профиля подключение не отменяет: он виден в `lastSync`. `DELETE /telegram-bot` → 200
`{ connected: false, leftOnBot: ["name", "description", "shortDescription", "commands"] }`: кнопка меню бота
возвращается к стандартной, webhook снимается, строка бота удаляется; имя, описания и команды, выставленные
автонастройкой, остаются у бота (бот принадлежит владельцу, его настройки не сбрасываем; меняются в @BotFather),
экран отключения должен это сказать. Бота не было: `leftOnBot: []`.

### Профиль бота (автонастройка)

Профиль: `profile = { ru|uz|en: { name, description, shortDescription, menuButtonText } }`, по одному элементу на язык
заведения (`languages` настроек). Пока владелец не сохранял профиль (`isDefault: true`), значения собираются из данных
заведения: имя = название (≤64), описание = описание заведения на этом языке (иначе на языке по умолчанию, иначе
общая строка; ≤512), короткое = его начало (≤120), текст кнопки = «Меню» / «Menyu» / «Menu» (≤32).

- `PUT /telegram-bot/profile { "profile": { "ru": { ... } } }`: проверяет, сохраняет и сразу применяет. Языки, не
  присланные в теле, остаются со своими значениями. Ошибки: `400 validation_error` с `fields[]` (`ru.name` / `max_length`,
  `is_not_empty`, `is_string`, `not_in_languages`, `unknown_field`), `404 bot_not_connected`.
- `POST /telegram-bot/sync`: применить сохранённое ещё раз (после ошибки). `404 bot_not_connected`.
- Применение вызывает Bot API по пунктам, каждый независим: `setMyName`, `setMyDescription`,
  `setMyShortDescription`, `setMyCommands` (одна команда `/start`) для каждого языка и один раз без `language_code`
  (язык по умолчанию), и `setChatMenuButton` (по режиму доставки, см. ниже). Итог хранится и приходит в
  `lastSync: { syncedAt, result: { name, description, shortDescription, commands, menuButton } }`, где каждый пункт
  `{ status: "ok" | "failed" | "skipped", code?, feature? }`: `failed` с `code: "telegram_request_failed"` (Telegram отказал,
  текст ответа только в логе сервера; у имени есть лимит частоты смены), `skipped` у кнопки меню без адреса.
- Кнопка меню следует режиму доставки: `site` → стандартная кнопка Telegram (`{ type: "default" }`, пункт `ok`);
  `miniapp`/`both` → кнопка `web_app` на адрес `deliveryUrl`.
- `deliveryUrl` (адрес Mini App): `https://<primaryDomain>`, если у заведения есть подтверждённый свой домен, иначе из
  `DELIVERY_URL_TEMPLATE` (`https://{slug}.xmenu.uz`, только https); `null` в режиме `site`. Без домена и без годного
  шаблона кнопка не ставится (`{ status: "skipped", code: "platform_misconfigured", feature: "delivery_link" }`),
  остальное применяется.
- Кнопка перенастраивается сама, в фоне и без влияния на ответ: подключение бота, смена режима
  (`PUT /organization/:id/channels`), смена slug (`PUT /organization/:id/slug`), подтверждение и удаление подтверждённого
  домена. Каждый раз отправляется полное нужное состояние (повтор безвреден); ошибки Telegram только в лог и в
  `lastSync`. Правка названия, описания или языков заведения профиль бота сама не меняет: применить вручную
  (`PUT .../profile` или `sync`).
- Аватар бота API не меняет: только в @BotFather. Приветствие `/start` в режимах `miniapp` и `both` получает кнопку
  «Открыть меню» (`web_app`, тот же адрес), в режиме `site` приходит без кнопки.

| HTTP | `code` | Когда |
|---|---|---|
| 400 | `invalid_bot_token` | токен не по формату или Telegram его не принял |
| 400 | `webhook_setup_failed` | Telegram отказал в `setWebhook`; ничего не сохранено |
| 409 | `bot_already_connected` | этот бот подключён к другому заведению |
| 503 | `platform_misconfigured` | `details.feature: telegram_bot`: адрес API платформы не https, ключ шифрования токенов не задан, или сохранённый токен не расшифровывается (`profile`, `sync`; настройка платформы, не владельца) |

Пока бот не подключён, `initData` в теле `login`, `otp/verify` и `register` проверяется платформенным ботом
(`TELEGRAM_BOT_TOKEN`); заголовок `X-Telegram-Init-Data` проверяется только ботом заведения.

### Цвета темы по умолчанию (`PLATFORM_THEME`)

Единственный источник нейтральных цветов — `src/modules/organization/domain/platform-defaults.ts`. Графитовая палитра без
акцентного оттенка:

| Ключ | Значение | Назначение |
|---|---|---|
| `background` | `#FFFFFF` | фон страницы |
| `foreground` | `#1A1A1A` | основной текст |
| `surface` | `#FFFFFF` | карточки, листы |
| `mutedSurface` | `#F4F4F4` | приглушённые блоки |
| `muted` | `#6B6B6B` | вторичный текст |
| `brand` | `#2B2B2B` | акцент (кнопки, ссылки) |
| `brandForeground` | `#FFFFFF` | текст на акценте |
| `danger` | `#B42318` | ошибки (смысловой цвет, не бренд) |
| `serviceArea` | `#2B2B2B` | зона доставки на карте гостя; пока владелец не задал свой цвет, берётся его `brand` (`resolveTheme`), без него `brand` платформы; `null` или отсутствие ключа в `PUT` сбрасывает к этому значению |

## Настройки заведения (владелец)

`GET /organization/:id/settings` и `PUT /organization/:id/settings` (JSON, токен владельца, только своя организация).
Без токена `401`, у пользователя нет организации `403`, чужой id `404`. Ответ обоих в одной форме:

```json
{
  "theme": { "brand": "#EE2E17", "muted": "#4B494380" },
  "currency": "UZS", "defaultLanguage": "ru", "languages": ["ru", "uz", "en"],
  "supportPhone": "+998711234567", "supportTelegram": "demo_cafe", "supportHours": "10:00-23:00",
  "address": "Main street 1", "foundedYear": 2015, "city": "Tashkent",
  "mapCenter": { "lat": 41.31, "lng": 69.24 }, "mapZoom": 15,
  "mapBounds": [[41.15, 69.0], [41.45, 69.45]],
  "effectiveTheme": { "background": "#FFFFFF", "foreground": "#1A1A1A", "surface": "#FFFFFF", "mutedSurface": "#F4F4F4",
                      "muted": "#4B494380", "brand": "#EE2E17", "brandForeground": "#FFFFFF", "danger": "#B42318",
                      "serviceArea": "#EE2E17" },
  "platformTheme": { "background": "#FFFFFF", "foreground": "#1A1A1A", "surface": "#FFFFFF", "mutedSurface": "#F4F4F4",
                      "muted": "#6B6B6B", "brand": "#2B2B2B", "brandForeground": "#FFFFFF", "danger": "#B42318",
                      "serviceArea": "#2B2B2B" }
}
```

`theme` — то, что сохранил владелец (пустой остаётся `null`, чтение ничего не подставляет). `effectiveTheme` — только в
ответе: `theme` поверх нейтральных цветов платформы, все 9 ключей, ровно то, что увидят посетители (для предпросмотра).
`platformTheme` — тоже только в ответе: нейтральные цвета платформы (9 ключей) без цветов владельца; ими становится
очищенное поле, по ним подписывается «по умолчанию» (`effectiveTheme` для этого не годится: там уже цвет владельца).
В теле `PUT` оба поля принимаются и игнорируются, поэтому ответ `GET` можно отправить обратно без правок.

`PUT` заменяет документ целиком: каждое поле обязательно, `null` очищает необязательное. После регистрации:
`UZS`, `ru`, `["ru","uz","en"]`, остальное `null`.

| Поле | Правило |
|---|---|
| `theme` | объект или `null`; только ключи из списка выше, цвета `#RGB`, `#RRGGBB`, `#RRGGBBAA`; лишний ключ → 400 |
| `currency` | `UZS` (цены в целых суммах) |
| `languages` | непустой список без повторов из `ru`, `uz`, `en` |
| `defaultLanguage` | один из `languages` |
| `supportPhone` | `+998XXXXXXXXX` |
| `supportTelegram` | username 5–32 символа, `@` в начале допускается и отбрасывается |
| `supportHours`, `address`, `city` | непустая строка до 100 / 255 / 100 символов |
| `foundedYear` | целое от 1800, не больше текущего года |
| `mapCenter` | `{ lat: -90..90, lng: -180..180 }` |
| `mapZoom` | целое 0..21 |
| `mapBounds` | `[[swLat, swLng], [neLat, neLng]]`, юго-запад строго южнее и западнее; `mapCenter` внутри, если задан |

Ошибки полей: `400 validation_error` со списком `fields` (`theme.brand`, `languages`, `mapCenter.lat`, `mapZoom`…);
несогласованные поля: `400 invalid_settings` с тем же списком (`defaultLanguage` / `not_in_languages`, `foundedYear` /
`in_future`, `mapBounds` / `invalid_bounds`, `mapCenter` / `outside_bounds`). Сохранение сразу меняет язык и валюту
клиентских ответов (кэш заведения в процессе сбрасывается; в других процессах pm2 до 30 с) и ставит ревалидацию
QR-меню и сайта доставки (`REVALIDATE.md`).

Настройки заказов `GET/PUT /order-settings` (строка тоже создаётся при регистрации; `PUT` меняет только переданные
поля): `minOrderPickup` (минимум самовывоза), `deliveryPriceStep` (`100`, `500` или `1000`: шаг округления цены
доставки вверх, по умолчанию `100`), `courierMode` (`own`, `external`, `both`; по умолчанию `own`; при `external`
оплата при получении при доставке не принимается), `deliveryPayment { cash, online }` (способы оплаты при
доставке, оба сразу; по умолчанию только `cash`; поле `card` устарело: принимается и игнорируется, в ответе его нет,
`../../docs/PAYMENTS.md`, раздел 2), тайм-ауты и лимит активных заказов; для доставки `pickupReminderMinutes`,
`onTheWayAlertMinutes`, `doorWaitMinutes`, ставка оплаты курьерам `courierPay` (раздел «Курьеры») и очередь кухни
`trackPreparation` (`false` по умолчанию: доставка проходит «Принят → Готовится → Готов»; при подключённом iiko
действует как `true`, в ответе сохранённое значение, действующее отдаёт `GET /order/board`). Цены, минимумы и
зоны доставки задаются у филиалов (раздел «Стоимость доставки»). Примерного времени доставки в API нет.

`deliveryPayment`: `online: true` без подключённого провайдера (`/payment-provider`) → `400 invalid_settings`,
`fields: [{ field: "deliveryPayment.online", code: "online_payment_not_connected" }]`; все три выключены → `400
invalid_settings`, `fields: [{ field: "deliveryPayment", code: "delivery_payment_required" }]`.

У доставки всегда остаётся хотя бы один действующий способ оплаты. `PUT` с `deliveryPayment` или `courierMode`
проверяет итоговое состояние: если гостю не осталось бы ни одного способа (только внешние службы при наличных и карте,
только онлайн без включённого провайдера), → `400 invalid_settings`, `fields: [{ field, code:
"delivery_payment_none_available" }]`; `field` = `courierMode`, если включены наличные или карта, но их некому
принять (`courierMode: external`), иначе `deliveryPayment`. Отключение провайдера (`POST
/payment-provider/:provider/disable` или `PUT /payment-provider/:provider` с `isEnabled: false`), после которого у
доставки не осталось бы способов, → `409 delivery_payment_last_method`, провайдер остаётся включённым. Если способов
уже нет (например, ключи перестали расшифровываться), отключение не отклоняется. Обе проверки идут под блокировкой
строки заведения (той же, что у публикации), поэтому параллельные запросы не обходят друг друга. Подключение и
отключение провайдера ставит ревалидацию сайта доставки (`route: settings`).

## Отчёты (владелец)

Право `reports`, у оператора нет (`403 forbidden`); сверку смен оператор видит в `/shifts`. Спецификация
`../docs/DELIVERY.md`, «Отчёты».

| Метод | Путь | Что внутри |
|---|---|---|
| GET | `/reports/couriers?from&to[&format=xlsx\|csv]` | по курьерам: `shifts`, `hours`, `deliveries`, `cashDue`, `cashReceived`, `discrepancy`, `card`, `pay`, `unreconciledShifts`; `total` |
| GET | `/reports/external?from&to[&format=xlsx\|csv]` | по службам: `orders`, `cost`, `cashReceived`, `cashNotReceived`, `cashUnmarked` (суммы заказов с оплатой у двери); `total` |
| GET | `/reports/problems?from&to[&format=xlsx\|csv]` | `counts { noAnswer, refused, cannotDeliver, returned, cancelled }`, `refusedReasons[]`, `cancelReasons[] { by, reason, count }` |

- Период: `from` и `to` — моменты ISO 8601, `[from, to)`, `to > from`, не длиннее 366 дней; иначе `400
  validation_error` с полем. Полночь в поясе заведения подставляет дашборд. Ответ повторяет `from`, `to` в UTC.
- Курьеры: смены, начатые в периоде (ночная смена целиком в дне начала), и доставленные в них заказы. `hours`
  открытой смены до текущего момента. `cashReceived` и `discrepancy` только по сверенным сменам, `cashDue` по всем
  (у сверенной зафиксированное значение). `pay`: сумма начислений, зафиксированных в заказах.
- Внешние службы: заказы, переданные в периоде; одна служба независимо от регистра и пробелов, в строке последнее
  написание. Проблемы: только доставка; «не дозвонился», отказы, «не могу доставить» и возвраты по журналу заказа в
  периоде, отмены по `cancelledAt`.
- Файлы: заголовки колонок на языке `?lang` или `Accept-Language` (`ru` по умолчанию, `uz`, `en`); последняя строка
  «Итого» (кроме проблем); `Content-Disposition: attachment; filename="<отчёт>_<from>_<to>.<xlsx|csv>"`, `no-store`.
  Текст, который таблица приняла бы за формулу (`= + - @` в начале), получает `'` впереди.
- `format=xlsx` (для людей): книга Excel
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` с одним листом: над таблицей период двумя
  ячейками-датами (местное время из `from`, `to` запроса), шапка и «Итого» жирным, числа числовыми ячейками, шапка
  закреплена. Колонки делятся при любом разделителе списков в региональных настройках Excel.
- `format=csv` (для других систем): `text/csv; charset=utf-8` с BOM, разделитель запятая, строки CRLF. Excel с
  русскими и узбекскими региональными настройками (разделитель `;`) открывает его одной колонкой.

## Стоимость доставки

Доставка v2 (спецификация `../../docs/DELIVERY.md`, разделы 2–6 и 12): один режим цены на заведение
(`delivery_settings`), зоны у филиалов (`delivery_zone`), внешняя граница заведения (`delivery_area`). Адрес
обслуживается, только если он внутри границы заведения **и** внутри активной зоны филиала с включённой доставкой.
Гость видит цену в корзине (`GET /delivery/quote`), заказ пересчитывает её сам и фиксирует снимком. Все суммы и
расстояния целые (сумы, метры).

### Настройки цены заведения (владелец, право `venue`, step-up не нужен)

| Запрос | Что делает |
|---|---|
| `GET /organization/:id/delivery-settings` | режим и параметры |
| `PUT /organization/:id/delivery-settings` | заменяет целиком, отвечает тем же видом |
| `POST /organization/:id/delivery-settings/check` | калькулятор «Проверить цену», ничего не пишет, `200` |

```json
{ "pricingMode": "zone_distance", "fixedPrice": 0, "basePrice": 8000, "includedKm": 3, "perKmPrice": 2000,
  "roundingStep": 1000, "distanceCoeffPermille": 1300 }
```

- `pricingMode`: `fixed` (`fixedPrice`), `zone` (цена зоны), `distance` (`basePrice` + надбавка), `zone_distance`
  (цена зоны + надбавка). Надбавка: `max(0, dM − includedKm × 1000) × perKmPrice / 1000` (пропорционально, не «за
  начатый км»), `dM` = прямая × `distanceCoeffPermille` / 1000 (1000–2000). Итог округляется вверх до `roundingStep`
  (100, 500, 1000).
- Строка создаётся при регистрации (`fixed`, 0, 3 км, шаг 1000, коэффициент 1300); заведения волны 19 перенесены
  миграцией с коэффициентом 1000 (раздел 12 спецификации).
- Ошибки: `400 validation_error` (форма: `pricingMode` `is_in`, `roundingStep` `is_in`, `distanceCoeffPermille`
  `min`/`max`, цены `is_int`); `422 zone_price_required` (`details.zoneIds`): режим `zone`/`zone_distance`, а у
  активных зон нет цены.
- `check` тело: `{ distanceM, itemsSum, settings?, zone?: { price?, minOrderSum?, freeFromSum? } }` (`distanceM` —
  прямая, метры; без `settings` берутся сохранённые, без `zone` порогов нет) → разбор формулы
  `{ rawM, dM, extraM, extra, base, feeBeforeFree, fee, isFree, freeRemaining, shortfall, orderable }`.

### Зоны филиала (владелец, право `venue`)

| Запрос | Что делает |
|---|---|
| `GET /branch/:id/delivery-zones` | зоны филиала по порядку и предупреждения |
| `POST /branch/:id/delivery-zones` | добавляет зону в конец списка, `201` |
| `PUT /branch/:id/delivery-zones/:zoneId` | заменяет зону целиком |
| `DELETE /branch/:id/delivery-zones/:zoneId` | удаляет зону |
| `PUT /branch/:id/delivery-zones/order` | `{ ids }`: все зоны филиала по одному разу, верхняя первой |

Каждый ответ — весь список филиала:

```json
{
  "branchId": "uuid", "deliveryEnabled": true,
  "zones": [
    { "id": "uuid", "name": "Центр", "polygon": [[41.30, 69.20], [41.30, 69.30], [41.35, 69.25]], "position": 0,
      "price": 10000, "minOrderSum": 50000, "freeFromSum": 150000, "isActive": true },
    { "id": "uuid", "name": "Вся зона доставки", "polygon": null, "position": 1,
      "price": 15000, "minOrderSum": null, "freeFromSum": null, "isActive": true }
  ],
  "warnings": [ { "code": "zones_overlap", "zoneIds": ["uuid", "uuid"] }, { "code": "zone_outside_area", "zoneId": "uuid" } ]
}
```

- Тело `POST`/`PUT`: `{ name?, polygon, price?, minOrderSum?, freeFromSum?, isActive? }`. `polygon` — одно разомкнутое
  кольцо `[[lat, lng], …]` (не GeoJSON), 3–500 точек, округляется до 6 знаков; **`null` = «Вся зона доставки»**: вся
  граница заведения, не больше одной на филиал. Без `name`: «Зона N» или «Вся зона доставки». `minOrderSum` 0 или
  отсутствует = порога нет; `freeFromSum` отсутствует = бесплатной доставки нет; `isActive` по умолчанию `true`.
- Порядок (`position`): где зоны одного филиала пересекаются, действует верхняя. До 20 зон на филиал.
- `warnings` сохранение не блокируют: `zones_overlap` (нарисованные активные зоны пересекаются), `zone_outside_area`
  (точка зоны за границей заведения: эта часть не обслуживается), `no_delivery_area` (границы заведения нет).
- Ошибки: `422 delivery_zone_invalid_polygon` с `fields[]` (`field: "polygon"`, `code`: `too_few_points`,
  `too_many_points`, `invalid_point`, `outside_uzbekistan` — часто перепутаны lat и lng, `self_intersection`,
  `whole_area_exists`); `409 delivery_zone_limit` (`details.limit`: 20); `422 zone_price_required` (активная зона без
  цены в режиме `zone`/`zone_distance`); `422 delivery_enabled_without_zone` (выключение или удаление последней
  активной зоны у филиала с включённой доставкой); `400 validation_error` (`ids` `mismatch` у порядка); чужой филиал
  или зона → `404`.
- Доставка на филиале: `deliveryEnabled` в `POST /branch` и `PATCH /branch/:id` (`docs/BRANCHES_API.md`). Включить
  можно только при активной зоне (`422 delivery_enabled_without_zone`); новый филиал создаётся без доставки. Проверка
  и запись зон идут под блокировкой строки филиала, поэтому «доставка включена без зоны» не возникает и в гонке.

После каждой записи настроек, зон и границы заведения: событие `live` (интерсептор), сброс кэша тенанта во всех
процессах API и ревалидация сайта доставки и QR (`route: 'organization'` и `'branches'`).

### Граница заведения (владелец, право `venue`, step-up не нужен)

Граница = список частей. Часть — область из справочника (`source: "region"`, только удаляется) или нарисованный контур
(`source: "custom"`). Геометрия части — кольца `[[[lat, lng], ...], ...]`, разомкнутые; точка внутри части по правилу
even-odd по всем её кольцам (так описываются дыры и эксклавы; Яндекс `Polygon` заливает так же). Точка на ребре
любого кольца считается внутри (граница обслуживается; та же функция `pointInRings` у зон). Адрес внутри границы,
если он внутри хотя бы одной части; части не склеиваются.

| Запрос | Что делает |
|---|---|
| `GET /delivery/regions` | справочник областей: `{ version, attribution, license, regions: [{ code, name, bbox }] }` |
| `GET /delivery/regions/:code` | одна область с геометрией; неизвестный код → `404 not_found` |
| `GET /organization/:id/delivery-area` | граница заведения (и устаревшая цена по умолчанию волны 19) |
| `PUT /organization/:id/delivery-area` | заменяет целиком, отвечает тем же видом, что `GET`; тело до 256 КБ (остальные маршруты 100 КБ) |

`GET /delivery/regions` →

```json
{
  "version": "osm-2026-11-23", "attribution": "© OpenStreetMap contributors", "license": "ODbL-1.0",
  "regions": [
    { "code": "UZ-AN", "name": { "uz": "Andijon viloyati", "ru": "Андижанская область", "en": "Andijan Region" },
      "bbox": [[40.401239, 71.495283], [41.060351, 73.214773]] }
  ]
}
```

- 14 областей ISO 3166-2:UZ: `UZ-AN`, `UZ-BU`, `UZ-FA`, `UZ-JI`, `UZ-NG`, `UZ-NW`, `UZ-QA`, `UZ-QR`, `UZ-SA`, `UZ-SI`,
  `UZ-SU`, `UZ-TK` (город Ташкент), `UZ-TO` (Ташкентская область, город вырезан дырой), `UZ-XO`; по коду.
  `bbox` `[[юг, запад], [север, восток]]`. `attribution` показывается рядом с картой, где рисуются области (ODbL).
- Границы упрощены с общими границами соседей (топология): соседние области сходятся точно, без щелей и наложений; город
  Ташкент до 30 м, остальные области до 150 м, общая граница города и области 30 м. `version` меняется при каждой
  пересборке (`osm-ГГГГ-ММ-ДД`, вторая сборка за день `.2`). Точка ровно на общей границе внутри обеих областей.
- `GET /delivery/regions/UZ-FA` → `{ code, name, bbox, version, rings }`; `rings` — все кольца области (основной
  контур, эксклавы Сох и Шахимардан; у `UZ-TO` контур и две дыры на месте города).

`PUT /organization/:id/delivery-area`:

```json
{
  "parts": [
    { "source": "region", "code": "UZ-TK" },
    { "source": "custom", "polygon": [[41.35, 69.2], [41.35, 69.35], [41.25, 69.3]] }
  ]
}
```

Ответ `GET` и `PUT`:

```json
{
  "parts": [
    { "source": "region", "code": "UZ-TK", "name": { "uz": "Toshkent shahri", "ru": "Ташкент", "en": "Tashkent City" },
      "catalogVersion": "osm-2026-11-23", "rings": [[[41.266261, 69.121797], "…"], [[41.404804, 69.463845], "…"]] },
    { "source": "custom", "code": null, "name": null, "catalogVersion": null,
      "rings": [[[41.35, 69.2], [41.35, 69.35], [41.25, 69.3]]] }
  ],
  "defaultRule": { "basePrice": 0, "includedKm": 0, "pricePerKm": 0, "minOrder": 0, "freeFrom": null }
}
```

- Область: клиент передаёт только `code`; сервер копирует в границу геометрию и `catalogVersion` справочника.
  Обновление справочника сохранённые границы не меняет (копия остаётся до следующего сохранения части).
- Нарисованная часть: один внешний контур, 3–200 точек, без дыр; координаты округляются до 6 знаков.
- Лимиты: до 14 областей (каждая один раз) и до 10 нарисованных частей; порядок частей сохраняется.
- `parts: []`: границы нет (`defaultRule: null` в ответе), доставка не обслуживает ни один адрес.
- `defaultRule` (**устарело**, волна 19, удаляется в 23E): необязательно, хранится, но ничего не оценивает; без него в
  ответе нули. Цену задают настройки заведения и зоны («Вся зона доставки» заменяет цену по умолчанию).
- Ошибки: `400 validation_error` (форма: `parts[0].source` `is_in`, `parts[1].polygon` `array_min_size`…);
  `400 invalid_settings` с `fields[]`:

| `field` | `code` | Когда |
|---|---|---|
| `parts[i].code` | `unknown_region` | кода нет в справочнике |
| `parts[i].code` | `duplicate` | область указана дважды |
| `parts[i].polygon` | `polygon` | не список пар `[lat, lng]` или не 3–200 точек |
| `parts[i].polygon` | `outside_bounds` | точка вне Узбекистана с запасом (lat 36–46,5, lng 55–74,5): чаще всего перепутаны lat и lng |
| `parts[i].polygon` | `self_intersection` | контур пересекает или касается сам себя (в том числе повтор точки после округления) |
| `parts` | `array_max_size` | больше 14 областей или 10 нарисованных частей |

  Тело больше 256 КБ: `413 payload_too_large`.
- Сохранение сбрасывает кэш тенанта и ставит ревалидацию, как запись зон.

### Граница на карте гостя

`GET /delivery/area` (гость, `X-Tenant-Id`, без токена клиента) → `200`:

```json
{ "parts": [ [ [[41.35, 69.2], [41.35, 69.35], [41.25, 69.3]] ] ], "attribution": "© OpenStreetMap contributors" }
```

- `parts`: части границы, каждая — список колец (even-odd), координаты округлены до 5 знаков; `{ "parts": null,
  "attribution": null }`, если границы нет. Цен и кодов областей нет.
- `attribution`: подпись, которую карта показывает рядом с границей (ODbL), если хотя бы одна часть — область из
  справочника; только нарисованные владельцем части или нет границы → `null`.
- `Cache-Control: public, no-cache` (переспрос с `ETag`), `Vary: X-Tenant-Id` (адрес один на все заведения, а поддомены одного сайта
  делят кэш браузера) и `ETag` (слабый, считает Express): с `If-None-Match` неизменный ответ → `304`.
- Цвет на карте: `theme.serviceArea` из `GET /tenant/config` (по умолчанию цвет бренда заведения).

### Выбор филиала и зоны

Одна функция для `GET /delivery/quote` и `POST /orders` (`delivery/domain/delivery-choice.ts`, `chooseDelivery`;
`branchId` в заказе доставки не учитывается). Порядок:

0. Границы заведения нет → `delivery_not_configured`; адрес вне неё (или без координат) → `out_of_delivery_zone`.
1. Филиалы с `deliveryEnabled` и хотя бы одной активной зоной; таких нет → `delivery_not_configured`.
2. У каждого — зона, содержащая адрес (граница внутри; «Вся зона доставки» содержит любой адрес внутри границы); при
   пересечении зон одного филиала — с меньшим `position`.
3. Ни у одного филиала такой зоны нет → `out_of_delivery_zone`.
4. Из них — принимающие сейчас (часы работы и исключения); никого → `branch_hours_not_set` / `branch_closed`
   (`opensAt`: ближайшее открытие среди покрывающих).
5. Ближайший по прямой; ничья — меньший `id`.

Цена — формула раздела 5 спецификации (`delivery/domain/delivery-fee.ts`) по настройкам заведения, зоне и расстоянию
от выбранного филиала. `itemsSum` = сумма блюд после скидок без доставки (`subtotal − discount`).

### Расчёт для корзины

`GET /delivery/quote?lat=&lng=&subtotal=` (гость, `X-Tenant-Id`, без токена клиента; `Cache-Control: no-store`;
`subtotal` — сумма блюд без доставки, по умолчанию 0) → `200`:

```json
{
  "available": false, "reason": "min_order_not_reached", "branchId": "uuid", "zoneId": "uuid", "distanceM": 5200,
  "fee": 10000, "feeBeforeFree": 10000, "isFree": false, "freeFromSum": 150000, "freeRemaining": 110000,
  "minOrderSum": 50000, "shortfall": 10000, "nextOpenAt": null
}
```

- `available`: заказ с этим адресом и суммой можно оформить (`reason: null`). `reason`: `ordering_channel_disabled`,
  `ordering_not_published`, `fulfillment_unavailable`, `delivery_not_configured`, `out_of_delivery_zone`,
  `branch_closed`, `branch_hours_not_set` (цены `null`) или `min_order_not_reached` (цена и зона заполнены).
- `fee` — к оплате (0 при бесплатной, показывается «Бесплатно»), `feeBeforeFree` — без порога; `freeRemaining` —
  сколько добавить до бесплатной (`null`, если у зоны порога нет), `shortfall` — сколько не хватает до `minOrderSum`.
- `nextOpenAt` задан только при `branch_closed` (ISO 8601 с датой и поясом).
- Ответ информационный: клиент пересчитывает его при смене адреса или суммы и шлёт `fee` в `POST /orders` как
  `expectedDeliveryFee`.

### Заказ с доставкой

- `POST /orders` с `fulfillmentMode: "delivery"`: `expectedDeliveryFee` **обязателен** (нет → `400 validation_error`,
  `fields[]`: `expectedDeliveryFee`, `is_defined`). Сервер выбирает филиал и зону и считает цену сам; не совпало →
  `409 delivery_fee_changed`, `details` — поля ответа `GET /delivery/quote` (`branchId`, `zoneId`, `distanceM`, `fee`,
  `feeBeforeFree`, `isFree`, `freeFromSum`, `freeRemaining`, `minOrderSum`, `shortfall`) и `total`. Клиент показывает
  новую цену и просит подтвердить.
- Снимок в заказе (раздел 6 спецификации; дальнейшие изменения настроек его не меняют): `branch_id`,
  `delivery_zone_id`, `zone_name`, `pricing_mode`, `distance_m`, `delivery_fee` (итог, его же получает iiko),
  `delivery_fee_before_free`, `free_applied`. У самовывоза и заказов до волны 23 поля снимка `null`.
- Минимум зоны: `422 min_order_not_reached` (`details.minAmount`, `shortBy`).

### Правила филиала (устарело)

`GET/PUT /branch/:id/delivery-pricing` и `GET /branch/:id/delivery-pricing/check` (волна 19) помечены `deprecated` и
удаляются в 23E вместе с таблицами `branch_delivery_zone`, `branch_delivery_distance`. Они читают и пишут старые
правила, но цену корзины и заказа больше не определяют. Форма прежняя: `{ zones: [{ polygon, price, minOrder,
freeFrom }], distance: { basePrice, includedKm, pricePerKm, maxKm, minOrder, freeFrom } | null }`; `check` →
`{ covered, inArea, reason, rule, zoneIndex, distanceKm, deliveryFee, freeFrom, minOrder, shortBy }` по правилам
волны 19 (`branchRateFor`), филиал без `deliveryEnabled` → `reason: "fulfillment_unavailable"`.

**Способ доставки и оплата**: `courierMode` и `deliveryPayment` в `PUT /order-settings`. Доставку можно оплатить
только включёнными способами; при `external` оплата при получении не принимается, онлайн только с подключённым
провайдером: `GET /tenant/config` (`fulfillment.deliveryPaymentMethods`), `GET /checkout-config`
(`paymentMethods.delivery`) и `POST /orders` (`422 payment_method_unavailable`; `card` больше не выбирается и всегда
даёт этот ответ). Самовывоз: наличные всегда, онлайн
с ключами, карты курьеру нет. Гость при наличных может указать `cashChangeFrom` (с какой суммы сдача, не меньше суммы к оплате).

## Чат филиала (владелец)

Новые заказы, кнопки «Принять / Отклонить», напоминания и тревоги филиала платформенный бот пишет в группу филиала
(`branch.telegram_chat_id`, в ответе `GET /branch`). Владелец этот id не вводит: `telegramChatId` в `POST /branch` и
`PATCH /branch/{id}` → `400 validation_error`. Чат привязывается только из самой группы:

1. `POST /branch/{id}/telegram-chat/code` (право `venue`) → 200 `{ code, expiresIn: 600, botUsername }`. Код из 8
   символов (`A-Z` и `2-9` без `O`, `I`, `0`, `1`), действует 10 минут, у филиала один действующий код: новый гасит
   прежний. В Redis только sha256 кода. `botUsername`: платформенный бот заказов (`null`, если Telegram не ответил).
   Чужой филиал → `404 not_found`.
2. Владелец добавляет бота в группу филиала и пишет там `/bind@<бот> КОД` (дашборд показывает эту форму с
   `botUsername`; бот в режиме приватности получает в группе только команды со своим именем, а `/bind КОД` без имени,
   только если писал в группе последним; бэкенд принимает обе формы). Вебхук
   `POST /telegram/orders/webhook` принимает `message`: верный код → `telegram_chat_id` = id этой группы, код погашен,
   бот отвечает «Чат привязан к филиалу «…»». Неверный, использованный или просроченный код: «Код неверный или устарел…»
   без подробностей. Личный чат с ботом не привязывается. Не больше 5 команд `/bind` за 10 минут на чат, дальше бот
   отвечает «Слишком много попыток…». Прочие сообщения бот не читает.
3. `DELETE /branch/{id}/telegram-chat` → 204: чат отвязан, новые заказы туда не идут (уходят в эскалацию по SMS).

Один чат можно привязать к нескольким филиалам. Повторная привязка заменяет чат филиала. `setWebhook` платформенного
бота должен просить `allowed_updates: ["callback_query", "message"]` (`docs/BACKEND_ORDERS.md`). Кто именно в группе
нажимает кнопки заказа, бот не проверяет: доступ к группе = доступ к заказам филиала (риск принят на пилот,
`audit/SECURITY.md`, S-09).

Группа стала супергруппой (Telegram меняет id чата): служебное сообщение `migrate_to_chat_id` в старом чате или
`migrate_from_chat_id` в новом, а также ответ Telegram на отправку в старый id с `parameters.migrate_to_chat_id`
переносят привязку всех филиалов этого чата на новый id; карточки незавершённых заказов бот публикует в новом чате
заново (старые больше не правятся). Повтор ничего не делает. Отправка, получившая такой ответ, повторяется один раз.

Кнопки заказа: `callback_data` = `o:a|o:r|o:n:<статус, для которого нарисована кнопка>:<orderId>`. Заказ меняется,
только пока он в этом статусе; иначе «Уже обработано» и карточка перерисовывается. Кнопка старого формата без статуса
заказ не меняет: «Кнопка устарела, обновлено» и новые кнопки. Каждый `update_id` обрабатывается один раз (Redis, 24 ч),
после проверки секрета вебхук отвечает 200.

## Каналы и публикация (владелец)

Каналы заведения: QR-меню (включено сразу после регистрации) и заказы (канал «доставка»: заказы с сайта
`{slug}.xmenu.uz` и/или из Telegram Mini App, доставка и самовывоз; после регистрации выключен, режим `site`). Заказы
открыты, только когда канал включён **и** заведение опубликовано. Публикация проверяет чеклист, снятие публикации
(пауза) закрывает заказы, QR-меню продолжает работать. Опубликовано всегда означает включено: выключение канала
снимает публикацию, после повторного включения нужен новый `publish` с проверкой.

Эндпоинты (JSON, токен владельца, только своя организация; без токена `401`, нет организации `403`, чужой id `404`
без чтения и записи). Все четыре при успехе отвечают `200` в одной форме:

| Запрос | Что делает |
|---|---|
| `GET /organization/:id/publication` | состояние и чеклист |
| `PUT /organization/:id/channels` | заменяет каналы целиком; `delivery.enabled: false` снимает публикацию |
| `POST /organization/:id/publish` | проверяет чеклист и открывает заказы; уже опубликовано → `200`, `publishedAt` прежний |
| `POST /organization/:id/unpublish` | пауза: `published_at = null`, каналы не меняются; повтор → `200` |

```json
{
  "published": false,
  "publishedAt": null,
  "ready": false,
  "channels": { "qr": true, "delivery": { "enabled": true, "mode": "site" } },
  "checklist": [
    { "id": "delivery_channel", "status": "done", "hint": null },
    { "id": "venue_name", "status": "done", "hint": null },
    { "id": "venue_slug", "status": "done", "hint": null },
    { "id": "menu_category", "status": "done", "hint": null },
    { "id": "menu_product", "status": "todo", "hint": "Добавьте хотя бы одно активное блюдо в активную категорию" },
    { "id": "branch", "status": "todo", "hint": "Укажите у филиала часы работы (или «круглосуточно»)" },
    { "id": "delivery_pricing", "status": "todo", "hint": "Задайте границу доставки заведения или отключите доставку в филиалах" },
    { "id": "delivery_payment", "status": "done", "hint": null },
    { "id": "telegram_bot", "status": "not_required", "hint": null }
  ],
  "warnings": [
    { "id": "guest_login_telegram_only", "hint": "Вход по SMS сейчас недоступен на платформе: гости смогут войти только через Telegram-бота заведения" }
  ]
}
```

- `published`: заказы открыты. `publishedAt`: начало текущей публикации (ISO), `null` без публикации и на паузе.
- `ready`: в чеклисте нет `todo`. Опубликованное заведение может стать неготовым (меню, филиал или правила доставки
  изменены позже): публикация не снимается, `ready: false` показывает, что исправить, а заказ упирается в обычные
  проверки (`branch_hours_not_set`, `delivery_not_configured` и т. д.).
- `checklist`: всегда все пункты в одном порядке. `status`: `done`, `todo` (блокирует публикацию) или
  `not_required` (пункт не относится к заведению). `hint`: что исправить, по-русски, только при `todo`; дашборд может
  показывать свои тексты по `id`.

| `id` | Выполнен, когда |
|---|---|
| `delivery_channel` | канал заказов включён (`channels.delivery.enabled`) |
| `venue_name` | название не пустое |
| `venue_slug` | slug задан и проходит проверку (3–63 символа, не зарезервирован) |
| `menu_category` | есть активная категория |
| `menu_product` | есть активное блюдо в активной категории |
| `branch` | есть активный филиал, у которого одновременно: часы работы хотя бы в один день (`is24h` подходит, `isClosed` нет), точка на карте (не `0, 0`), самовывоз или доставка |
| `delivery_pricing` | задана граница доставки заведения (хотя бы одна часть, `PUT /organization/:id/delivery-area`) и в режимах `zone`/`zone_distance` у каждой активной зоны есть цена; филиал с доставкой всегда имеет активную зону (`deliveryEnabled` без неё не включается); `not_required`, если ни у одного активного филиала доставка не включена: заведение только с самовывозом публикуется без этого пункта. Уже опубликованное заведение, ставшее неготовым, публикацию не теряет |
| `delivery_payment` | у гостя есть хотя бы один способ оплаты доставки (`fulfillment.deliveryPaymentMethods` не пуст: оплата при получении не при `courierMode: external`, онлайн с включённым провайдером); `not_required`, если ни у одного активного филиала доставка не включена |
| `telegram_bot` | бот заведения подключён и включён (`/telegram-bot`); `not_required` в режиме `site` |

Логотип, цвета и контакты публикацию не блокируют; ключи Click/Payme нужны, только если онлайн единственный способ
оплаты доставки (`delivery_payment`). Наличные при доставке включены по умолчанию (`deliveryPayment`).

`warnings`: предупреждения отдельно от чеклиста, публикацию не блокируют (`publish` с ними проходит). Пусто, пока канал
заказов выключен. Сейчас только о входе гостей: он зависит и от платформы (SMS), поэтому пунктом чеклиста не является.
Способы входа считаются так же, как в `GET /auth/customer/methods`. `hint` по-русски; дашборд может показывать свои
тексты по `id`.

| `id` | Когда |
|---|---|
| `guest_login_telegram_only` | SMS платформы недоступен, гости входят только через бота заведения. В режиме `miniapp` не выдаётся: клиенты Mini App и так в Telegram |
| `guest_login_unavailable` | не работает ни SMS, ни бот заведения (нет, выключен, токен не расшифровывается): гости не могут войти; причина, скорее всего, на стороне платформы |

`PUT /organization/:id/channels`, тело целиком (лишние поля → `400`):

```json
{ "qr": true, "delivery": { "enabled": true, "mode": "site" } }
```

`mode`: `site`, `miniapp`, `both`. Ошибки: `400 validation_error` с `fields[]` (`qr`, `delivery`, `delivery.enabled`,
`delivery.mode`); `miniapp` или `both` без подключённого и включённого бота → `422 telegram_bot_required` (ничего не
сохраняется, даже при `enabled: false`).

`POST /organization/:id/publish` с невыполненными пунктами → `409 publication_incomplete`, ничего не пишется:

```json
{
  "code": "publication_incomplete", "message": "Publication checklist is not complete", "status": 409,
  "details": { "missing": [ { "id": "branch", "status": "todo", "hint": "Добавьте филиал: адрес, точка на карте и часы работы" } ] },
  "requestId": "…"
}
```

Параллельные запросы: запись идёт в одной транзакции с блокировкой строки организации (`SELECT … FOR UPDATE`), поэтому
`publish`, `unpublish` и `channels` одного заведения выполняются по очереди, а чеклист читается в той же транзакции.
Из параллельных `publish` время ставит ровно один (условная запись), все получают один и тот же `publishedAt`.

Реальное изменение (каналы, публикация, пауза) ставит ревалидацию QR-меню и сайта доставки с `route: "channels"`
(`REVALIDATE.md`); запрос без изменений её не ставит.

Заказы (`POST /orders`, доставка и самовывоз) при выключенном канале → `422 ordering_channel_disabled`, при
включённом без публикации или на паузе → `422 ordering_not_published`, затем режим доставки (`403
miniapp_required` / `miniapp_init_data_invalid`, «Mini App и режимы доставки»). Состояние читается из БД при каждом заказе
(не из кэша тенанта), пауза и смена режима действуют сразу. Повтор уже созданного заказа (тот же `Idempotency-Key`), отмена и
повторная оплата не блокируются.

## Домены заведения (владелец)

Свои хосты сайта доставки: `restaurant.uz`, `order.restaurant.uz`, в разработке хост туннеля (для проверки Mini App).
Платформенный адрес `{slug}.{PLATFORM_DOMAIN}` (`PLATFORM_DOMAIN` из env, например `xmenu.uz`) есть у каждого
заведения без записи. Код: `src/modules/tenant-domain/`, разбор хостов `src/modules/tenant/host.ts`.

Эндпоинты (JSON, токен владельца, только своя организация; без токена `401`, нет организации `403`, чужой id
организации `404` без чтения и записи, чужой или несуществующий id домена `404 domain_not_found`):

| Запрос | Ответ |
|---|---|
| `GET /organization/:id/domains` | `200 { platformHost, primaryDomain, limit, items: [домен] }` |
| `POST /organization/:id/domains { host }` (step-up `domain_added`) | `201` домен (`pending`; при `DOMAIN_VERIFY_SKIP=true` сразу `verified`) |
| `POST /organization/:id/domains/:domainId/verify` (step-up `domain_verified`) | `200` домен; уже подтверждённый отвечает как есть, без проверки |
| `DELETE /organization/:id/domains/:domainId` | `204` |

```json
{
  "id": "uuid", "host": "xn--80ajzcicfi.uz", "hostUnicode": "ресторан.uz", "status": "pending", "isPrimary": false,
  "createdAt": "2026-11-04T10:00:00.000Z", "verifiedAt": null, "lastCheckAt": null, "lastCheckError": null,
  "verification": { "type": "TXT", "name": "_xmenu-verify.xn--80ajzcicfi.uz", "value": "xmenu-verify=<token>" }
}
```

- `platformHost`: `{slug}.{PLATFORM_DOMAIN}` или `null` (нет slug или `PLATFORM_DOMAIN`). `primaryDomain` и
  `isPrimary`: самый ранний подтверждённый домен (`verifiedAt`, затем `host`); отдельного выбора основного нет, его
  можно сменить только удалением. `limit`: 5 доменов на заведение, `pending` считаются.
- Хост (`POST`): только имя, без схемы, пути и порта. Регистр, точка в конце и IDN нормализуются, хранится ASCII
  (punycode) в нижнем регистре. Ошибки `400` с полем в `fields[]` (`field: "host"`, `code` = код ответа): `invalid_host`
  (не имя домена, одна метка, схема, путь, порт), `platform_host` (`PLATFORM_DOMAIN` или любой хост под ним, в том
  числе зарезервированные `api`, `qr`, `dashboard`), `reserved_host` (`localhost`, `.localhost`, `.local`,
  `.internal`, `.invalid`, `.onion`, `.arpa`, IP). Нет поля → `400 validation_error`.
- `409 domain_already_added`: у этого заведения уже есть такой хост (в любом регистре). `409 domain_taken`: хост
  подтверждён другим заведением. `422 domain_limit_reached` (`details.limit`). Неподтверждённый хост другого заведения
  добавлению не мешает: у каждого своя запись и свой токен, подтверждает тот, кто управляет DNS.
- Проверка владения: TXT-запись `_xmenu-verify.<host>` со значением `xmenu-verify=<token>` (значения в
  `verification`, запись лучше оставить и после подтверждения). Не прошла → `422 domain_verification_failed`,
  `details.reason`: `record_not_found` (нет записи или имени), `token_mismatch` (запись есть, значение другое),
  `dns_error` (тайм-аут, сбой DNS); `details.record` — ожидаемая запись. Причина и время сохраняются
  (`lastCheckError`, `lastCheckAt`). Другое заведение подтвердило хост раньше → `409 domain_taken`
  (`lastCheckError: "domain_taken"`).
- `DOMAIN_VERIFY_SKIP=true` (только разработка): DNS не проверяется, домен подтверждается при добавлении. С
  `NODE_ENV=production` приложение с этим флагом не стартует; без годного `PLATFORM_DOMAIN` в production тоже, а в
  разработке добавление домена отвечает `503 platform_misconfigured` (`feature: domains`).
- `DOMAIN_VERIFY_DNS_SERVERS` (необязательно): DNS-серверы проверки TXT через запятую, `ip[:port]` (`127.0.0.1:5353`,
  `[::1]:53`); пусто = системные резолверы. Неразбираемое значение не даёт стартовать; в production разрешено с
  предупреждением при старте. `DOMAIN_VERIFY_SKIP` от неё не зависит.
- Как этим пользуются e2e: стек `xmenu-e2e` поднимает свой фейковый DNS-сервер (UDP, отвечает на TXT из таблицы, на
  остальное `NXDOMAIN`) и запускает бэкенд с `DOMAIN_VERIFY_DNS_SERVERS=127.0.0.1:<порт>` и без `DOMAIN_VERIFY_SKIP`.
  Тест добавляет домен (`pending`), кладёт в фейковый DNS `_xmenu-verify.<host>` = `verification.value` из ответа и
  вызывает `POST …/domains/:domainId/verify` → `verified`; без записи тот же вызов даёт `422 domain_verification_failed`
  (`record_not_found`), поэтому оба сценария (`hosts`, `domains`) работают в одном стеке. Образец сервера:
  `src/modules/tenant-domain/dns-server.fake.ts` (тест бэкенда, в сборку не попадает).
- Подтверждение и удаление подтверждённого домена сбрасывают кэш тенанта и ставят ревалидацию сайта доставки
  (`route: "domains"`, `host`; `docs/REVALIDATE.md`). Добавление и удаление `pending` публично ничего не меняют.
- Подтверждённые домены повторно не проверяются (TXT можно удалить после подтверждения). TLS и nginx для своих
  доменов бэкенд не настраивает.

## Интеграция с кассой (iiko)

Спецификация и решения: `../docs/IIKO.md`. Подключение, связи, импорт внешнего меню, стоп-лист, вебхуки, отправка
принятых заказов в iiko и статусы из iiko. Код: `src/modules/pos/` (интерфейс «POS-провайдер»
`provider/pos-provider.ts`, адаптер `iiko/`).

Приложение интегратора одно на платформу: `IIKO_APP_ID` и `IIKO_CLIENT_SECRET` в окружении бэкенда (без них все
маршруты подключения отвечают `503 platform_misconfigured`, `details.feature: "pos"`; тот же ответ без годного
`PAYMENT_CONFIG_KEY`, а включение ещё и без `PUBLIC_API_URL`); `GET /integrations/iiko` в этом случае отвечает
`available: false`, и дашборд не показывает форму ключа. Адрес iiko: `IIKO_API_BASE_URL`, в production только
`https://` на официальном хосте iiko из списка `IIKO_OFFICIAL_API_HOSTS` (`src/infra/iiko/iiko-api-url.ts`, сейчас
`api-ru.iiko.services`). Ресторан вводит только свой ключ API из iikoWeb; ключ хранится зашифрованным
(`PAYMENT_CONFIG_KEY`, как ключи оплаты) и не возвращается. Маркер iiko (1 час, без refresh) бэкенд получает сам и
держит в памяти процесса.

### Маршруты (только владелец, право `venue`; оператору `403`)

Заведение берётся из токена. Ни ключ, ни адрес вебхука в ответы не попадают.

| Запрос | Ответ |
|---|---|
| `GET /integrations/iiko` | `200` статус (ниже); без интеграции и после отключения `connected: false`, `status: null`, `steps: null` |
| `PUT /integrations/iiko/key { apiKey }` | `200` статус + `organizations: [{ id, name }]`. Ключ проверяется получением маркера; при одной организации она выбирается сразу. Повторный ввод заменяет ключ; у `needs_reconnect` рабочий ключ возвращает `active` и снимает тревогу `key_revoked`; после отключения шаги начинаются заново (`draft`) |
| `GET /integrations/iiko/organizations` | `200 { organizations }` |
| `PUT /integrations/iiko/organization { externalOrgId }` | `200` статус; способ адреса организации читается сразу (`addressFormat`). Смена организации сбрасывает связи; у включённой интеграции смена запрещена (`pos_links_invalid`, поле `externalOrgId`, `disconnect_first`). Организация iiko, уже подключённая у другого заведения (интеграция не `disconnected`), отвечает `422 pos_links_invalid`, поле `externalOrgId`, код `organization_in_use` (частичный уникальный индекс, гонка двух запросов даёт тот же ответ) |
| `GET /integrations/iiko/dictionaries` | `200 { terminalGroups: [{ id, name, isAlive }], paymentTypes: [{ id, name, kind }], externalMenus: [{ id, name }], priceCategories: [{ id, name }], serviceItems: [{ itemId, name, sizes: [{ id, name }], openPrice }] }`. Пустой `externalMenus`: в iiko нет внешнего меню, дашборд показывает инструкцию по настройке. `serviceItems` (кандидаты для «Доставки») пусты, пока не выбрано внешнее меню |
| `PUT /integrations/iiko/links` | `200` статус. Тело: `{ externalMenuId, priceCategoryId?, branches: [{ branchId, terminalGroupId, priceCategoryId? }], payments: [{ method: cash \| card \| online, paymentTypeId }], deliveryItem?: { itemId, sizeId? } }`; заменяет все связи |
| `POST /integrations/iiko/menu/preview` | `200 { pairs: [{ productId, productTitle, itemId, itemName, byName }], newItems: [{ itemId, name }], unmatched: [{ productId, title }] }` |
| `POST /integrations/iiko/checks` | `200` статус с новыми `checks` |
| `POST /integrations/iiko/enable { matches?: [{ productId, itemId \| null }] }` | `200` статус (`active`) |
| `POST /integrations/iiko/menu/import` | `202 { queued }` («Обновить меню»; итог в `menuImportedAt` / `menuImportError`) |
| `POST /integrations/iiko/menu/rematch { matches?: [{ productId, itemId \| null }] }` | `200` статус. «Сопоставить заново»: импорт в запросе с сопоставлением блюд без связи, как при включении (пары владельца, затем точное название, остальные скрываются), затем стоп-лист. Не включена: `409 pos_setup_incomplete`; чужой `productId` → `404` |
| `PUT /integrations/iiko/couriers { mode: xmenu \| iiko }` | `200` статус |
| `DELETE /integrations/iiko` | `200 { connected: false, unfinishedOrders }`. Ждёт идущий импорт меню или обновление стоп-листа до 10 с, дольше: `409 pos_busy` (ничего не меняется, повторить позже) |

Статус: `{ available, connected, status: draft | active | needs_reconnect, alert: { code: menu_import_failed |
key_revoked, at } | null, steps: { key, organization, branches, payments, menu: done | todo }, externalOrgId,
addressFormat: city | legacy | international | int_no_postcode | unknown, courierMode, externalMenuId,
priceCategoryId, deliveryItem: { itemId, sizeId } | null, branches: [{ branchId, terminalGroupId }],
payments: [{ method, paymentTypeId, paymentTypeKind }], checks: [{ key, status, branchId?, code? }], checkedAt,
menuImportedAt, menuImportError, stopListUpdatedAt, enabledAt }`.

- **Шаги.** `organization`: выбрана организация и прочитан способ адреса. `branches`: хотя бы один филиал связан с
  группой терминалов (филиал без связи заказы в iiko отправлять не будет). `payments`: связан `cash` (самовывоз за
  наличные есть всегда), `online`, если заведение включило его для доставки, и выбрана позиция «Доставка».
  `menu`: выбрано внешнее меню.
- **Проверки** (`checks`): `key_access` (у ключа есть доступ к организации), `delivery_module` (модуль доставки:
  метод доставки iiko не отвечает `402`), `terminal_alive` на каждый связанный филиал (касса на связи). `status`:
  `ok` | `fail` | `unknown` (iiko не ответил); `code` у упавшей: `pos_module_missing`, `pos_access_denied`,
  `pos_access_blocked`, `pos_key_invalid`, `pos_unavailable`.
- **Связи.** Ценовая категория одна на заведение (`priceCategoryId`): в ней импортируются цены меню, и она же уходит
  в каждый заказ (`priceCategoryId` в `deliveries/create`), поэтому iiko не получает заказ с ценами другой категории.
  `branches[].priceCategoryId` принимается только пустым или равным общей (не сохраняется), другая категория:
  `price_category_differs`. Id, которых нет в справочниках iiko: `unknown_price_category`,
  `unknown_terminal_group`, `unknown_payment_type`, `unknown_item`, `unknown_size` (у позиции с размерами размер
  обязателен), `duplicate`; чужой филиал `404`; внешнего меню больше нет: `422 pos_external_menu_missing`. У включённой
  интеграции смена меню, категории или позиции «Доставка» ставит импорт.
- **Включение.** Все шаги `done` и все проверки `ok`, иначе `409 pos_setup_incomplete` с `details.missing`
  (`step:<шаг>`, `check:<проверка>`, `check:terminal_alive:<branchId>`). Затем импорт меню с подтверждёнными парами
  (не указанные блюда сопоставляются по точному названию; чужой `productId` → `404`), настройка вебхука в iiko
  (новый секрет), стоп-лист и импорт по расписанию. Сбой импорта или настройки вебхука оставляет `draft`.
- **Режим курьеров** меняется только без незавершённых заказов доставки, иначе `409 pos_courier_mode_locked`. В
  режиме `iiko` курьерские функции Xmenu закрыты (раздел «Передача заказа в iiko», «Курьеры»).
- **Отключение** под блокировкой интеграции (импорт меню, стоп-лист и отключение одного заведения идут по очереди,
  advisory lock в транзакции): связи, связи меню (блюда остаются обычными блюдами Xmenu и снова редактируются),
  стоп-лист и ключ удаляются, интеграция помечается отключённой (`disconnected` в БД, в ответах `connected: false`).
  История передачи заказов (`pos_order`: номер iiko, «внесён вручную», причина отказа) сохраняется. Затем снимается
  вебхук в iiko (сбой только в лог) и расписания. `unfinishedOrders`: заказы уже в iiko (`sending`, `sent`), которые
  ещё не завершены; их статусы из iiko больше не придут, дашборд предупреждает. Заказы в очереди передачи после
  отключения не отправляются.
- **Тревоги владельцу** (`alert`): `menu_import_failed` (импорт включённой интеграции не удался, причина в
  `menuImportError`; снимается успешным импортом) и `key_revoked` (iiko не выдаёт маркер по ключу при импорте или при
  отправке заказа; `status: needs_reconnect`, при отправке ещё красная проверка `key_access`; снимается новым ключом).
  Одна тревога на эпизод: баннер в дашборде и одно сообщение в чаты филиалов заведения. Приём заказов это не
  останавливает. Отличить отзыв ключа от отказа приложения платформы можно только догадкой (ниже), поэтому текст
  владельцу называет обе причины, а каждый переход заведения в `needs_reconnect` дублируется в лог и ops-чат платформы
  (с id заведения, без ограничения частоты).
- **Отказ приложения платформы.** Если iiko отклоняет `IIKO_APP_ID`/`IIKO_CLIENT_SECRET` (текст ответа называет
  приложение, или за 10 минут отклонены ключи двух и более заведений и процесс API за это время не получил ни одного
  маркера), это `platform_misconfigured` (`feature: pos`):
  заведения не переводятся в `needs_reconnect` (уже переведённые за эти 10 минут возвращаются в `active`), тревога в
  лог и ops-чат платформы (не чаще раза в час); заказы повторяются как при недоступности iiko.
- **Отправка заказа** с ответом `402`, `403` или `423` делает красной проверку `delivery_module` или `key_access`
  (`code` как у заказа).

### Меню из iiko

Источник только внешнее меню iiko (`/api/menu/v3/by_id`) с ценовой категорией связей; служебная позиция «Доставка»
в меню гостя не попадает. Импорт по кнопке, при включении, при смене меню в связях, сразу после отказа iiko по цене
позиции заказа (`pos_rejected_price`) и страховочный раз в сутки ночью (04:00 по Ташкенту): события об изменении меню
у iiko нет. Ночной импорт сверяет хеш внешнего меню с последним импортированным целиком и при совпадении ничего не
пишет, фото не качает и страницы гостя не сбрасывает (меняется только `menuImportedAt`). Всё загружается и
сопоставляется до записи, запись одной транзакцией: сбой (`menuImportError` = код ошибки) оставляет прошлое меню.

- Группы iiko → категории, позиции → блюда, группы модификаторов → группы допов (минимум и максимум из iiko,
  обязательность при минимуме больше нуля). Позиция с несколькими размерами получает обязательную группу «Размер»
  (один выбор): цена блюда = самый дешёвый размер, у вариантов надбавка до цены размера.
- Каждая строка меню связана с позицией iiko по её id (`pos_menu_link`): повторный импорт обновляет связанное, дублей
  нет. Только при включении и по «Сопоставить заново» блюда и категории без связи сопоставляются по точному названию
  на языке iiko (язык заведения по умолчанию на момент импорта) или по парам владельца, блюда без пары скрываются
  (`is_active: false`), не удаляются. Обычный импорт (расписание, кнопка) строки без связи не трогает: обновляет
  связанные, создаёт новые позиции iiko и скрывает связанные, пропавшие из iiko.
- Пока iiko подключён (`active`, `needs_reconnect`), меню приходит из iiko: создание блюда, категории или группы
  допов в Xmenu → `409 pos_menu_locked`. До включения и после отключения меню снова ведёт владелец.
- Позиция пропала из внешнего меню или скрыта в iiko: блюдо (категория) не показывается и не заказывается, история
  заказов сохраняется.
- Фото копируется в хранилище Xmenu (не ссылка на iiko), один файл на одинаковое содержимое; та же ссылка не
  скачивается повторно; фото, загруженное владельцем, важнее фото iiko. Неудачное фото пропускается.
- Адрес фото приходит из меню заведения, поэтому не доверяется: https в production, хост из `IIKO_IMAGE_HOSTS` (если
  список задан), только публичные IP (не приватные, не loopback, не link-local и метаданные облака, не CGNAT, не
  multicast, не диапазоны документации, тестов и особого назначения, не IPv6-формы с вшитым IPv4: NAT64 `64:ff9b::/96`,
  6to4 `2002::/16`, `::a.b.c.d`; IPv4 внутри `::ffff:` проверяется как IPv4): IP-адрес в ссылке проверяется до запроса, имя после DNS (все
  адреса ответа, соединение идёт на проверенный). Редиректы до 3, каждый проверяется заново. Вне production фото с
  того же адреса, что `IIKO_API_BASE_URL` (фейк iiko тестов на loopback), проверку IP пропускают; в production нет.
- Имя изменилось в iiko: перевод на языке iiko перезаписывается, остальные переводы получают `stale: true` («перевод
  устарел»); сохранение перевода владельцем снимает `stale`.

Ответы владельца по меню: у блюд и категорий поле `pos` (`null` у обычной строки, `{ managed: true, hiddenInPos }`
у строки из iiko); переводы несут `stale` (`GET /product/:id`, `GET /category/:id`, `translation.stale` в
`GET /category`, `translation_stale` в `GET /product`). Только для чтения у строк из iiko: имя на языке iiko, цена,
вес и КБЖУ, категория блюда, группы допов и варианты (создание, правка, удаление), удаление блюда и категории:
`409 pos_managed_field`, `fields[]` с кодом `pos_managed`. Редактируются: переводы на другие языки, описания, фото,
порядок, скрытие.

### Стоп-лист

Вебхук `StopListUpdate` (только сигнал) ставит запрос стоп-листа `/api/1/stop_lists` (с `returnSize: true`) по группам
терминалов связанных филиалов; без вебхука стоп-лист обновляется вместе с меню, постоянного опроса нет. Позиция с
остатком больше нуля в стоп-листе не считается остановленной. Запись с размером останавливает этот размер (вариант
группы «Размер»); блюдо целиком останавливается записью без размера или когда остановлены все его размеры.

- `GET /menu` (публичный): блюдо из стоп-листа остаётся в меню с `unavailable: true` (его нельзя заказать; без кассы
  всегда `false`); остановленный размер: `unavailable: true` у его варианта (`optionGroups[].options[]`), блюдо
  заказывается в других размерах. Без `branchId` отмечается только остановленное во всех связанных филиалах;
  `GET /menu?branchId=<uuid>` отмечает остановленное в этом филиале (неверный UUID → `400`).
- `POST /orders` после выбора филиала проверяет его стоп-лист: `409 item_unavailable`,
  `details.items: [{ index, itemId, reason: "stop_list" }]` (позиция с остановленным блюдом или с выбранным
  остановленным размером); блюдо, пропавшее в iiko: `reason: "not_available"`.
- Стоп-лист и импорт меню ставят ревалидацию QR и сайта доставки (`route: "menu"`).

### Вебхук iiko

`POST /pos/iiko/:integrationId/webhook` (публичный, без общего лимита публичных POST). Адрес на id интеграции, не на
slug; ставится в iiko при включении (`/api/1/webhooks/update_settings`, фильтры: стоп-лист, статусы и ошибки
заказов доставки) со случайным `authToken`, в БД только его sha256. Заголовок `Authorization` (допускается префикс
`Bearer `) сравнивается за постоянное время; неизвестный id и неверный секрет дают одинаковый `401 unauthorized`.
Тело: массив событий; событие другой организации iiko пропускается; повторно доставленное событие учитывается один
раз (ключ события в Redis на 24 часа). Ответ `200 { ok: true }` сразу после проверки секрета и постановки событий в
очередь, без вызовов iiko и Telegram (iiko блокирует медленные вебхуки): `StopListUpdate` ставит обновление
стоп-листа, события заказов доставки (`DeliveryOrderUpdate`, `DeliveryOrderError`) ставят задание `event` очереди
`pos-orders` (5 попыток, пауза от 5 с вдвое), которое двигает заказ (раздел «Передача заказа в iiko»). Сбой очереди →
`503 unavailable`, iiko повторит, событие учтётся при повторе. Без очередей (`ORDER_QUEUES=off`) событие заказа
обрабатывается в запросе.

### Передача заказа в iiko

Принятый заказ (доставка и самовывоз) филиала, связанного с включённой интеграцией (`active` или `needs_reconnect`),
уходит в iiko; филиал без связи заказы не отправляет. Принятие создаёт запись передачи в той же транзакции,
отправляет фоновая очередь `pos-orders` (без очередей, `ORDER_QUEUES=off`, заказ остаётся `queued`). Сбой iiko заказ
в Xmenu не меняет: он остаётся принятым.

- **Что уходит** (`/api/1/deliveries/create`): `order.id` = id заказа Xmenu (повтор с тем же id не создаёт дубль),
  `externalNumber` = номер заказа, группа терминалов филиала, тип `DeliveryByCourier` или `DeliveryByClient`,
  позиции внешнего меню по связям с ценами заказа (размер входит в цену позиции, допы идут модификаторами), позиция
  «Доставка» с ценой доставки при стоимости больше нуля, одна оплата на сумму заказа по связи способа (Click и Payme
  = `online`, оплаченная онлайн помечена `isProcessedExternally`), `transportToFrontTimeout` 8 с и проверка
  стоп-листа, `priceCategoryId` заведения (без него поле не передаётся). Данные гостя: имя (без имени
  `Xmenu #<номер>`), телефон, комментарий, адрес. Адрес по способу организации: `city` строкой с координатами,
  подъездом, этажом и квартирой; остальные (`legacy`, `international`, `int_no_postcode`, `unknown`) адресом iiko
  `legacy` с улицей из справочника iiko. Улица и дом сначала сопоставляются со строкой адреса гостя (части через
  запятую: точное название, затем без слов «улица», «ул.», «ko'chasi» и т. п., регистра, `ё` и апострофов; одна улица и
  номер дома рядом; одноимённые улицы разных городов различаются по городу в адресе), запись `iiko:street:auto`; не
  вышло: улицу выбирает оператор (`needs_street`). Справочник городов и улиц организации кэшируется на сутки.
- **Итог**: ответ создания или вебхук (`DeliveryOrderUpdate` с созданным заказом, `DeliveryOrderError` с причиной);
  если вебхука нет, через минуту один вопрос `/api/1/commands/status` (команда ещё идёт = касса не взяла заказ, повтор).
  Создан: сразу `/api/1/deliveries/confirm`, состояние `sent`, номер iiko. Заказ подтверждается один раз: статус
  `Unconfirmed` из вебхука после этого `confirm` не повторяет (повторяет, только если подтверждение не удалось).
- **Повторы**: нет ответа, `5xx`, `429`, касса не взяла заказ за `transportToFrontTimeout`, команда не завершилась:
  ещё попытка с тем же `order.id` через 1, 2, 3 и 4 минуты (5 попыток за 10 минут), затем `failed`. Отказ iiko
  (стоп-лист, цена позиции, данные), `402`, `403`, `423`, `401` и отсутствие связей повторов не получают: сразу
  `failed`.
- **Тревога** в чат филиала ответом на карточку заказа (платформенный бот), по одной на состояние: первая неудача
  («повторяем»), `failed` с причиной, `needs_street`, «передан» после тревоги, отмена в iiko, противоречие статусов,
  iiko не принял «Доставлен», отмена в Xmenu заказа, который уже в iiko («отмените в iiko вручную»: изменение заказа
  после отправки в MVP не входит). В дашборде: блок `pos` заказа и `reminders` списка.

Блок `pos` в заказе панели (`GET /order`, `GET /order/:id`, ответы действий; `null` без iiko): `{ state, error,
posNumber, posStatus, courierName, attempts, sentAt, manualAt, deliveredPush }`. `deliveredPush` (курьеры Xmenu):
`none | pending | on_way_sent | on_way | delivered_sent | done | failed`; `*_sent` = команда шага ушла в iiko и ждёт
итога, `failed` = «статус в iiko не обновлён».

| `state` | Что значит |
|---|---|
| `queued` | ждёт попытки (первой или следующей) |
| `sending` | iiko создаёт заказ |
| `sent` | заказ в iiko (`posNumber`; `posStatus` — последний учтённый статус iiko) |
| `failed` | не передан: «Повторить» или «Внесён вручную» |
| `needs_street` | оператор выбирает улицу из справочника iiko |
| `manual` | оператор внёс заказ в iiko сам |

Причины (`error`): `pos_unavailable` (iiko не ответил), `pos_not_taken` (касса не взяла заказ),
`pos_rejected_stop_list`, `pos_rejected_price` (касса не приняла цену, например «Доставки»), `pos_rejected_data`,
`pos_key_invalid`, `pos_module_missing`, `pos_access_denied`, `pos_access_blocked`, `unmapped_branch`,
`unmapped_item` (позиции нет во внешнем меню), `unmapped_payment`, `unmapped_delivery_item`. Коды отказов iiko
сопоставляются по смыслу (названия из справочника iiko) и сверяются на живом iiko перед пилотом.

`GET /order` принимает `posState=failed,needs_street`; `reminders` несут `posFailed` (незавершённые заказы в `failed`
или `needs_street` у подключённой интеграции), `posReconnect` (iiko не принимает ключ) и `posCouriers` (курьеры в iiko).

Действия оператора (право `orders`; заказ другого заведения `404`, заказ без iiko `404 pos_not_connected`, не то
состояние `409 pos_order_state_conflict`):

| Запрос | Ответ |
|---|---|
| `POST /order/:id/pos/retry` | `200` блок `pos`. Только `failed` у незавершённого заказа: новый круг из 5 попыток |
| `POST /order/:id/pos/manual { posNumber? }` | `200` блок `pos` (`manual`). Из `failed`, `needs_street` или `queued`; номер iiko необязателен |
| `GET /order/:id/pos/streets?q=` | `200 { items: [{ id, name, city }] }` (до 20, поиск по справочнику из кэша на сутки без учёта регистра, `ё` и апострофов). Только `needs_street`; сбой iiko: код `pos_*` |
| `PUT /order/:id/pos/street { streetId, house }` | `200` блок `pos` (`queued`). Из `needs_street` или `failed` у незавершённого заказа; заказ уходит снова |

Действия пишутся в историю заказа (`actor: restaurant`, `note`: `iiko:retry_by_staff`, `iiko:manual`,
`iiko:street`), шаги передачи тоже (`actor: pos`, `from = to`): `iiko:sent`, `iiko:retry:<причина>`,
`iiko:failed:<причина>`.

**Статусы iiko → Xmenu** приходят вебхуком. Опроса по расписанию нет: если о переданном незавершённом заказе iiko
молчит 15 минут (с отправки или с последнего события о нём), бэкенд один раз спрашивает его статус
(`/api/1/deliveries/by_id`); ничего нового: ещё один и последний вопрос через час. Статус, которого не было в вебхуках,
применяется, в чат филиала уходит одна тревога «iiko не присылает статусы», и заказ проверяется дальше так же.
Исполнитель `pos`, `note: iiko:<статус>`; статус только вперёд, одно событие учитывается один раз.

| Статус iiko | В Xmenu |
|---|---|
| `Unconfirmed` | без изменения, `deliveries/confirm` |
| `WaitCooking`, `ReadyForCooking`, `CookingStarted`, `Waiting` | без изменения, запись в историю |
| `CookingCompleted` | `ready` (самовывоз через `preparing`) |
| `OnWay` | `on_the_way`, только курьеры iiko |
| `Delivered` | `completed`, только курьеры iiko |
| `Closed` | `completed`, если ещё не там: курьеры iiko и самовывоз; при курьерах Xmenu только запись |
| `Cancelled` | `cancelled`, `cancelReason: pos_cancelled`, тревога; оплаченный онлайн возвращается, как при любой отмене |

Пропущенные шаги проходятся по порядку (`OnWay` у `accepted` → `ready`, `on_the_way`). Статус ниже последнего
учтённого или противоречащий заказу (прогресс у отменённого, `Cancelled` у выполненного) пишется в историю
(`iiko:<статус>:conflict`) и поднимает тревогу; статус не меняется.

**Курьеры.** Курьеры Xmenu: после «Доставил» бэкенд читает текущий статус заказа в iiko (`deliveries/by_id`, при сбое
последний учтённый) и шлёт только допустимые соседние шаги (`update_order_delivery_status` переключает лишь между
`Waiting`, `OnWay`, `Delivered`): из `Waiting` `OnWay`, затем `Delivered`; из `OnWay` только `Delivered`; `Delivered`
и `Closed`: ничего. Из других статусов (готовка, не подтверждён, отменён, неизвестен) ничего не шлётся:
`deliveredPush: failed`, запись `iiko:delivered_push:blocked:<статус>` и одна тревога оператору, без повторов вслепую.
Шаги по одному: команда шага уходит, итог даёт вебхук с новым статусом или, если его нет, один вопрос
`commands/status` через минуту. Отказ iiko на шаге (или команда так и не завершилась): запись `iiko:<статус>:failed` и
тревога. Статус Xmenu не меняется; закрытие заказа остаётся кассе. Курьеры iiko: статусы и имя курьера из iiko (гость видит имя в
`courier` на «В пути», оператор в `pos.courierName`); курьерские функции Xmenu отвечают `409 pos_couriers_managed`:
`/couriers*`, `/shifts*`, `PUT|DELETE /order/:id/courier`, `POST /order/:id/external`,
`POST /order/:id/external-payment`, `GET /external-services`, `GET /reports/couriers`.

**Цены.** У заведения с включённой интеграцией `POST /orders` требует `expectedTotal` (`400 validation_error`, поле
`expectedTotal`, код `required`): цены меняются с каждым импортом, и гость подтверждает сумму, которую видел; другая
сумма даёт `409 price_changed` с новыми ценами.

## Доступ к данным админки

Сотрудник (владелец или оператор) видит только своё заведение, а что в нём можно, решает роль (раздел «Сотрудники и
права»). Любой id чужой организации (в пути или в теле: `category_id`,
`product_id`, `additional_product_group_id`, id переводов, `organizationId`...) отвечает `404`, как несуществующий.

- `/user/:id`: только свой id. Пароль меняется через `POST /auth/password/change` (8–72 символа). `DELETE /user/:id`
  (step-up `account_deleted`) владельцу заведения отвечает `409 owner_has_organization`: сначала удаляется заведение
  (`DELETE /organization/:id`), аккаунт уходит вместе с ним.
- `/organization/:id` (GET, PUT, DELETE) и `/organization/:id/settings`: только своя. `PUT` и `DELETE` сбрасывают
  кэш заведения (имя, slug) в своём процессе.
- `name` (регистрация, создание и `PUT /organization/:id`): после обрезки пробелов 2–100 символов, иначе
  `400 validation_error` с полем `name`. Ранее сохранённые пустые названия читаются без ошибок (чеклист: `venue_name` = `todo`).
- Slug меняется только `PUT /organization/:id/slug` `{ "slug" }` (step-up `slug_changed`) → `200 { slug }`; тот же slug
  ничего не меняет. `PUT /organization/:id` поле `slug` не принимает (`400 validation_error`, неизвестное поле). После
  смены ревалидируются страницы старого и нового адреса, кнопка меню бота перенастраивается.
- `slug` в `PUT /organization/:id/slug` и `POST /organization/check-slug`: 3–63 символа `a-z`, `0-9` и одиночные
  дефисы между словами, не похож на UUID и не из зарезервированных имён (`www`, `api`, `app`, `qr`, `order`,
  `dashboard`, `admin`, `staging` и др.: slug становится поддоменом `{slug}.xmenu.uz`); иначе `400 invalid_slug` (`check-slug`) или `400 validation_error` с полем `slug` (смена). Занят другим заведением → `409 slug_taken`.
- `/category/for-select/:organizationId`: только свой id. В `POST /category` (`organization_id`) и
  `PATCH /category/index` (`organizationId`) эти поля необязательны и должны совпадать со своей организацией.
- Границы данных меню (`product/dto/menu-limits.ts`), нарушение → `400 validation_error` с полем: цены блюд и допов
  целые 0…100 000 000; переводы блюд, допов и категорий поэлементно: `lang` из `ru`, `uz`, `en`, название непустое до
  120 символов, описание до 2000, в списке не больше 3 элементов, неизвестное поле внутри перевода → 400 (например
  `translations[0].lang`). В переводах категорий `id` и `stale` принимаются и не читаются (перевод ищется по `lang`).
- `PATCH /category/:id/activate` и `PATCH /product/:id/activate`: тело ровно `{ "is_active": true | false }`;
  строка, объект или лишнее поле → `400 validation_error` (раньше доходило до базы и давало `500`).
- `POST /additional-product/group`: `product_id` необязателен (группа создаётся до блюда и привязывается через
  `additional_product_group_ids` в `POST /product`); группа принадлежит организации, которая её создала.

Удалены: `GET /user`, `POST /user`, `GET /organization`.

## Загрузка файлов, перевод, заявки, фильтр блюд

- Загрузки изображений (отдельного маршрута `POST /file/upload` нет: он создавал файл без владельца, который никто не чистил). Принимаются JPEG, PNG, GIF, WebP;
  тип определяется по содержимому, а не по имени и MIME. SVG и всё остальное: `400`. Размер ограничен `UPLOAD_MAX_BYTES`
  (по умолчанию 5 МБ): больше → `413`. Файл пишется на диск под случайным именем с расширением по типу и только после
  проверок. Те же правила действуют для логотипа и баннера (`PUT /organization/:id`), фото блюд (`POST/PATCH /product…`)
  и аватара (`PUT /user/:id`). На запрос: файлов не больше, чем у маршрута (1, логотип и баннер 2, фото блюда 10),
  текстовых полей до 20, поле до 64 КБ; сверх этого `400 bad_request` (размер файла `413 payload_too_large`).
- Картинка приходит только частью multipart с файлом (`avatar` в `PUT /user/:id`, `logo` и `banner` в
  `PUT /organization/:id`, `images` в `PATCH /product/:id/images`). Одноимённое текстовое поле или ключ в JSON (в том
  числе вложенный объект вроде `avatar[update][path]`) не принимается: `400 validation_error`, `fields[].code =
  unknown_field`. Путь файла на диске клиент не задаёт никогда; удаляется с диска только файл внутри каталога загрузок
  (аудит B-01, `audit/FIX-B01.md`).
- Файлы отдаются с `X-Content-Type-Options: nosniff`; всё, что не изображение, отдаётся как `attachment` с
  `Content-Security-Policy: sandbox`. Несуществующий файл: обычный `404` без пути на диске.
- `POST /translation`: только с токеном владельца. Лимит на пользователя: `TRANSLATION_RATE_LIMIT` запросов за
  `TRANSLATION_RATE_WINDOW_SECONDS` (по умолчанию 30 за 600 с) и отдельный лимит на IP клиента (все владельцы за ним):
  `TRANSLATION_IP_RATE_LIMIT` за `TRANSLATION_IP_RATE_WINDOW_SECONDS` (60 за 600 с); сверх любого лимита `429` с
  `code: rate_limited` и `retryAfter`. Суточные потолки (сутки по Ташкенту): `TRANSLATION_DAILY_LIMIT_TENANT` на
  заведение (200) и `TRANSLATION_DAILY_LIMIT_PLATFORM` на платформу (2000), на 80% одна тревога в ops-чат за сутки,
  сверх потолка `429 translation_limit` с `retryAfter` до полуночи по Ташкенту и ещё одна тревога. Неизвестный
  `promptName` → `400 validation_error` (поле `promptName`, код `unknown_prompt`), запрос к модели не уходит и потолок не
  тратится; ответ модели ограничен 1500 токенами.
  `text` до `TRANSLATION_MAX_TEXT` символов (2000), `promptName` до 100: иначе `400`. Сбой модели:
  `502 translation_failed`. Без `OPENAI_API_KEY` бэкенд стартует, а перевод отвечает `503 platform_misconfigured` (`feature: translation`).
- `GET /application`: только платформенные администраторы (`PLATFORM_ADMIN_USER_IDS`, пусто = никто): остальным `403`.
  `POST /application` остаётся публичным и отвечает только `{ id }`. Тело: `from` (`web` или `admin`) обязателен, иначе
  `400 validation_error` с полем `from` (раньше пустое тело давало `500`); `fullName` до 120 символов, `phone` до 32,
  `plan` до 64, `description` до 2000; лишние поля `400`. Не больше `APPLICATION_RATE_LIMIT` **запросов** с одного IP за
  `APPLICATION_RATE_WINDOW_SECONDS` (5 в час), дальше `429 rate_limited`; считаются и запросы, отклонённые валидацией
  (`400`): лимит стоит в guard до проверки тела, так поток мусора тоже ограничен. Заявка сохраняется всегда; уведомление в
  Telegram best-effort (сбой пишется в лог без токена, ответ `201`; без `OTP_BOT`/`XMENU_CHAT_ID` внешних вызовов нет),
  текст уходит без Markdown. Схемы `400` и `429` в OpenAPI (`ErrorResponseDto`).
- `GET /product?is_active=true|false`: фильтр по статусу блюда (параметр называется `is_active`). Другое значение: `400`,
  без параметра фильтра нет.
- Ревалидация QR и сайта доставки: формат тела и ключи заданий в `docs/REVALIDATE.md`.

## Публичные ответы (без токена)

Публичные эндпоинты отдают только явный список полей (маппер или DTO), а не строки БД.

| Эндпоинт | Раньше отдавал лишнее | Теперь |
|---|---|---|
| `GET /organization/return-slug/:id` | slug любого заведения, в том числе неактивного, по UUID или числовому `int_id` | slug (текстом) только активного заведения и только по UUID, иначе 404 |
| `POST /application` | созданную строку заявки целиком | `{ id }` |
| `POST /auth/login`, `POST /auth/check-code` | `user` без пароля, но со всеми колонками организации (`owner_id`, `order_seq`, `int_id`, пути файлов) | `user` по списку полей (см. «Авторизация владельцев») |

`GET /organization/slug/:slug` (прежнее публичное QR-меню) удалён: QR берёт заведение через `GET /tenant/by-slug/:slug`, `GET /tenant/config` и `GET /menu`; путь отвечает `404`.

`GET /tenant/by-host/:host` (новый) отдаёт по списку полей `{ id, slug, name, primaryDomain }`.

`GET /delivery/quote` отдаёт DTO `DeliveryQuoteDto`: id филиала и зоны, без названий и адреса филиала.

`GET /delivery/area` (новый) отдаёт DTO `PublicDeliveryAreaDto`: только кольца частей и подпись OSM, без цен и кодов
областей.

Уже были на мапперах и не менялись: `GET /tenant/by-slug/:slug`, `GET /tenant/config`, `GET /menu`, `GET /branches`,
`GET /checkout-config`, `/orders*`, `/auth/customer/*`. Вебхуки Click, Payme и Telegram отвечают в формате
провайдера.

## Лимиты публичных POST

Глобальный `PublicRateLimitGuard` (`src/infra/http/public-rate-limit.ts`) считает POST-запросы к маршрутам с `@Public()`
по IP клиента (Redis): `PUBLIC_POST_RATE_LIMIT` за `PUBLIC_POST_RATE_WINDOW_SECONDS` (120 за 60 с; мобильные операторы
делят IP, поэтому лимит щедрый). Сверх лимита: `429`, `{ "code": "rate_limited", "retryAfter": <секунды> }` и заголовок
`Retry-After`. Формат одинаков для владельцев и клиентов. Жёстче: `POST /application` (5 в час), `POST /translation`
(по IP 60 за 600 с, сверх лимита на владельца), `POST /csp-report` (60 за 60 с). Эндпоинты со своими лимитами (OTP, вход владельцев) продолжают
считаться по ним, общий лимит стоит над ними.

Публичные POST (метка `@Public()`, считаются):
- владельцы: `/auth/login`, `/auth/register`, `/auth/check-code`, `/auth/resend-code`, `/auth/refresh`, `/auth/logout`;
- клиенты: `/auth/customer/otp/request`, `otp/verify`, `telegram/start`, `telegram/status`, `register`, `refresh`,
  `logout`, `login`;
- прочее: `/application`, `/csp-report` (сверх общего 60 в минуту на IP). `POST /organization/check-slug` не публичный: нужен токен владельца (без него `401`), общий лимит его не считает;
- с токеном клиента (`@Public()` только чтобы обойти токен владельца): `POST /orders`, `/orders/:id/cancel`,
  `/orders/:id/payment/retry`, `POST /customers/me/addresses`, `…/:id/default`.

Не считаются (вебхуки провайдеров приходят с их адресов): `POST /payments/click/:tenantId/prepare|complete`,
`POST /payments/payme/:tenantId`, `POST /telegram/bot/:botKey/webhook`, `POST /telegram/orders/webhook`,
`POST /sms/devsms/:secret`. Они защищены подписью или секретом. Общего лимита на остальные POST владельца нет: они требуют токен.

## Служебные маршруты: здоровье и TLS

Для среды запуска и прокси, не для фронтов: без токена, `Cache-Control: no-store`, общий лимит POST их не касается.

| Маршрут | Ответ |
|---|---|
| `GET /health` | `200 { "status": "ok" }`: процесс отвечает; в базу и Redis не ходит (проверка живости, `HEALTHCHECK` образа) |
| `GET /health/ready` | `200 { "status": "ok", "checks": { "database": "up", "redis": "up" } }`; если база или Redis не ответили за 2 с, `503` с тем же телом (`"status": "unavailable"`, упавшая зависимость `"down"`), причина только в логе |
| `POST /sms/devsms/:secret` | отчёт devsms.uz о доставке SMS (`callback_url` каждой SMS при https `PUBLIC_API_URL`). Секрет в пути (`DEVSMS_WEBHOOK_SECRET`) сравнивается за константное время; неверный или незаданный → `404 not_found`. Подпись DevSMS не проверяется, тело не считается правдой: из него берётся только `sms_id`, статус бэкенд читает сам (`GET /api/sms/status` провайдера) и пишет в `sms_message`. После секрета ответ всегда `200 { "ok": true }` (неизвестный id, повтор, сбой чтения: строка в лог без телефона). Код: `sms/sms-webhook.controller.ts`, `sms/sms-delivery-report.service.ts`. В OpenAPI его нет |
| `GET /internal/tls/allow?domain=<host>` | вопрос Caddy перед выпуском сертификата (on-demand TLS, `ask`): `200` без тела, если хост принадлежит активному заведению (`{slug}.PLATFORM_DOMAIN` или подтверждённый свой домен, то же правило, что у `GET /tenant/by-host`), иначе `404` без тела. В OpenAPI его нет |

`/internal/tls/allow` отвечает только запросу изнутри сети сервера: адрес TCP-собеседника (не `X-Forwarded-For`)
loopback или частный, и в запросе нет заголовков обратного прокси (`Forwarded`, `X-Forwarded-For`, `-Host`, `-Proto`,
`X-Real-IP`; Caddy при `reverse_proxy` ставит их всегда, а запрос `ask` идёт напрямую без них). Запрос через
публичный Caddy получает тот же пустой `404`, что и неизвестный хост. Код: `tenant/internal-tls.controller.ts`,
`infra/http/internal-request.ts`. В Caddyfile дополнительно закрыт путь (`respond /internal/* 404` на `api.xmenu.uz`),
пример в `CLAUDE.md`, «Продакшен». Ответ раскрывает лишь то, есть ли у хоста заведение, что и так отдаёт публичный
`GET /tenant/by-host`, поэтому условие пересмотра CORS («эндпоинт, полагающийся на сетевое положение») он не задевает.

### Отчёты CSP

`POST /csp-report`: приёмник отчётов браузеров о нарушениях Content-Security-Policy (`report-uri` и `report-to` в
политиках дашборда, QR-меню и сайта доставки). Без токена, `Cache-Control: no-store`, ответ всегда `204` без тела.
- `Content-Type`: `application/csp-report` (старый формат `{ "csp-report": { … } }`), `application/reports+json`
  (Reporting API, массив `{ type: "csp-violation", body: { … } }`, отчёты других типов пропускаются) или
  `application/json` (любой из двух форматов). Другой тип: `415 unsupported_media_type`.
- Тело до 16 КБ, больше: `413 payload_too_large`. Битый JSON или чужая форма: `204`, в лог ничего не пишется.
- Лимит: 60 запросов в минуту на IP сверх общего лимита публичных POST, дальше `429 rate_limited`.
- Лог: строка на нарушение (до 10 на запрос), `csp_report directive=<директива> blocked=<хост|ключевое слово|схема>
  document=<хост>`; пути, query, IP и тело в строку не попадают. Читать: `infra/docs/DEPLOY.md`, «CSP: отчёты».
- Код: `src/modules/csp-report` (парсер тела в `csp-report.body.ts` подключает `configureErrorHandling`).

## CORS

`main.ts`: `enableCors({ origin: true, exposedHeaders: [X-Dashboard-Min-Version, X-Request-Id] })`, то есть сервер
отражает любой `Origin`, `credentials` не включён; два заголовка ответа браузер отдаёт скрипту (минимальная версия
дашборда и id запроса).
Почему так: авторизация только заголовком `Authorization: Bearer` (владелец) и `X-Tenant-Id` (клиент), куки бэкенд не
ставит и не читает (`res.cookie` в коде нет). Браузер не добавляет такие заголовки сам, поэтому чужая страница не может
действовать от имени посетителя, а публичные данные (меню, конфиг) и так открыты. Список разрешённых адресов вести
нечем: фронты живут на `{slug}.xmenu.uz` (любой slug), позже на доменах ресторанов.
Условия пересмотра (перейти на белый список через таблицу «хост → тенант»): появление куки или серверных сессий в
браузере, `credentials: true`, перенос токенов в `HttpOnly`-куки, эндпоинт, полагающийся на IP или сетевое положение
клиента, а не на токен.
