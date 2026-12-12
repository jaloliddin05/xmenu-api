# xmenu-backend: единый API (api.xmenu.uz)

Общий контекст, решения и очередь задач: `../CLAUDE.md`. Обслуживает админку, QR-меню и клиентский фронт доставки.
Стадия: разработка и тестирование MVP; прода, клиентов и реальных данных нет, обратная совместимость не нужна.

## Стек
NestJS 11, TypeScript, Prisma 6 + PostgreSQL 16, Redis + BullMQ, Passport (JWT), class-validator,
Swagger (`/docs`; в production только при `SWAGGER_ENABLED=true`, `swaggerEnabled` в `src/swagger.ts`), Jest. Prettier: одинарные кавычки, trailing comma `all`, отступ 2 пробела, с `;`.
Комментарии частично на узбекском, документация на русском; новые комментарии на английском.

## Команды
`npm run start:dev` · `npm run build` · `npm run lint` · `npm run format:check` · `npm run format` · `npm run lint:fix` · `npm test` ·
`npm run test:e2e` · `npm run openapi` · `npm run check:env` · `npm run check:user-texts`
(`openapi` собирает проект и пишет `docs/openapi.json`, `docs/ERRORS.md` и матрицу прав в `docs/API.md` из сборки, без БД и Redis; остальной `docs/API.md` правится руками;
`check:env` проверяет `.env` той же схемой, что старт, `-- --production` как production; `check:user-texts` см. «Ошибки»).
Миграции: `npm run migrate` (собирает схему и запускает `prisma migrate dev`), на сервере контейнер `migrate` (`prisma migrate deploy`, «Продакшен»).
`generate-schema` вызывает `cat`: под Windows (npm запускает скрипты через cmd) он падает и оставляет
`prisma/schema.prisma` пустым. Собирай схему из Git Bash (`cat ./src/modules/*/*/*.prisma > prisma/schema.prisma`);
порядок файлов в glob там другой, поэтому лишние перестановки моделей в диффе лучше не коммитить.
Env: см. `.env.example` (полный; тест сверяет его со схемой и со всеми `process.env` в коде). Схема и проверка при
старте: `src/config/env/env-schema.ts` (`ENV_SCHEMA`: тип, обязательность, https в production; перекрёстные правила
лежат рядом с кодом, который их использует, функциями `*EnvIssues`, `validateEnv` их собирает; вызов в `main.ts` до
создания приложения). Production при любой ошибке не стартует; development останавливают только неразбираемые
значения и отсутствие секретов клиента, остальное печатается сводкой «функция выключена: причина» (`featureStatus`).
Новую переменную добавляй в схему и `.env.example`. Ключевые: `JWT_*`, `OTP_*`, `SMS_PROVIDER`, `PAYMENT_CONFIG_KEY`, `REDIS_URL`, `PUBLIC_API_URL`, `PUBLIC_FILES_URL`,
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_ORDERS_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_VERIFY_TTL_SECONDS`,
`TELEGRAM_API_BASE_URL` (база всех вызовов Bot API, `infra/telegram/telegram-api-url.ts`; фейк в тестах и e2e, в production только
`https://api.telegram.org`), `IIKO_APP_ID` + `IIKO_CLIENT_SECRET` (приложение интегратора iiko, одно на платформу; без
них `platform_misconfigured`, `feature: pos`), `IIKO_API_BASE_URL` (`infra/iiko/iiko-api-url.ts`; фейк в тестах, в production
только `https://` на хосте из `IIKO_OFFICIAL_API_HOSTS`), `IIKO_IMAGE_HOSTS` (хосты фото меню iiko, пусто = любой публичный; в production пустое значение даёт предупреждение при старте), `IIKO_IMAGE_MAX_COUNT` + `IIKO_IMAGE_MAX_TOTAL_MB` (потолок фото на один импорт меню, по 300; остальное ждёт следующего импорта), `OPS_CHAT_ID`, `ORDER_QUEUES`,
`ORDER_ACTIVE_LIMIT_PER_CUSTOMER` + `ORDER_HOURLY_LIMIT_PER_CUSTOMER` (лимиты заказов гостя), `PAYMENT_FAILED_TTL_HOURS` (через сколько часов брошенный `payment_failed` отменяется, 24), `REFUND_RETRY_DELAYS_SECONDS` + `REFUND_REMINDER_SECONDS` + `REFUND_SWEEP_SECONDS` + `REFUND_STALE_SECONDS` (паузы повторов возврата Click, напоминание и подметальщик; по умолчанию 2/5/10/13 минут, 24 ч, 15 и 45 минут, сокращает только стек e2e), `PAYME_CABINET_URL` (ссылка на кабинет Payme в чате филиала, пусто = без ссылки), `ORDER_PII_RETENTION_DAYS` + `APPLICATION_RETENTION_DAYS` (сроки хранения ПДн, по 365), `SMS_DAILY_LIMIT_PLATFORM` +
`SMS_DAILY_LIMIT_TENANT` (суточные потолки SMS, в production обязательны), `DEVSMS_API_KEY` + `DEVSMS_BASE_URL` +
`DEVSMS_WEBHOOK_SECRET` + `SMS_BALANCE_ALERT_THRESHOLD` (провайдер devsms, раздел «SMS»), `SWAGGER_ENABLED`,
`MINIAPP_URL`, `CLICK_MERCHANT_API_BASE_URL` (база Merchant API Click для возвратов, `payment/domain/click-api-url.ts`; фейк в
тестах, в production только `https://api.click.uz`), `UPLOAD_MAX_BYTES`, `PLATFORM_ADMIN_USER_IDS`, `TRANSLATION_*` (в т. ч. суточные потолки `TRANSLATION_DAILY_LIMIT_*`, `TranslationBudgetService`), `OPENAI_API_KEY` (необязателен: без него
`/translation` → `503 platform_misconfigured`, `feature: translation`), `NEXT_PUBLIC_URL` + `REVALIDATE_SECRET` (QR),
`CLIENT_REVALIDATE_URL` + `CLIENT_REVALIDATE_SECRET` (сайт доставки), `DELIVERY_URL_TEMPLATE` (адрес Mini App для кнопки бота),
`PLATFORM_DOMAIN` (`xmenu.uz`; в dev `localhost`), `DOMAIN_VERIFY_SKIP` (только dev), `DOMAIN_VERIFY_DNS_SERVERS` (DNS проверки доменов, фейк в e2e), `STAFF_REFRESH_TTL_DAYS`,
`STAFF_SESSION_ABSOLUTE_DAYS`, `STAFF_STEP_UP_SECRET` (step-up, в production ≥ 32 символа и не равен другим секретам), `WEB_PUSH_VAPID_PUBLIC_KEY` + `WEB_PUSH_VAPID_PRIVATE_KEY` + `WEB_PUSH_SUBJECT` (web push сотрудникам, `push/push.config.ts`; в production обязательны), `PUBLIC_POST_RATE_*`, `APPLICATION_RATE_*`, `TRANSLATION_IP_RATE_*` (лимиты по IP), `LIVE_PUBLIC_*` и `LIVE_GUEST_IP_LIMIT` (лимиты потоков), `DASHBOARD_MIN_VERSION`. Окончания строк LF (`.gitattributes`, `.editorconfig`).

## Схема Prisma
Не правь `prisma/schema.prisma` руками: он собирается из `src/modules/*/models/*.prisma` командой
`npm run generate-schema`. Меняй модельные файлы, потом `npm run migrate`.
Каждая связь на `organization` (и на её дочерние таблицы) с явным `onDelete`: без него Prisma ставит `RESTRICT`, и
`DELETE /organization/:id` падает на внешнем ключе. Новую таблицу с ПДн или данными заведения добавляй в
`organization-delete.db.spec.ts` (строка каждого вида, после удаления ни одной).

## Модули
`auth` (два контура: staff и customer; права staff в `auth/access`), `staff` (сотрудники заведения: список, приглашение
и отключение операторов), `tenant` (`TenantGuard`, `TenantService`: тенант по id; `GET /tenant/by-slug`,
`GET /tenant/config` в `TenantConfigModule`), `organization` (+ настройки заведения), `user`, `employee` (не
используется), `branch`, `category`, `product` (+ группы допов), `menu` (публичный), `customer` (+ адреса),
`order` (state machine, очереди, уведомления), `delivery` (настройки цены заведения, зоны филиалов, граница доставки
заведения и справочник областей, расчёт для корзины и заказа; устаревшие правила филиалов волны 19 до 23E), `courier` (свои курьеры: смены и сверка наличных, назначение, бот курьера, таймеры доставки, оплата курьерам,
провайдеры доставки), `report` (отчёты доставки для владельца), `payment` (Click, Payme, ключи тенанта, возвраты),
`sms` (провайдеры eskiz, devsms, telegram, console; раздел «SMS»), `telegram` (боты заведений: `TelegramBotService`, `TelegramClient`,
`/telegram-bot`), `tenant-domain` (свои домены заведения, `/organization/:id/domains`), `file`, `translation`, `application`,
`health` (`GET /health`, `/health/ready`), `csp-report` (`POST /csp-report`, приёмник отчётов CSP фронтов, `docs/API.md`, «Отчёты CSP»), `revalidate-queue` (`RevalidateModule`: ревалидация QR-меню и сайта доставки, `docs/REVALIDATE.md`), `guest-login` (способы входа
клиентов заведения: `GuestLoginService`), `push` (web push сотрудникам: подписки браузеров и уведомления о заказах, раздел «Заказы»), `privacy` (ежедневная очистка по срокам хранения, раздел «Персональные данные»), `live` (события SSE для экранов: раздел «Живые данные»), `pos` (интеграция с кассой iiko: подключение, меню, стоп-лист, вебхук, отправка заказов и статусы; раздел
«Интеграция с кассой»).

## Контракт API
Единое место: `docs/API.md` и `docs/openapi.json`. Подробности: `docs/ORDERS_API.md`, `docs/BRANCHES_API.md`,
`docs/BACKEND_ORDERS.md`, `docs/TELEGRAM_VERIFICATION.md`. Меняешь контроллер или DTO: добавь `@ApiProperty` и
`@ApiOperation`, запусти `npm run openapi`, закоммить результат вместе с кодом. `.github/workflows/ci.yml` (build,
test, `npm run openapi` + `git diff --exit-code docs/`, `format:check`, `lint` и `check:user-texts` блокирующие) проверяет это на PR. Шаги: чистая БД `migrate deploy`, `migrate diff` без расхождений, `scripts/check-migration-upgrade.sh`, build, test, openapi); `deploy.yml` отдельный и без проверок, запускается только вручную (`workflow_dispatch`), см. «Продакшен».
Локально те же шаги: временные БД (`createdb xmenu_ci`, `xmenu_ci_shadow`, `xmenu_upgrade`), `DATABASE_URL=… npx prisma migrate deploy`, `npx prisma migrate diff --from-url $DATABASE_URL --to-schema-datamodel prisma/schema.prisma --exit-code`, `DATABASE_URL=<пустая БД> scripts/check-migration-upgrade.sh`, затем `npm run build`, `npm test`, `npm run openapi && git diff --exit-code docs/`. В Windows psql принимает URL только через `--dbname=`.

## Тенантность
- Тенант только по `organization.id` (UUID, не меняется): `parseTenantId` (`tenant/tenant-key.ts`), `TenantService.resolve`
  (кэш 30 с, `invalidate(id)`), `TenantGuard` по `X-Tenant-Id`. Slug в заголовке → `tenant_not_found` без запроса в БД.
  Запасного пути по slug нет. Вебхуки оплаты по id: `payments/click/:tenantId`, `payments/payme/:tenantId`.
- `GET /tenant/by-slug/:slug` → `{ id, slug }` (только активные). `GET /tenant/config` → публичный конфиг
  (`tenant-config.service.ts`): незаполненное `null`, `delivery` в режимах только при границе заведения и филиале с
  `delivery_enabled` и активной зоной (`fulfillmentModes`), `map.center` от активных зон (`deliveryMapZones`).
- `GET /tenant/by-host/:host` → `{ id, slug, name, primaryDomain }` (`TenantService.findActiveByHost`): хост
  нормализуется (`tenant/host.ts`: регистр, порт, точка в конце, IDN → punycode); `{slug}.{PLATFORM_DOMAIN}` ровно с
  одной меткой разбирается по slug без таблицы, любой другой хост только через подтверждённый `tenant_domain`
  (`verified_host`). Заголовки `Host`/`X-Forwarded-Host` запроса тенантом не считаются нигде.
- Свои домены (`modules/tenant-domain`, контракт `docs/API.md`, «Домены заведения»): таблица `tenant_domain`
  (`host` канонический, `status` `pending`/`verified`, `verified_host` уникален и задан только у подтверждённого,
  `@@unique([organization_id, host])`; неподтверждённый хост может быть у нескольких заведений, каждое со своим
  токеном). Добавление в транзакции с `FOR UPDATE` строки организации (лимит 5). Проверка владения за интерфейсом
  `DomainOwnershipVerifier` (`DOMAIN_VERIFIER`): `DnsTxtVerifier` (TXT `_xmenu-verify.<host>` =
  `xmenu-verify=<token>`; резолверы системные или `DOMAIN_VERIFY_DNS_SERVERS`, так e2e подставляют фейковый DNS),
  `SkipDomainVerifier` при `DOMAIN_VERIFY_SKIP=true`, в тестах `FakeDomainVerifier` и UDP-сервер `dns-server.fake.ts`.
  `domainEnvIssues` (проверка при старте): production не стартует с флагом и без годного `PLATFORM_DOMAIN`; фабрика
  верификатора флагу в production не верит. Без `PLATFORM_DOMAIN` (development) добавление домена → `503 platform_misconfigured`.
  `primaryDomain` = самый ранний подтверждённый (`tenant/primary-domain.ts`, один select для всех ответов).
  Подтверждение и удаление подтверждённого: `TenantService.invalidate` + ревалидация `route: 'domains'` с `host`.
  Новый платформенный поддомен по-прежнему надо добавить в `RESERVED_SLUGS`; свои домены под `PLATFORM_DOMAIN`
  запрещены целиком.
- Кэш тенанта (30 с, в памяти процесса) сбрасывают `PUT /organization/:id/settings`, `PUT` и `DELETE
  /organization/:id` и любые записи доставки (`DeliveryChangeNotifier`: настройки, зоны, граница); кэш настроек заказа
  сбрасывает `PUT /order-settings`. Другие процессы API видят старое до 30 с.
- Публичные ответы только через маппер или DTO со списком полей, не строкой БД: `GET /tenant/config`, `GET /menu`
  собираются мапперами и DTO, `toStaffUser` для владельца. Новый публичный эндпоинт делай так же.
- Slug: `organization/domain/slug.ts` (`slugify`: кириллица ru/uz транслитерируется, случайный `venue-xxxxxx` только если
  годного slug не вышло; 3–63 символа, `a-z0-9` и дефисы, не UUID, не из `RESERVED_SLUGS`: slug становится поддоменом `{slug}.xmenu.uz`), дубликат → 409 `slug_taken`.
- `Tenant` несёт `defaultLanguage`, `languages`, `currency` из `organization_settings`: язык ответа
  `resolveLang(req, tenant)`, запасной язык перевода `pickTranslation(list, lang, tenant.defaultLanguage)`, валюта
  меню, `/checkout-config` и заказа из настроек. Константы `'ru'` и `'UZS'` в коде ответов не используются.
- Тенант и клиент берутся из токена и заголовка, не из тела запроса. Каждый запрос и выборка привязаны к тенанту.
- Платёжные ключи и токены ботов шифруются AES-256-GCM (`PAYMENT_CONFIG_KEY`). Потеря ключа: все вводят заново.

## Настройки заведения
- `organization_settings` (бренд, валюта, языки, контакты, карта), `organization_order_settings` (минимум самовывоза,
  способ доставки `courier_mode`, тайм-ауты; `delivery_price_step` волны 19 устарел) и `delivery_settings` (цена
  доставки, раздел «Стоимость доставки»): по одной строке на заведение, все создаются в `OrganizationService.create` при
  регистрации значениями из `organization/domain/platform-defaults.ts`. У колонок нет `DEFAULT` в БД.
- Чтение не подставляет значения: нет строки → `settings_missing` (500) с логом. Исключение — тема:
  `PLATFORM_THEME` (`platform-defaults.ts`, 9 нейтральных цветов; `serviceArea` без цвета владельца = его `brand`) и
  `resolveTheme()` дают полную `theme` в
  `GET /tenant/config` и `effectiveTheme` и `platformTheme` (чистые цвета платформы) в ответах `GET/PUT /organization/:id/settings` (хранимая `theme` не меняется).
- Владелец: `GET/PUT /organization/:id/settings` (PUT заменяет документ целиком, проверки в
  `organization/domain/organization-settings.ts` и DTO), `GET/PUT /order-settings`.
- Примерного времени доставки нет нигде (ни в настройках, ни в заказе, ни в ответах).
- Ошибки валидации: глобальный пайп `createValidationPipe()` (`infra/validators/validation-errors.ts`) отдаёт
  `400 validation_error` со списком `fields: [{ field, code, message }]` (`code` правило в snake_case, `fieldCode`);
  доменные проверки настроек тем же списком с кодом `invalid_settings` (`fieldErrorsException`), одиночное поле вне
  class-validator: `fieldError(field, code, message)`. Общий контракт ошибок: раздел «Ошибки».

## Каналы и публикация
Контракт: `docs/API.md`, «Каналы и публикация». Код: `organization/domain/publication.ts` (чеклист, `orderingProblem`),
`PublicationService`, `OrganizationPublicationController`.
- Поля в `organization`: `qr_enabled` (по умолчанию `true`), `delivery_enabled` (`false`; канал заказов: сайт и/или Mini
  App, доставка и самовывоз), `delivery_mode` (`site` | `miniapp` | `both`, по умолчанию `site`), `published_at`.
  У колонок есть `DEFAULT` в БД (миграция на непустой БД), новое заведение получает `PLATFORM_CHANNELS` явно.
- Заказы открыты при `delivery_enabled && published_at`. Выключение канала обнуляет `published_at`; `miniapp` и `both`
  требуют подключённого включённого бота (`422 telegram_bot_required`).
- `POST /publish` проверяет чеклист (`409 publication_incomplete`, `details.missing`); уже опубликованное отвечает 200
  без проверки. Запись в транзакции с `SELECT … FOR UPDATE` строки организации, `published_at` ставится условным
  `updateMany`. Правки меню, филиалов и зоны эту блокировку не берут: опубликованное может стать неготовым, публикация
  не снимается.
- `POST /orders` читает состояние из БД (не из кэша тенанта): `422 ordering_channel_disabled` / `ordering_not_published`.
  `GET /tenant/config` отдаёт `channels`, `fulfillment.modes` пуст без публикации. `channels.qr` бэкенд не применяет
  (меню отдаётся), его читает QR-фронт.
- Изменения ставят ревалидацию с `route: 'channels'` (QR и клиент); её ставит и `TelegramBotService` при подключении и
  отключении бота. Способы входа клиентов `{ sms, telegram }` считает `GuestLoginService` (`modules/guest-login`):
  `telegram` = `TelegramBotService.usable` (бот включён и токен расшифровывается), `sms` = `smsLoginAvailable()`
  (`isSmsConfigured()` из `sms/sms-config.ts` или `OTP_DEV_MODE`, как решает `otp/request`; проверка настроек, не пинг).
  Отдаются в `channels.auth` `GET /tenant/config` (кэшируется) и в `GET /auth/customer/methods` (`no-store`, для шторки
  входа); источник истины остаются `otp/request` и `telegram/start`. Опубликованное заведение с включённым каналом без
  единого способа: `warn` в лог и ops-чат (`OpsNotifierService`), не чаще раза в час на заведение (Redis `SET NX EX`).
- `GET /publication` и остальные ответы публикации несут `warnings` (`guestLoginWarnings` в `publication.ts`:
  `guest_login_telegram_only`, `guest_login_unavailable`), отдельно от чеклиста; публикацию они не блокируют.
- Бот удалён (`DELETE /telegram-bot`) при режиме `miniapp`/`both`: режим остаётся, пункт `telegram_bot` в чеклисте
  становится `todo`, публикация не снимается; вход гостя и заказ в этих режимах отвечают `503 telegram_unavailable`.
- Режим доставки применяется к шагам входа гостя (`otp/request`, `otp/verify`, `register`, `telegram/start`, `login`) и
  к `POST /orders`: `MiniAppAccessService` (`auth/services/mini-app-access.service.ts`, модуль `MiniAppModule`, его
  импортирует и `OrderModule`), правило `deliveryModeProblem` (`organization/domain/delivery-mode.ts`). Заголовок
  `X-Telegram-Init-Data` проверяется только токеном бота заведения и сроком `TELEGRAM_INITDATA_MAX_AGE_SECONDS`:
  `site` его не смотрит, `miniapp` требует (`403 miniapp_required`), неверный в `miniapp`/`both` → `403
  miniapp_init_data_invalid`. В `POST /orders` после канала и публикации, режим читается из БД тем же select.
  `GET /tenant/config`: `channels.delivery.miniApp` (режим не `site` и бот `usable`) и `botUsername` (только при `miniApp`).

## Филиалы
- Часы считает `branch/domain/branch-hours.ts` (одна функция для `GET /branches` и `POST /orders`). Филиал без
  расписания закрыт: `isOpen: false`, `opensAt: null`, заказ → `422 branch_hours_not_set`. `GET /branches` и `details.opensAt` у `branch_closed` отдают `opensAt` как ISO
  8601 с датой и поясом филиала (`opensAtIso`); при доставке ближайшее открытие выбирается по моменту времени. Круглосуточно: `is24h`
  на всех семи днях. Выбор филиала самовывоза: `order/domain/branch-choice.ts` (`choosePickupBranch`); доставки:
  `delivery/domain/delivery-choice.ts` (`chooseDelivery`, раздел «Стоимость доставки»).
- `branch.delivery_enabled`: доставка с филиала; включается только при активной зоне (`422
  delivery_enabled_without_zone`), запись зон и включение идут под блокировкой строки филиала (`FOR UPDATE` в
  `BranchService.update` и `DeliveryZoneService`; гонку проверяет `delivery-zone.db.spec.ts`). `accepts_delivery`
  волны 19 больше не читается (удаляется в 23E).

## Стоимость доставки
Контракт: `docs/API.md`, «Стоимость доставки»; спецификация `../docs/DELIVERY.md` (доставка v2, волна 23).
- Модели `delivery/models/delivery-v2.prisma`: `delivery_settings` (одна строка на заведение, создаётся при регистрации
  `PLATFORM_DELIVERY_SETTINGS`; режим `fixed`/`zone`/`distance`/`zone_distance`, `fixed_price`, `base_price`,
  `included_km`, `per_km_price`, `rounding_step` 100/500/1000, `distance_coeff_permille` 1000–2000) и `delivery_zone`
  (зона филиала: одно кольцо `[[lat, lng]]` 3–500 точек или `polygon = NULL` = «Вся зона доставки», не больше одной на
  филиал — частичный уникальный индекс в миграции; `position`, `price` (нужна активной зоне в режимах с ценой зоны),
  `min_order_sum`, `free_from_sum`, `is_active`). Снимок в `customer_order`: `delivery_zone_id` (без FK), `zone_name`,
  `pricing_mode`, `distance_m`, `delivery_fee_before_free`, `free_applied`; `delivery_fee` по-прежнему итог (iiko).
- Чистые функции (только целые: метры и сумы): `delivery/domain/delivery-fee.ts` (`deliveryFee`, `haversineM`,
  формула раздела 5), `delivery-choice.ts` (`chooseDelivery`, шаги 0–5 раздела 4: граница заведения → филиалы с
  `delivery_enabled` и активной зоной → зона по `position` → открытые → ближайший, ничья по `id`),
  `delivery-zone-rules.ts` (проверки контура, лимит 20, предупреждения `zones_overlap`, `zone_outside_area`,
  `no_delivery_area`). Попадание в зону и в границу одной функцией `pointInRings` (`geometry.ts`): точка на ребре
  внутри, дальше even-odd.
- Сервисы: `DeliverySettingsService` (`GET/PUT /organization/:id/delivery-settings`, калькулятор `…/check`),
  `DeliveryZoneService` (`/branch/:id/delivery-zones`, запись под `FOR UPDATE` строки филиала), `DeliveryQuoteService`
  (`choose` для `POST /orders` и `quote` для `GET /delivery/quote`: один путь; `quoteOf` даёт поля ответа и `details`
  у `409 delivery_fee_changed`). После любой записи настроек, зон и границы `DeliveryChangeNotifier`: сброс кэша
  тенанта и ревалидация `route: 'organization'` и `'branches'`; событие для экранов шлёт `LiveMutationInterceptor`.
- `POST /orders` доставки: `expectedDeliveryFee` обязателен (DTO), сервер пересчитывает и при расхождении отвечает
  `409 delivery_fee_changed`; минимум — `min_order_sum` зоны; сумма для порогов `itemsSum` (`order-money.ts`,
  `subtotal − discount`).
- Граница заведения (`delivery/models/delivery-area.prisma`): `delivery_area` (строка-признак; ценовые колонки
  волны 19 устарели и удаляются в 23E, без `defaultRule` пишутся нули) и `delivery_area_part` (`position`, `source`
  `region`|`custom`, `region_code`, `catalog_version`, `geometry` — кольца). Правила и проверки частей
  `delivery/domain/delivery-area.ts`. `DeliveryAreaService`: `GET/PUT /organization/:id/delivery-area` (замена
  целиком под `FOR UPDATE` строки заведения, проверки `invalid_settings`), `parts` (кольца для выбора и предупреждений),
  `GET /delivery/area` гостю (5 знаков, `attribution` OSM при части-области, `Cache-Control: public, no-cache`, `Vary:
  X-Tenant-Id`, ETag Express). JSON до 256 КБ только на этом пути (`delivery/delivery-area.body.ts`, парсер в
  `infra/errors/configure.ts`).
- Справочник областей: `delivery/regions/uz-regions.json` (14 областей ISO 3166-2:UZ, OSM, ODbL; `RegionCatalog`
  читает при первом обращении, в сборку его кладёт `assets` в `nest-cli.json`). Область в границе — копия геометрии с
  `catalog_version`, обновление справочника сохранённые границы не меняет. Пересборка: `scripts/delivery-regions/`
  (README там же: источник, параметры, проверки), результат коммитится, `uz-regions.spec.ts` проверяет его. Справочник
  собирается только этим скриптом и только с общими границами (одна топология в `mapshaper`: общая граница соседей
  упрощается один раз, допуск на ней меньший из двух; дыры UZ-TO — сами кольца UZ-TK); по отдельности области не
  упрощаются (щели и наложения).
- Чеклист `delivery_pricing` (`organization/domain/publication.ts`): граница задана и в режимах с ценой зоны у каждой
  активной зоны есть цена (`unpricedActiveZones`); `not_required`, если ни у одного активного филиала доставка не включена (заведение только с самовывозом публикуется без пункта).
- Устарело (волна 19, удаляется в 23E отдельной миграцией): `branch_delivery_zone`, `branch_delivery_distance`,
  `GET/PUT /branch/:id/delivery-pricing` и `…/check` (`DeliveryPricingService`, `branchRateFor`,
  `branch/domain/delivery-pricing.ts`, уже на `pointInRings`), `map.deliveryZones` в `/tenant/config`.
- Способы оплаты при доставке: `delivery_pay_cash|online` в `organization_order_settings` (`deliveryPayment`,
  по умолчанию только `cash` = «Оплата при получении»); действующий список считает `deliveryPaymentMethods`
  (`order/domain/delivery-payment.ts`): при `courier_mode = external` без `cash`, онлайн только с подключённым
  провайдером. Им пользуются `/tenant/config` (`deliveryPaymentMethods`, `cashOnDelivery`), `/checkout-config` и `POST
  /orders`. Способ `card` (карта курьеру) больше не выбирается (`../docs/PAYMENTS.md`, раздел 2): `422
  payment_method_unavailable`, поле `deliveryPayment.card` в `PUT /order-settings` принимается и игнорируется; старые
  заказы с `card` остаются (`paidAtDoor`: `cash`, `card`). Кнопки курьера `doorPaymentChoices`: у такого заказа всегда
  наличные и карта.
  Доставка не остаётся без способа: `PUT /order-settings` (`deliveryPaymentProblems`, код поля
  `delivery_payment_none_available`) и отключение провайдера (`PaymentConfigService`, `providerDisableLeavesNoMethod`,
  `409 delivery_payment_last_method`) проверяют итог под блокировкой строки `organization`
  (`order/services/delivery-payment-state.ts`); пункт чеклиста `delivery_payment` блокирует публикацию.
  `cash_change_from` в заказе: только наличные, не меньше `total`.

## Заказы
`OrderTransitionService` единственный путь смены статуса (автомат, optimistic locking по `version`, журнал).
Оплату подтверждает только вебхук провайдера. Эскалация: 45 с повтор в Telegram, 120 с SMS, 300 с авто-отмена и
возврат. Робозвонка в цепочке нет: задачи `esc-call`, оставшиеся в Redis, молча пропускаются.
- Оплата и возвраты (контракт `docs/API.md`, «Оплата онлайн и возвраты»; спецификация `../docs/PAYMENTS.md`). Отмена
  оплаченного заказа решает судьбу денег в `OrderTransitionService` (`refundOnCancel`, у `returned_to_restaurant`
  `refundOnReturn`: деньги остаются, пока оператор не попросит `refund: true`; общий `startRefund`): Click →
  `refund_pending` (`refund_requested_at`) и задание `order-refunds` (`RefundProcessor`: status, затем reversal,
  классификация `payment/domain/click-refund.ts`, 4 повтора за ~30 минут, `REFUND_RETRY_DELAYS_MS`; исключение на
  последней попытке и упавшее мимо обработчика задание → `retries_exhausted`; ключи и у выключенного провайдера); без
  очередей сразу `refund_manual`; Payme → сразу `refund_manual` (`payme_cabinet`); `refund: false` после принятия
  оставляет `paid`. Подметальщик (задание `sweep` той же очереди, `REFUND_SWEEP_SECONDS`/`REFUND_STALE_SECONDS`, 15 и
  45 минут): `refund_pending` без живого задания ставится заново один раз (`refund_requeued_at`), потом
  `retries_exhausted`. Payme `CancelTransaction` для `state 2` отменяет невыданный заказ (`payment_refunded`,
  эффект `payment_refunded`), для `completed` и `handed_to_external` отвечает `-31007` (перепроверка под блокировкой
  заказа), уже `refunded` вручную не затирает (только `refund_provider_confirmed_at`); выключенный Payme принимает
  `CancelTransaction` и `CheckTransaction`. О переходе в `refunded` любым путём гостю Mini App пишет `notifyRefunded`. `refund_manual` слышат чат филиала и web push
  (`RefundAlertService`, эффект `refund_manual`), повтор раз в сутки отложенным заданием `reminder` той же очереди,
  копия в ops-чат при `retries_exhausted` и `provider_unknown` (в том числе заказ без оплаты `paid`: он не становится
  `refunded`). Click Complete и Payme `PerformTransaction` перечитывают платёж под блокировкой (`lockPayment` в
  `payment/stores/order-lock.ts`): оплата из `paid` не отменяется, повтор отвечает успехом (гонку проверяет
  `payment-race.db.spec.ts`). Закрывает его `OrderRefundService` (`POST /order/:id/refund/manual`,
  step-up). Документация Click даёт только HTTP-коды (`../docs/PAYMENTS.md`, 4.2 п. 9): 404 и 410 → `provider_rejected` сразу, остальное временное; `error_code` отказов и `payment_status` отмены (`CLICK_REVERSED_STATUSES`, `-99`) не подтверждены.
- `settled_with` (чем гость заплатил при получении): `settledWith()` в `order-transition.service.ts` при `completed`
  заказа с `cash`/`card`: оператор обязан передать (`400 settled_with_required`, кнопки чата `o:hc:`/`o:hk:`), курьер
  = `cash_collected`, касса = `unknown`.
- Ссылка на оплату (`PaymentLinkService`): `return_url` по `channel` заказа: сайт → `siteReturnUrl` (основной домен или
  `{slug}.PLATFORM_DOMAIN`), Mini App → `MINIAPP_RETURN_URL`/`MINIAPP_URL`.
- Автомат различает тип заказа (`only` в правилах `order-state-machine.ts`): у доставки `preparing` только при очереди
  кухни (`kitchenCheck`, ниже), «В пути» и
  «Доставлен» ставит исполнитель `courier` (`transitionInTx` проверяет, что это назначенный заказу курьер,
  `CourierNotAssignedError`) или `pos` (статусы iiko, раздел «Интеграция с кассой»). Тест сверяет весь список переходов со схемой `../docs/DELIVERY.md`.
- Действия без смены статуса (назначение, снятие курьера) пишутся в журнал `recordInTx` (`from = to`, `note`).
- Эффекты после коммита: `courier_card` (очередь `courier-cards`, ключ задания с `version` заказа), `operator_alert`
  (срочное сообщение в чат филиала, `RestaurantNotifierService.alertDeliveryProblem`), `pos_job` и `pos_alert` (iiko).
- `expectedFrom` во входе перехода: статус, который видел вызывающий (кнопка Telegram, сканирование); заказ в другом
  статусе не двигается, даже если цель достижима и оттуда.
- Доска оператора `GET /order/board` (`OrderBoardService`, чистая логика `order/domain/order-board.ts`): только живые
  заказы, облегчённо, без имени и телефона гостя, комментария и журнала (детали в `GET /order/:id`). Признаки внимания
  (`attention`), срок автоотмены (`acceptDeadlineAt`) и вход в статус считает сервер, фронты их сами не выводят; новое
  поле доски не несёт ПДн гостя. Контракт: `docs/API.md`, «Доска заказов». Завершённые за сутки: `GET
  /order?finished=today` и `today.finishedCount`, каждый финальный статус по своему моменту (`finishedSinceWhere`,
  `finishedAt` в `order-board.ts`; у `returned_to_restaurant` колонки нет, момент из журнала).
- Действия оператора принимают `expectedStatus` (`OrderStaffService.act` → `perform`): заказ в другом статусе и
  проигравший гонку получают `409 order_status_conflict`; без поля повтор отвечает 200. Самовывоз `ready` из `accepted`
  проходит `preparing` в одной транзакции (`OrderTransitionService.transitionChain`, эффекты шагов склеивает
  `mergeStepEffects`).
- Очередь кухни и iiko (`order/domain/kitchen.ts`): настройка `trackPreparation` (при подключённом iiko считается
  `true`) пускает доставку через `preparing`; режимные правила оператора (`kitchenCheck`) проверяет `transitionInTx` для
  `actor = restaurant`, автомат (`RULES`) только разрешает пары. Заказ, переданный в iiko (`pos_order.state = sent`), ведёт
  касса: шаги кухни оператора без `override` → `409 pos_status_managed`, с `override` журнал `pos_override` и строка в
  ops-чат. Новый шаг кухни: правило в `kitchenCheck`, а не исключения в сервисах.
- Web push сотрудникам (модуль `push`, `docs/API.md`, «Web push сотрудникам»): эффект `placed` (новый заказ) и
  `staff_push` (проблема у двери; «Не могу доставить» только от курьера) → `StaffPushService.notify` → очередь
  `staff-push` (`BullStaffPushQueue`, библиотека `web-push`). В payload только номер, тип, число позиций, сумма и id
  заказа, никаких ПДн гостя (уведомления идут через Google, Mozilla, Apple). `endpoint` подписки только хосты push-сервисов (`push/push-endpoint.ts`), отправка через `publicOnlyLookup`, лимит 10 на сотрудника и 50 на заведение, доставка по подпискам параллельно с общим сроком 15 с на задание. Дедупликация по событию и `version` заказа
  (SET NX). Подписки удаляют 404/410 push-сервиса, сброс пароля и отключение сотрудника
  (`PushSubscriptionService.removeAllForUser`), выход: дашборд (`DELETE /push/subscriptions`) и задача сроков хранения
  (мёртвые: 10 неудач или 30 дней без успеха при ошибках; 403 считается ошибкой, не удалением). Филиал устройства:
  `staff_push_subscription.branch_ids` (пусто = все), заказ филиала X получают подписки с пустым списком или с X.
- Брошенный `payment_failed`: ежечасная задача `payment-failed-expiry` (`queue/payment-failed-expiry.*`) отменяет
  (`system`, `cancel_reason = payment_expired`) заказ, у которого последняя запись журнала в `payment_failed` старше
  `PAYMENT_FAILED_TTL_HOURS` (24); гостю не пишет, видно на таймлайне. Почему сканирование, а не задание на заказ: в
  комментарии очереди.
- Кнопки в чате филиала несут ожидаемое состояние: `o:<a|r|n>:<статус>:<orderId>` (`callbackData`, `order-messages.ts`),
  заказ двигается только из этого статуса (`OrderStaffService.perform`, `expectedStatus`), иначе «Уже обработано» и
  перерисовка карточки; кнопка старого формата без статуса заказ не меняет («Кнопка устарела, обновлено»). Новая кнопка
  Telegram, меняющая состояние, тоже несёт ожидаемое состояние.
- Апдейты Telegram дедуплицируются по `update_id` (`infra/telegram/update-dedupe.ts`, SET NX): платформенный вебхук
  `tgo:upd:<id>` на 24 ч, бот заведения `claimUpdate` на 1 ч. Новый вебхук Telegram делает так же; после проверки
  секрета он всегда отвечает 2xx (иначе Telegram повторяет).
- Группа филиала стала супергруппой: служебные `migrate_to_chat_id` / `migrate_from_chat_id` в вебхуке и ошибка отправки
  с `parameters.migrate_to_chat_id` ведут в `RestaurantNotifierService.migrateChat` (привязка филиалов переезжает,
  карточки незавершённых заказов публикуются в новом чате заново; повторный вызов ничего не делает). Всё, что пишет в
  чат филиала, идёт через `sendToChat` этого сервиса.

## Живые данные (SSE)
Контракт: `docs/API.md`, «События (SSE)». Модуль `live` (глобальный): `LiveEventBus` (журнал заведения в Redis Stream на
5 минут + раздача всем процессам через pub/sub, транспорт `LIVE_TRANSPORT`: `RedisLiveTransport`, в спеках
`FakeLiveTransport`), `LiveStreamService` (поток: `ready`/`resync`, `Last-Event-ID`, сердцебиение 25 с, `bye`), потоки
`/events/staff`, `/events/guest`, `/events/public`, `/events/ping` (`LiveEventsController`) и
`/events/telegram-verification` (в `auth`).
- Экраны не опрашивают API: всё, что меняет данные, публикует событие **после коммита**. Заказ: `dispatchEffects`
  (`order.created`/`order.changed`); мимо него — явно (`CourierAssignmentService`, `PosOrderProcessor` через
  `LiveOrderNotifier`, `DeliveryTimerProcessor` `order.attention`, `CourierShiftService`, `BranchChatBindingService`,
  `TelegramVerificationService`, `RevalidateProcessor` `content.changed`, привязка курьера по приглашению в `CourierBotService` `courier.changed`, `RestaurantNotifierService.migrateChat` `org.changed ['branches']`, `RefundProcessor`, `OrderRefundService` и `PrismaPaymeStore.cancelTx` через `LiveOrderNotifier`, стоп-лист и алерты iiko `org.changed ['pos']` в `PosSyncQueue` и `PosAlertService`). Новый путь записи вне этих мест публикует сам.
- Мутации сотрудников публикует `LiveMutationInterceptor` (глобальный, `main.ts`): ресурс по первому сегменту пути
  (`live/live-resources.ts`); новый мутирующий маршрут без строки там роняет `live-mutation.interceptor.spec.ts`.
  Публичные ресурсы (`PUBLIC_RESOURCES`) ставят и сброс ISR.
- События тонкие, без ПДн гостя: id, статус, версия. `customerId` и ключ сессии проверки — только поля маршрутизации, наружу не уходят.
- Отзыв входа (`denySid` staff и гостя) закрывает потоки событием `live:ctl:revoke`, по таймеру поток ничего не проверяет.
  Сброс кэшей тенанта и настроек заказа (`invalidate`) расходится по всем процессам. Удаление заведения
  (`OrganizationService.delete`, после коммита) закрывает все его потоки `live:ctl:close` → `bye org_deleted`, входы не отзываются.
- Разрыв подписчика Redis: ioredis переподписывается сам, но события разрыва этому процессу не дошли; на `ready` после
  `reconnecting`/`close` (`RedisLiveTransport.listen` → `reconnected`) каждый открытый поток процесса получает `resync`.
- Принятие приглашения сотрудника (публичный маршрут, интерсептор его не видит) публикует `org.changed ['staff']` само.
- Публичные чтения, которые обновляют события (`/menu`, `/branches`, `/checkout-config`, `/tenant/config`,
  `/delivery/area`), отдают `Cache-Control: public, no-cache` (`infra/http/cache-control.ts`, ETag → 304): с `max-age`
  браузер после `content.changed` брал старое меню из своего кэша. Новый такой маршрут берёт ту же константу.
- `DASHBOARD_MIN_VERSION` (`infra/http/dashboard-min-version.ts`, пусто = выключено): заголовок
  `X-Dashboard-Min-Version` на всех ответах (middleware в `configureErrorHandling`, CORS его отдаёт) и `ready` потока staff
  (`dashboardMinVersion`); дашборд старее обновляется сам.
- Сервисы получают `LiveEventBus` через `@Optional()`: спеки со старыми конструкторами не меняются; без шины события не шлются.
- Лимиты потоков на процесс (`LIVE_LIMITS`): 5 на сотрудника, 3 на гостя, 50 потоков сотрудников на IP; гостевые потоки считают IP отдельно (`LIVE_GUEST_IP_LIMIT`, 1000, `guestStreamIpLimit`); публичные потоки отдельно (`publicStreamLimits`: `LIVE_PUBLIC_IP_LIMIT` 1000 на IP из-за CGNAT и `LIVE_PUBLIC_MAX_STREAMS` 5000 на процесс). Публичный поток с переполненным буфером (`write() === false`) закрывается. Раз в 5 минут строка `live streams …` в лог.

## Интеграция с кассой (iiko)
Контракт: `docs/API.md`, «Интеграция с кассой (iiko)» и «Передача заказа в iiko»; спецификация `../docs/IIKO.md`.
Модуль `pos`: подключение, связи, меню, стоп-лист, вебхук, отправка принятых заказов, статусы iiko, режим курьеров.
- Интерфейс `provider/pos-provider.ts` (`POS_PROVIDER`), адаптер `iiko/iiko.provider.ts`; транспорт `IikoApiClient`
  (маркер v2 по `appId` + `clientSecret` из env и ключу ресторана, в памяти процесса до `exp − 5 мин`, при 401 один
  повтор; ошибки без ключа, маркера и тела ответа, в лог `iikoErrorText`; HTTP-статусы → коды `pos_*`). Нормализация
  меню `iiko/iiko-menu.ts` (поля по OpenAPI iiko: `itemsGroups`, `sizePrices`, модификаторы по id).
- Модели `pos/models/pos.prisma`: `pos_integration` (одна на заведение, ключ `AES-256-GCM` `PAYMENT_CONFIG_KEY` через
  `PosKeyring`, `webhook_secret_hash`, тревога владельцу `alert`/`alert_at`), `pos_branch_link` (группа терминалов
  филиала; ценовая категория одна на заведение, у интеграции), `pos_payment_link`, `pos_menu_link` (строка меню ↔ позиция iiko,
  `@@unique([integration_id, kind, external_id])`, FK с cascade на строку меню), `pos_stop_item` (по филиалу; `option_id`
  = остановленный размер, без него блюдо целиком; уникальность двумя частичными индексами в миграции). У переводов
  меню `stale`, у `file` `content_hash` и `from_pos`. «Работает» = `active` или `needs_reconnect` (`isPosLive`,
  `domain/pos-steps.ts`); `draft` и `disconnected` в заказах, меню и курьерах не участвуют.
- Отключение (`PosIntegrationService.disconnect`) интеграцию не удаляет: под блокировкой снимает связи, связи меню,
  стоп-лист и ключ, ставит `disconnected`; `pos_order` остаются (история передачи), ответ считает `unfinishedOrders`.
  Новый ключ после отключения начинает шаги заново на той же строке. Блокировка интеграции `pos/services/pos-lock.ts`
  (`pg_advisory_xact_lock` по id): её берут транзакции импорта меню, стоп-листа и отключения, импорт и стоп-лист под
  ней перечитывают статус; отключение ждёт до 10 с (`lock_timeout`), затем `409 pos_busy`. Тест на настоящем
  PostgreSQL `pos-lock.db.spec.ts` (идёт при заданном `DATABASE_URL`, в CI всегда).
- Импорт `PosMenuImportService`: чистый план `domain/menu-import-plan.ts`, затем одна транзакция; сбой оставляет меню
  и пишет код в `menu_import_error`, у работающей интеграции тревога владельцу (`PosAlertService`: `alert` и одно
  сообщение в чаты филиалов на эпизод), `pos_key_invalid` переводит `active` в `needs_reconnect`. Сопоставление по
  названию и скрытие блюд без пары только с `pairing: true` (включение, `POST /integrations/iiko/menu/rematch`);
  обычный импорт строки без связи не трогает. Пока интеграция работает, создание блюд, категорий и групп допов
  отвечает `409 pos_menu_locked` (`assertPosMenuOpen` в `product/services/pos-managed.ts`). Размеры → обязательная
  группа «Размер» (`size_group`/`size`). Фото `PosImageStore` (файл по sha256 в `uploads/image/products/pos`;
  `FileService.removeFile` и замена фото при импорте не удаляют файл с диска, пока на путь ссылается другая строка; замененное фото iiko стирается с диска после коммита импорта). Адрес фото из меню
  заведения не доверяется (SSRF): редиректы вручную с проверкой каждого шага, `IIKO_IMAGE_HOSTS`, только публичные IP
  (`isPublicAddress` в `infra/http/internal-request.ts`; имя проверяет `publicOnlyLookup` из `infra/http/public-lookup.ts`
  в агенте, соединение идёт на проверенный адрес), прокси из окружения выключен. Новый исходящий запрос по адресу
  из внешних данных делай так же. Вне production фото с адреса `IIKO_API_BASE_URL` (фейк iiko) проверку IP пропускают.
- Только чтение у связанных строк: `product/services/pos-managed.ts` (`posSourceLang`, `pos_managed_field`) в сервисах
  блюд, категорий и допов; `posMarker` даёт `pos` в ответах владельца.
- Стоп-лист `PosStopListService` (чистые правила `domain/stop-list.ts`); `GET /menu` и `POST /orders`
  (`assertNotStopped` после выбора филиала, `reason: stop_list`) читают `pos_stop_item`, скрытое в iiko исключают
  через `pos_link.hidden_in_pos` (`SHOWN_BY_POS` в `menu.service.ts`, `loadProducts` в заказе).
- Очередь `pos-sync` (`PosSyncQueue`): задания `menu` (один ожидающий на интеграцию) и `stop-list`, страховочный
  импорт раз в сутки в 04:00 Asia/Tashkent (`upsertJobScheduler`, `pos-menu-<id>`, `nightly: true`; при старте процесса
  ставится заново и заменяет интервал старой версии). Ночной импорт пропускает меню, чей хеш (`menuHash`: внешнее меню,
  язык, ценовая категория) равен `pos_integration.menu_hash` последнего импорта целиком (фото не скачалось = хеш не
  пишется); кнопка, включение и отказ по цене импортируют всегда. При `ORDER_QUEUES=off` работа идёт в запросе.
  Обработчик берёт одно задание за раз, но в каждом процессе pm2 свой: при нескольких процессах два импорта одного
  заведения могут совпасть, второй упрётся в уникальный индекс `pos_menu_link` и запишет `menu_import_error`.
- Вебхук `PosWebhookService`: `Authorization` против sha256 (`infra/http/webhook-secret.ts`, общий с ботом заведения),
  одинаковый 401, дедупликация событий в Redis (`pos:evt:<id>:<sha256 события>`, 24 ч). Ответ сразу после записи
  событий: события заказов идут заданием `event` в `pos-orders` (5 попыток), без очередей обрабатываются в запросе.
- Передача заказа: `pos_order` (одна строка на заказ, `state`: `queued | sending | sent | failed | needs_street |
  manual`, причина `error`, `alerted` — одна тревога на состояние) создаёт `OrderTransitionService` при `accepted` в той
  же транзакции, если филиал связан с работающей интеграцией; эффект `pos_job` ставит задание `push` в очередь
  `pos-orders` (имя и тип в `order/queue/order-queue.service.ts`, обработчик `PosOrderProcessor` в `pos`, как у
  `courier-cards`). Без очередей заказ остаётся `queued`.
- `PosOrderService`: сборка заказа чистой `domain/pos-order-draft.ts` по `pos_menu_link` (размер: `size_id` у связи
  опции, у позиции с одним размером у связи блюда; модификатор: `<itemId>/<groupId>/<modifierId>` в `external_id`),
  попытка с захватом условным `updateMany` (`state`, `attempts`), итог команды вебхуком, без него одно задание `check`
  через 60 с (`POS_COMMAND_CHECK_AFTER_MS`; команда ещё идёт = `pos_not_taken`),
  классификация `domain/pos-order-errors.ts` (повтор или сразу `failed`; 5 попыток, паузы 1–4 минуты), `confirm` после
  создания, один раз (`pos_order.confirmed_at`, захват условным `updateMany`). `401` переводит интеграцию в
  `needs_reconnect` (`PosAlertService.needsReconnect`: тревога `key_revoked` и каждый переход в ops-чат), `402/403/423` красят `checks`. Отказ приложения платформы (текст iiko
  называет приложение или ключи двух заведений отклонены за 10 минут без единого выданного маркера в процессе,
  `PosAlertService.keyRejected`) =
  `platform_misconfigured`: заведения не переподключаются, тревога в ops-чат. Ценовая категория заведения (в ней же импортированы
  цены меню) уходит в `deliveries/create`. Адрес не `city`: улица и дом сначала сопоставляются со строкой адреса (`domain/street-match.ts`
  по справочнику `PosStreetsCache`: города и улицы организации в Redis на сутки), иначе `needs_street`. Действия
  оператора `PosOrderController` (`/order/:id/pos/*`, право `orders`).
- Отказ iiko по цене (`pos_rejected_price`) ставит импорт меню сразу, по стоп-листу (`pos_rejected_stop_list`) — обновление
  стоп-листа (`PosOrderService.refreshFromPos`): касса впереди Xmenu, следующий гость увидит её цены.
- Статусы: чистая таблица `domain/pos-status-map.ts` (только вперёд, противоречие → журнал и тревога; `CookingStarted`
  → `preparing`, `CookingCompleted` → `ready`, доставка тоже проходит `preparing`),
  `PosOrderStatusService.apply` для вебхука (`DeliveryOrderUpdate/Error` в `PosWebhookService`, пишет
  `pos_order.pos_event_at`) и для проверки после тишины: задание `silence` (`PosOrderStatusService.silence`) ставится при
  `sent`, через 15 минут без событий один `deliveries/by_id`, без нового ещё один через час и всё; статус, которого не
  было в вебхуках, = тревога `statuses_late` и следующая проверка через 15 минут. Вторая проверка без нового публикует
  `order.attention { code: pos_silent }`; доска (`attention`) показывает `pos_silent` у переданного заказа в `accepted`/`preparing`,
  если с последнего события iiko (или с передачи) прошло 75 минут (`pos/domain/pos-silence.ts`, без колонки в БД). Событие после постановки откладывает
  задание при срабатывании (id задания из момента отсчёта, дубли склеиваются); при старте `rescheduleAll` ставит его
  заново всем переданным незавершённым заказам и снимает старые расписания `pos-poll-*`. Последний статус iiko
  меняется условным `updateMany` (одно событие учитывается один раз). Исполнитель `pos` в автомате заказа.
- Курьеры Xmenu: `completed` от `courier` у переданного заказа ставит `delivered_push: pending` и задание
  `delivered`: шаги по текущему статусу iiko (`domain/delivered-push.ts`: из `Waiting` `OnWay` и `Delivered`, из
  `OnWay` `Delivered`), по одному: захват `pending|on_way` → `on_way_sent|delivered_sent`, команда, итог вебхуком
  нужного статуса (`deliveredReported`) или одним `delivered-check` через 60 с, следующий шаг новым заданием; из
  недопустимого статуса ничего не шлётся, `delivered_push: failed` и тревога, без повторов. Курьеры iiko: `OwnCouriersGuard` (`courier/own-couriers.guard.ts`) на
  курьерских маршрутах и отчёте по курьерам → `409 pos_couriers_managed`; имя курьера iiko в `pos_order.courier_name`
  (гостю в `courier`). Отмена в Xmenu переданного заказа: только тревога (изменение после отправки не входит в MVP).
- Тревоги: `RestaurantNotifierService.alertPos` / `alertPosReconnect`, тексты `buildPosAlertText` в
  `order/notifications/order-messages.ts`. В списке заказов `posState`, `reminders.posFailed|posReconnect|posCouriers`.
- `POST /orders` у заведения с не-`draft` интеграцией требует `expectedTotal` (цены меняются с импортом).
- Тесты: ответы iiko подменяет `iiko/iiko-server.fake.ts` (HTTP-сервер в процессе), сервисы меню на
  `menu-prisma.fake.ts` (поддерживает `pos_*`, обратные связи `pos_link`, `AND`/`OR`, `notIn`), сервисы заказов на
  `services/pos-order.fake.ts` (заказ, интеграция и `pos_order` с условными обновлениями).

## Курьеры
Контракт: `docs/API.md`, «Курьеры»; спецификация `../docs/DELIVERY.md`. Модуль `courier`.
- Модели (`courier/models/courier.prisma`): `courier` (телефон и `telegram_user_id` уникальны только среди
  активных курьеров заведения: частичные уникальные индексы в миграции, в схеме простые `@@index`; отключённого можно
  добавить заново), `courier_invitation` (sha256 токена, 24 ч, одноразовое),
  `courier_shift` (частичный уникальный индекс «одна открытая смена на курьера» в миграции), `courier_card` (сообщение
  карточки на пару заказ–курьер); в `customer_order`: `courier_id`, `courier_assigned_at`, `courier_shift_id`,
  `door_problem`, `door_problem_reason`.
- Провайдер доставки: интерфейс `courier/provider/delivery-provider.ts`, адаптер `OwnCouriersProvider`. Апдейты бота
  заведения (`TelegramUpdateProcessor`) сначала идут в него (`CourierBotService`), остальное в проверку номера гостя.
  `setWebhook` бота заведения просит `message` и `callback_query`.
- `CourierAssignmentService`: назначение только курьеру на смене, до «Забрал» (`order_courier_locked` после), optimistic
  locking по `version`; назначение и окончание смены берут одну блокировку строки открытой смены (`lockOpenShift`,
  `SELECT … FOR UPDATE`; порядок блокировок: смена, потом заказ), тест на PostgreSQL `courier-shift-lock.db.spec.ts`. Отключение курьера (`CourierService.disable`) снимает незавершённые заказы (в пути → `ready`
  от `system`) и заканчивает смену.
- Карточка: чистая `courier/domain/courier-card.ts` (тексты и кнопки, данные кнопок `cr:<действие>:<r|w|p>:<uuid>`: несут ожидаемый статус заказа, `expectedFrom` в переходе, старая
  карточка → «Заказ уже изменился» и перерисовка), отправка и
  правка `CourierCardService` (не правится → новая карточка). Тексты бота: `courier/domain/courier-texts.ts` (в
  `BOT_TEXT_FILES`).
- Внешняя служба: адаптер `ExternalServiceProvider` (`handed_to_external` от `restaurant`, только без своего курьера:
  `order_courier_assigned`), поля `external_*` в заказе; отметка оплаты заказа с оплатой у двери (наличные или карта) и подсказки названий в
  `ExternalDeliveryService`.
- Таймеры доставки (`order/domain/delivery-timers.ts`): эффект `delivery_timers` после каждой смены статуса доставки
  удаляет задания заказа в очереди `delivery-timers` и ставит таймер нового статуса (`ready_at`, `picked_up_at`,
  `door_problem_at`; минуты из `organization_order_settings`); `DeliveryTimerProcessor` проверяет, что заказ ещё в том же
  эпизоде (`timerStillDue`), и пишет в чат филиала и курьеру.
- Наличные смены: `courier/domain/shift-cash.ts` (к сдаче = доставленные заказы смены с оплатой у двери, отмеченные купюрами,
  `cash_collected`), сверка один раз условным `updateMany` (`CourierShiftService.reconcile`).
- Оплата курьерам: `courier/domain/courier-pay.ts`, считается в `OrderTransitionService` при `completed` от курьера
  (`courier_distance_km`, `courier_pay`); ставка заведения в `organization_order_settings.courier_pay_*`, своя в
  `courier.pay_*`, маршруты ставок и отчёты только у владельца (`venue`, `reports`).
- Отчёты (`modules/report`): чистые сборщики `report/domain/*`, таблицы с заголовками на трёх языках `report-table.ts`
  (в `BOT_TEXT_FILES`), файлы `csv.ts` и `xlsx.ts` (XLSX собирается вручную из XML и `fflate`, без библиотеки таблиц), период
  `[from, to)` до 366 дней (`report-period.ts`).
- Тесты сервисов на фейке `courier/courier-prisma.fake.ts` с настоящим `OrderTransitionService`; общий сетап
  `courier/courier-setup.fake.ts`.

## Авторизация клиентов
Телефон + OTP (HMAC-хеш кода, TTL, лимит попыток, cooldown) через `SmsProvider`; refresh-токены с ротацией и
сессиями. `CustomerOtpService.issue()` не зависит от канала доставки (SMS или Telegram), лимиты по телефону общие.
Параметры и значения по умолчанию: `OTP_LENGTH`, `OTP_TTL_SECONDS`, `OTP_MAX_ATTEMPTS`, `OTP_COOLDOWN_SECONDS` (см. `.env.example`).
Длина кода приходит в `codeLength`; фронты читают её из ответа, своих констант у них нет.
`otp/request` шлёт код только гостям заведения, которое принимает заказы (`orderingProblem` из БД, иначе
`422 ordering_channel_disabled` / `ordering_not_published` без SMS). Название заведения попадает в любую SMS только
через `smsBrand` (`auth/services/sms-brand.ts`: одна функция очистки, неподходящее имя → «Xmenu»); все тексты SMS с
переменными для модерации Eskiz: `docs/SMS-TEMPLATES.md`, новый или изменённый текст SMS правит и его.
`initData` проверяется сроком `TELEGRAM_INITDATA_MAX_AGE_SECONDS`; `auth_date` в будущем сверх
`INIT_DATA_CLOCK_SKEW_SECONDS` тоже отказ (`telegram-init-data.service.ts`).
`TelegramInitDataService.verifyForTenant` проверяет `initData` из тела токеном бота заведения (иначе платформенным
`TELEGRAM_BOT_TOKEN`); заголовок `X-Telegram-Init-Data` проверяет `MiniAppAccessService` только ботом заведения.
Вход по `initData` (`POST /auth/customer/login`) только для клиента с уже привязанным `telegram_id`. Подтверждение в Mini
App (`instant`) нового номера кладёт Telegram-id в `registrationToken` (`tg`), `register` его привязывает.

Язык клиента: `customer.language` (`ru|uz|en`, null до первого входа), задаётся из языка запроса (`RequestCtx.lang`,
`resolveLang`) при регистрации и первом входе, меняется `PATCH /customers/me`. SMS-коды берут язык запроса
(`SMS_TEXT` в `customer-otp.service.ts`), уведомления клиенту `customerLangFor` (язык клиента, если заведение его
предлагает, иначе язык заведения) и `CUSTOMER_TEXTS` (`order/notifications/customer-messages.ts`). `Accept-Language`
разбирается с q-весами (`acceptedLanguages` в `infra/http/request-helpers.ts`).

## Уведомления гостю о заказе
Контракт: `docs/API.md`, «Уведомления гостю о заказе». Правила в `order/notifications/guest-notification.ts`, отправка
`CustomerNotifierService`, очередь `guest-notifications` (`GuestNotificationProcessor`, 5 попыток).
- Только заказы из Mini App: `POST /orders` пишет `channel` (`site` | `miniapp`), `guest_telegram_id` и
  `guest_telegram_bot_id` из проверенного `X-Telegram-Init-Data` (`MiniAppAccessService.check`). Заказ с сайта
  уведомлений не получает, `customer.telegram_id` для них не используется. SMS о статусе нет.
- Пишет бот заведения (`TelegramBotService.forTenant` + `TelegramClient`), только если это тот же бот
  (`telegramBotId`); платформенный `TelegramApiService` только для персонала и ops.
- Не доставлено (нет бота, бот сменён, 403, 400 chat not found, другой 4xx, повторы кончились): строка в лог с id
  заказа и причиной, отметка `customer.telegram_unreachable_at`/`_reason`; доставленное снимает отметку.

## Боты заведений и подтверждение номера через Telegram
Контракт и сценарии: `docs/TELEGRAM_VERIFICATION.md`.
- `TelegramBotService` (`modules/telegram`): `GET/PUT/DELETE /telegram-bot` из админки. Таблица
  `organization_telegram_bot` (одна строка на заведение, `telegram_bot_id` уникален), токен зашифрован
  `PAYMENT_CONFIG_KEY`, `PUT` требует https `PUBLIC_API_URL`. Webhook `POST /telegram/bot/:botKey/webhook`
  (`botKey` = id строки, не slug): в БД sha256 секрета (`webhook_secret_hash`, `infra/http/webhook-secret.ts`), заголовок
  хешируется и сравнивается за константное время. Вебхук после секрета и отметки `update_id` (`claimUpdate`) кладёт апдейт
  в очередь BullMQ `telegram-update` и сразу отвечает 200; обработка (`TelegramUpdateProcessor`, 3 попытки) идёт в фоне,
  сбой постановки в очередь → 503. `DELETE /telegram-bot` → 200 `{ connected: false, leftOnBot }`: имя, описания и
  команды остаются у бота (не сбрасываем), кнопка меню возвращается к стандартной. `TelegramClient` не
  кладёт токен в ошибки: логируй через `telegramErrorText(e)`. Токен, который не расшифровывается (сменён `PAYMENT_CONFIG_KEY`,
  повреждён), даёт `platform_misconfigured` (`telegram_bot`) с причиной в логе, а не 500; `DELETE` при этом работает. Адрес
  вебхука (с `botKey`) в ответы владельцу не попадает, только в лог при подключении.
- `TelegramBotProfileService` (`modules/telegram`): автонастройка бота заведения (имя, описания, `/start`, кнопка меню Mini App) по
  профилю из `organization_telegram_bot.profile` или дефолтам из данных заведения (`domain/bot-profile.ts`); `PUT
  /telegram-bot` применяет её после подключения, `PUT /telegram-bot/profile` и `POST /telegram-bot/sync` вручную. Кнопка меню
  и кнопка `/start` следуют режиму доставки (`miniAppUrl` в `domain/bot-profile.ts`: `site` → стандартная кнопка и `/start`
  без кнопки; иначе `https://<primaryDomain>` или `DELIVERY_URL_TEMPLATE`); `syncMenuButton` (не бросает, шлёт полное
  состояние) вызывают смена режима (`PublicationService.setChannels`), смена slug и `TenantDomainService` при
  подтверждении и удалении подтверждённого домена. Пункты независимы, итог в `sync_result`. Аватар не меняется (нет метода в Bot API).
- `TelegramVerificationService` + `TelegramBotWebhookController` (в `auth`), клиентские `POST
  /auth/customer/telegram/start` и `/status`. Режимы: Mini App (`instant`, сессия привязана к Telegram-пользователю
  из `initData`, вход выдаётся в `status` один раз) и сайт (`code`, код приходит в чат только при совпадении номера,
  дальше обычный `otp/verify`). Сессии в Redis (`tgv:*`, `TELEGRAM_VERIFY_TTL_SECONDS`). Контакт принимается только
  если `contact.user_id == from.id`.
- Код из бота выдаёт `CustomerOtpService.issue()` (тот же хеш, попытки и лимиты по телефону, что у SMS).
- Вход завершает `CustomerAuthService.completeVerifiedPhone` (общий для SMS и Telegram). `telegram/status` с `code_sent`
  отдаёт `codeLength` (`cfg.otpLength`, как `otp/request`).
- Уведомления о заказах персоналу филиала по-прежнему идут через платформенного бота (`telegram-orders.controller.ts`);
  гостю пишет бот заведения (раздел «Уведомления гостю о заказе»).

## Авторизация владельцев (staff)
Контракт, ошибки и лимиты: `docs/API.md`. Код: `StaffAuthService` (регистрация и вход),
`StaffSessionService` (сессии), `StaffLoginThrottleService` (блокировка), `StaffAuthEventService` (аудит в
`staff_auth_event`).
- Сессии: access JWT (`JWT_ACCESS_TOKEN_*`) и непрозрачный refresh-токен, хеш в `staff_session` (модель в
  `user/models/staff-session.prisma`). `POST /auth/refresh { refreshToken }` ротирует (повтор после 30 с отзывает
  вход), `POST /auth/logout { refreshToken }` → 204 отзывает вход. Access-токен несёт `sid` (= `family_id` входа);
  завершённый вход попадает в Redis-денилист `staff:sid:revoked:<sid>` на срок жизни access, стратегия
  `AccessTokenUserStrategy` его проверяет, токен без `sid` не принимается. `req.user.sid` = текущий вход.
- Сессии (`StaffSessionsController`, `StaffSessionService`): `GET /auth/sessions` (устройство и браузер из User-Agent,
  `user-agent.ts`, IP с маской), `DELETE /auth/sessions/:id` (чужой → 404), `DELETE /auth/sessions` (все, кроме
  текущей), `revokeAllForUser`. Столбца «последняя активность» нет: берётся `created_at` текущей строки входа.
- Пароль (`StaffPasswordService`): `POST /auth/password/forgot` одинаков для известного и неизвестного номера (тот же
  `otp.issue` и лимиты, у неизвестного пустая доставка, SMS у известного уходит без ожидания), код привязан к номеру
  (`sotp:pwreset:<phone>`), `POST /auth/password/reset` отзывает все входы, `POST /auth/password/change` (текущий пароль,
  лимит попыток) отзывает все, кроме текущего. Старого `PUT /user/change-password/:id` нет. Тесты на единообразие
  ответа и отзыв сессий: `staff-password.service.spec.ts`.
- Перебор номеров закрыт: `POST /auth/register` для зарегистрированного номера отвечает так же, как для свободного (тот же
  ответ, лимиты и время). Заявка помечается `existing`, вместо кода уходит SMS «У вас уже есть аккаунт» (`requestNotice`),
  `check-code` для неё всегда `invalid_code`. Пауза и лимиты по номеру ведутся по цели (`purpose`: `register`, `pwreset`)
  и не смотрят на аккаунт. Тесты: `staff-enumeration.spec.ts`, `otp-rate-limits.spec.ts`. Значения лимитов
  (`OTP_PHONE_HOURLY_LIMIT`, `OTP_PHONE_DAILY_LIMIT`, `OTP_IP_HOURLY_LIMIT`, `STAFF_REGISTER_IP_HOURLY_LIMIT`) из окружения,
  по умолчанию боевые.
- `POST /auth/register` ничего не пишет в БД: заявка (с bcrypt-хешем пароля владельца, 8–72 символа) ждёт в Redis
  под случайным `registrationId` 30 минут. `check-code {registrationId, code}` создаёт user и organization в одной
  транзакции; «хвост» старой схемы (`isActive=false`) переиспользуется. Код привязан к заявке, а не к номеру: вторая
  регистрация на тот же номер не может перехватить первую.
- Код выдаёт `CustomerOtpService` со `scope: 'staff'` (ключи `sotp:*`, свои лимиты, те же `OTP_*`), доставка через
  `SmsProvider`. `SMS_PROVIDER=console` и `OTP_DEV_MODE` в production не стартуют.
- Вход: лимит по IP и две нарастающие блокировки (`StaffLoginThrottleService`): пара «номер + IP» строгая, номер
  целиком с любых IP мягче (порог выше, блокировка короче), так чужой не держит владельца без входа; успешный вход
  обнуляет только свою пару, сброс пароля все счётчики номера (поколение номера в ключах пар). Числа: `docs/API.md`,
  «Лимиты». Единый `401 invalid_credentials` и одна bcrypt-проверка на любую неудачу (фиктивный хеш для неизвестного номера).
- Access-токен владельца: только HS256, `aud` `xmenu:staff`, `iss` `xmenu` (`STAFF_TOKEN` в `auth/jwt.service.ts`, подпись в
  `AuthModule`, проверка в `AccessTokenUserStrategy`); токен гостя и токен с другим алгоритмом не принимаются;
  `JWT_ACCESS_TOKEN_SECRET` в production не короче 32 символов (`staffAuthEnvIssues`).
- Токены staff принимаются только для существующего пользователя с `isActive=true` и активной строкой в
  `organization_member` (роль читается из БД на каждом запросе); хеш пароля не уходит в ответы.
- IP клиента: `trust proxy` из `TRUST_PROXY` (`infra/http/trust-proxy.ts`, по умолчанию `loopback`), прокси передаёт `X-Forwarded-For`.
- Владение данными: организация из `requireStaffOrganizationId(req)`; меню проверяется фрагментами из
  `product/services/menu-ownership.ts`; чужой id в пути или в теле → 404. Новые эндпоинты админки делай так же.

- Критичные действия владельца только со step-up: `@StepUp(action)` (`auth/step-up/step-up.decorator.ts`) на платёжных
  ключах, боте заведения, ключе и отключении iiko, удалении заведения и аккаунта, отметке «деньги возвращены вручную»,
  приглашении и отзыве оператора, добавлении и проверке своего домена, смене slug (`PUT /organization/:id/slug`).
  `POST /auth/step-up { password, action }` → токен на 5 минут (HS256, `STAFF_STEP_UP_SECRET`, `aud` `xmenu:step-up`,
  привязан к `sub` и `sid` входа и к действию `act`; 5 неверных паролей за 15 минут на пользователя, блокировку входа
  не трогает), заголовок `X-Step-Up-Token`. `StepUpGuard` (глобальный, после `StaffAccessGuard`, в `main.ts` и
  `createHttpApp`) без токена этого действия → `403 step_up_required` с `details.action`.
  `StepUpAuditInterceptor` после успеха пишет `staff_<action>` в `staff_auth_event` (без значений) (`OwnerSecurityNotifier`; SMS владельцу нет:
  DevSMS шлёт только коды). Новое критичное
  действие: `@StepUp` и строка в `STEP_UP_EXPECTED` в `staff-access.matrix.spec.ts`; в HTTP-спеках токен даёт
  `stepUpToken(userId, action)` из `http-app.fake.ts`.
- Чат филиала для заказов только привязкой (`BranchChatBindingService` в `order`): `POST /branch/:id/telegram-chat/code`
  (код 8 символов, 10 минут, в Redis sha256, один на филиал), `/bind КОД` в группе платформенному боту
  (`TelegramOrdersController` читает `message`, лимит 5 за 10 минут на чат), `DELETE /branch/:id/telegram-chat`.
  `telegramChatId` в DTO филиала нет (лишнее поле → 400).

## Сотрудники и права
Контракт и матрица маршрутов: `docs/API.md`, «Сотрудники и права».
- Роли `owner` и `operator` в `organization_member` (модель в `user/models/organization-member.prisma`: `user_id`
  уникален, один пользователь в одном заведении; `@@unique([organization_id, phone])`). Колонки `organization.owner_id`
  нет: владелец заведения = строка с `role = owner`, её создаёт `OrganizationService.create` при регистрации.
  `toStaffUser` берёт заведение и роль из membership (`STAFF_USER_INCLUDE`) и отдаёт `role` и `permissions`.
- Права: `auth/access/permissions.ts` (`ROLE_PERMISSIONS`). Каждый не-`@Public` маршрут несёт `@StaffAccess(право,
  { orgParam? })` на методе (не на классе); `StaffAccessGuard` (глобальный, после `AccessTokenUserGuard`, в `main.ts`
  и `createHttpApp`) без правила отвечает 403, без права у роли 403, чужой id заведения в `orgParam` 404.
  `@PlatformAdminRoute()` отдаёт решение `PlatformAdminGuard`. Новый маршрут: правило в коде и строка в `EXPECTED`
  в `auth/access/staff-access.matrix.spec.ts` (иначе тест красный); матрицу в `docs/API.md` пишет `npm run openapi`
  (`collectRoutes`, `renderAccessMatrix` в `auth/access/route-rules.ts`), в OpenAPI поле `x-permission`.
- Курьеров добавляет, правит, приглашает и отключает только владелец (`couriers.manage`); оператор видит список
  (`couriers`), назначает (`orders`) и ведёт смены (`shifts`). Пороги напоминаний оператор получает в `GET /order`
  (`reminders`), `/order-settings` ему закрыт.
- Приглашение оператора: владелец `POST /organization/:id/staff` (24 ч, ничего не отправляет; всегда `202` без тела,
  занятый номер молча не получает приглашения, до 10 открытых на заведение, `429 too_many_invitations`), оператор
  `POST /auth/invitation/code` (одинаковый ответ для любого номера, цель кода `invite`) и `/accept` (`StaffInvitationService`:
  user и активация membership в одной транзакции, условный `updateMany`). Приглашения одного номера сериализует
  `pg_advisory_xact_lock`. Отключение (`StaffService.disable`): membership `disabled`, `user.isActive = false`,
  `revokeAllForUser`; владельца отключить нельзя.
- Жизнь аккаунта владельца: `DELETE /user/:id` владельцу заведения → `409 owner_has_organization`; `DELETE
  /organization/:id` в своей транзакции удаляет пользователей заведения без другого membership, их `sid` после коммита
  уходят в денилист (`StaffSidDenylist`, `auth/session`: отдельный модуль, его импортирует `OrganizationModule`, а
  `AuthModule` импортирует `OrganizationModule`), номер свободен для новой регистрации.

## Что нужно построить
- Адаптеры внешних служб (Noor, Yandex, Millennium) по мере доступа к API.
- Уведомления о заказах персоналу через бота ресторана (пока идут через платформенного бота из env).
- История старых slug с редиректом.
- Роли сотрудников для отдельного приложения (курьеры, официанты, менеджеры). Таблица `employee` есть, не используется
  (операторы админки живут в `organization_member`, раздел «Сотрудники и права»).
- Касса iiko: проверка на живом iiko (`../docs/IIKO.md`, «Перед пилотом»). Другие кассы позже.
- Позже: фискальные чеки, промокоды (поле `discount` всегда 0), заказ ко
  времени, меню по филиалам, ротация `PAYMENT_CONFIG_KEY` (принятый риск S-12, `../audit/SECURITY.md`, раздел 7).

## Известные долги
- Сессии владельцев: «последняя активность» в списке сессий = последний refresh (запросы между refresh не пишутся в БД).
- Загрузки (`MulterStorage`) принимают только изображения (JPEG, PNG, GIF, WebP по содержимому, до `UPLOAD_MAX_BYTES`) и
  пишут на диск после проверки. Каждый интерцептор multer задаёт `limits: uploadLimits(файлов)` (`multer-upload.ts`:
  файлы, размер, поля, части); новый маршрут загрузки тоже. Но при 404 владельца в `PUT /organization`, `POST/PATCH /product…` файл, уже записанный
  валидатором, остаётся на диске без записи в БД.  Отдача делает любой не-образ `attachment` + `sandbox`.
- Ревалидация: ключ задания `revalidate-{target}-{route}-{tenantId}`, цели QR и сайт доставки (`docs/REVALIDATE.md`);
  в очередь идут tenantId, route, oldSlug, актуальный slug читается при выполнении; при заданном адресе цели и пустом
  секрете production не стартует (`revalidate-config.ts`); без `CLIENT_REVALIDATE_URL` задания клиенту не ставятся. В
  `GET /application` читать могут только id из `PLATFORM_ADMIN_USER_IDS`.
- Кэш тенанта и настроек заказа в памяти процесса (30 с): после `PUT` другие процессы API видят старые имя, slug,
  язык, валюту и `courier_mode` до 30 с. `is_active` через API не меняется (только в БД), сброса для него нет.
- Форматирование и линт блокируют CI (`npm run format:check`, `npm run lint`; должны проходить без ошибок и предупреждений).
  Prettier по `.prettierrc`, `npm run format` перед коммитом; `lint:fix` только для автоисправляемого. `eslint-disable` на
  весь файл не используем; строчные исключения только с причиной в комментарии. Послабления правил лежат в
  `eslint.config.mjs` с обоснованием (`no-explicit-any` выключен для старого кода; в `*.spec.ts`, `*.fake.ts` и `test/` выключены
  `no-unsafe-*`, `require-await`, `unbound-method`; аргументы с `_` в начале разрешены неиспользуемыми). Типы на границах
  (`@Req()` на маршрутах владельца: `StaffRequest` из `infra/http/request-helpers.ts`; `catch`: `errorMessage`/`errorStack` из
  `infra/helper/error-text.ts`) вместо `any`.
- Массовый коммит форматирования (`style: format with prettier`) записан в `.git-blame-ignore-revs`; чтобы `git blame`
  его пропускал: `git config blame.ignoreRevsFile .git-blame-ignore-revs` (GitHub читает файл сам).
- `.gitattributes` (`eol=lf`): рабочая копия, выгруженная раньше с `core.autocrlf=true`, остаётся в CRLF, пока файлы не
  перевыгрузить (`git rm --cached -r . && git reset --hard` на чистом дереве); иначе prettier видит `␍`.

## Продакшен
Docker Compose на одном сервере, снаружи Caddy (TLS, `api.xmenu.uz` → `api:4000`). api в двух сетях compose:
`edge` (Caddy, фронты, выход в интернет) и `data` (`internal: true`, PostgreSQL и Redis; фронтов в ней нет), схема в
`../infra/docker-compose.prod.yml` и корневом `CLAUDE.md`, «Продакшен». Образ собирается на сервере (`Dockerfile`, Node 22, Debian slim), `.dockerignore` не пускает в
контекст `.env`, `node_modules`, `dist`, `uploads`, тесты и фейки.
- Цели `Dockerfile`: `runtime` (по умолчанию: `node dist/main`, пользователь `node`, только production-зависимости и
  сгенерированный Prisma-клиент, `prisma generate` при сборке) и `migrate` (разовый контейнер с Prisma CLI:
  `prisma migrate deploy`). `CHECKPOINT_DISABLE=1` задан в образе (стадии `base` и `runtime`), не в `api.env`: проверка
  обновлений Prisma выключена и в `migrate` без интернета. Приложение миграции при старте не применяет: сначала `docker compose run --rm migrate`, потом
  перезапуск `api`. Миграции только после бэкапа (`pg_dump` в файл с датой, файл не пустой).
- Порт `4000` (`PORT` задан в образе). `HEALTHCHECK` образа ходит в `GET /health`. Проверки: `GET /health` (жив процесс,
  без базы и Redis), `GET /health/ready` (база и Redis, иначе `503`), контракт `docs/API.md`, «Служебные маршруты».
- Загрузки: том на `/app/uploads` (владелец `node`), отдаются с корня сайта; `PUBLIC_FILES_URL` = публичный адрес API.
- Переменные запуска: весь `.env.example` (production проверяется `validateEnv`, без ошибок не стартует; проверка без
  запуска в контейнере: `node dist/config/env/check-env.cli.js`). Для Docker важны: `NODE_ENV=production`,
  `DATABASE_URL` (хост сервиса базы), `REDIS_URL` (`redis://:<пароль>@redis:6379`: Redis с паролем, адрес собирает
  `../infra/scripts/gen-secrets.sh`; пароль из него берут и `RedisModule`, и BullMQ через `bullConnection()`,
  тест `infra/redis/bull-connection.spec.ts`), `TRUST_PROXY` (адрес Caddy в сети `edge` compose или
  `uniquelocal`, иначе все гости получат IP Caddy и общие лимиты), `NEXT_PUBLIC_URL=http://qr:3000` и
  `CLIENT_REVALIDATE_URL=http://client:3000/api/revalidate` (ревалидация по внутренней сети, не через Caddy),
  `PUBLIC_API_URL=https://api.xmenu.uz`, `PLATFORM_DOMAIN=xmenu.uz`, `DELIVERY_URL_TEMPLATE=https://{slug}.xmenu.uz`.
- Сертификаты: поддомены `{slug}.xmenu.uz` под одним wildcard-сертификатом `*.xmenu.uz` (DNS-01 через Cloudflare,
  API не спрашивается); свои домены заведений: on-demand TLS Caddy с вопросом к API `GET /internal/tls/allow?domain=…`
  (200 только для `{slug}.PLATFORM_DOMAIN` и подтверждённого домена активного заведения, отвечает только изнутри сети,
  без заголовков прокси: `tenant/internal-tls.controller.ts`, `infra/http/internal-request.ts`). Полный Caddyfile:
  `../infra/caddy/Caddyfile` (корневой репозиторий), сокращённо:

  ```caddyfile
  {
  	on_demand_tls {
  		ask http://api:4000/internal/tls/allow
  	}
  }
  api.xmenu.uz {
  	respond /internal/* 404
  	request_body {
  		max_size 10MB
  	}
  	reverse_proxy api:4000
  }
  *.xmenu.uz {
  	tls {
  		dns cloudflare {env.CF_API_TOKEN}
  	}
  	reverse_proxy client:3000
  }
  https:// {
  	tls {
  		on_demand
  	}
  	reverse_proxy client:3000
  }
  ```
  Caddy передаёт исходный `Host` и ставит `X-Forwarded-For`, `-Proto`, `-Host`; `api`, `dashboard`, `qr`, `app`
  (редирект на `qr`) описаны отдельными сайтами, зарезервированные имена из `RESERVED_SLUGS` под `*.xmenu.uz` отдают
  404 (список в Caddyfile ведётся вручную), всё прочее идёт в `client`. `TRUST_PROXY` = фиксированный адрес Caddy в
  сети `edge` (`172.30.0.10`, `../infra/docker-compose.prod.yml`).
- `.github/workflows/deploy.yml` (старый деплой через SSH, `git pull` и pm2) запускается только вручную и под Docker не
  переделан; не запускай его.
- Прод не стартует с `SMS_PROVIDER=console` или `telegram` (аудит S-01), `OTP_DEV_MODE`, пустым `REVALIDATE_SECRET`, `DOMAIN_VERIFY_SKIP=true`, без
  `PLATFORM_DOMAIN`, с `TELEGRAM_API_BASE_URL` не на `https://api.telegram.org`, без https `PUBLIC_API_URL` и
  `DELIVERY_URL_TEMPLATE` (с `{slug}`), без годного `PAYMENT_CONFIG_KEY`, с неразбираемым `TRUST_PROXY`, без учётных
  данных выбранного SMS-провайдера (у devsms ещё официальный https-хост и секрет вебхука от 32 символов), без `SMS_DAILY_LIMIT_PLATFORM` и `SMS_DAILY_LIMIT_TENANT`, с коротким
  `JWT_ACCESS_TOKEN_SECRET`, без ключей VAPID `WEB_PUSH_*` (`validateEnv`). `/docs` в production не публикуется без `SWAGGER_ENABLED=true`. Перед первым запуском: staging, бэкапы по расписанию, чек-лист
  безопасности (корневой `CLAUDE.md`, очередь, п. 6).

## Ошибки
Контракт: `docs/API.md`, «Ошибки»; список кодов `docs/ERRORS.md` (генерируется).
- Одна форма для обоих контуров: `{ code, message, status, fields?, retryAfter?, details?, requestId }`. Пишет её
  глобальный `AppErrorFilter` (`infra/errors/app-error-filter.ts`); `configureErrorHandling` (`infra/errors/configure.ts`)
  подключает его, `requestIdMiddleware` (`X-Request-Id`), парсеры тела (битый JSON → `invalid_body`) и пайп валидации
  в `main.ts` и в `createHttpApp` для HTTP-спеков. Своих фильтров на контроллерах нет.
- Коды только из реестра `infra/errors/error-codes.ts` (`ERROR_CODES`: статус, сообщение по умолчанию, когда, какие
  ключи `details` можно отдавать; лишние ключи фильтр отбрасывает с warn в лог). Бросаем только
  `AppException(code, { message?, details?, fields?, retryAfter?, cause? })`; Nest-исключения в коде не используем.
  Код не переименовывается и не используется повторно: новый смысл = новый код, старый получает `deprecated`.
- `message` для разработчика, по-английски, без имён переменных, путей, текстов исключений и ответов сервисов.
  Внутренняя причина в `cause` (уходит только в лог с `requestId`). Исключения фреймворка сохраняют статус, но не
  текст; прочее → `500 internal_error`.
- Каждый ответ с ошибкой пишет одну строку в лог (`[requestId] МЕТОД шаблон-маршрута статус code`): 4xx `warn`, 5xx `error` со
  стеком; без тела запроса, телефоны в причине маскирует `maskPhones` (`infra/helper/error-text.ts`).
- Функция выключена настройкой платформы: `platformMisconfigured(feature, cause)` → `503 platform_misconfigured`,
  `details.feature` (`MisconfiguredFeature`).
- `npm run check:user-texts` (`src/tools/user-texts`, шаг CI): строки внутри `new …Exception(…)` и `{ field, message }`,
  файлы текстов бота и SMS (`BOT_TEXT_FILES`), `errorMessage`/`errorStack`/`telegramErrorText` вне вызова логгера.
  Исключения по файлам с причиной: `ERROR_TEXT_ALLOWED` (ops-чат платформы, сам фильтр). Новый файл с текстами бота
  добавь в `BOT_TEXT_FILES`.

## Бюджет SMS
`SmsBudgetService` (`sms/sms-budget.service.ts`): суточные потолки SMS платформы и заведения в Redis, сутки по
Asia/Tashkent. `SMS_PROVIDER` отдаёт `BudgetedSmsProvider` поверх выбранного провайдера, так любая SMS проходит
потолки; `send(phone, text, { tenantId })` считает и в потолок заведения (коды гостей, эскалация филиалу), без
`tenantId` только в платформенный (владельцы). На пороге предупреждения и сверх потолка по одной тревоге в ops-чат за
сутки на потолок; сверх потолка `429 sms_limit` (`retryAfter` до полуночи по Ташкенту), `CustomerOtpService` отдаёт его
как есть. Отправка без ожидания (сброс пароля, приглашение) проверяет потолок заранее `assertAvailable()` для любого
номера; эскалация при потолке пишет в ops-чат и не падает. Без переменных (только вне production) потолков нет.

## SMS
Тексты и их длины: `docs/SMS-TEMPLATES.md`; контракт `docs/API.md`, «Вход клиента» и «Служебные маршруты».
- Провайдер выбирает `SMS_PROVIDER` (`sms/sms-config.ts`: `resolveSmsProviderName`, `isSmsConfigured`, `smsEnvIssues`):
  `eskiz` (после договора; значение по умолчанию в production), `devsms` (временно, до Eskiz; только коды), `telegram` (коды
  в общий чат команды) и `console` (лог). `telegram` и `console` в production не стартуют (аудит S-01).
- Каждый провайдер реализует `SmsTransport` (`providers/sms-provider.interface.ts`); снаружи только `SMS_PROVIDER` =
  `BudgetedSmsProvider`: потолки (`SmsBudgetService`), строка `sms_message` до отправки (`SmsMessageStore`), ответ
  провайдера в строку, при отказе отметка и тревога. `send(phone, text, { purpose, tenantId?, idempotencyKey?,
  template?, otp? })`: `purpose` (`guest_otp`, `staff_otp`) обязателен; код OTP каждый раз новое сообщение;
  `template` (текст с `{code}`, `{brand}`) единственная форма текста, которую видит ops-чат; `otp` (`code`, `kind`:
  `confirm | reset | register | login`, `brand`) у каждой SMS с кодом, его читает devsms (текст он игнорирует).
  Не-OTP SMS нет: «у вас уже есть аккаунт» (`CustomerOtpService.requestWithoutDelivery`: код-пустышка, пауза и лимиты
  как у обычной регистрации, ничего не уходит), уведомление владельцу и SMS филиалу не отправляются (шаг эскалации 120 с
  пишет в ops-чат). Отличить занятый номер при регистрации можно по времени ответа и по сбою провайдера; принято.
- devsms (`providers/devsms-sms.provider.ts`): `POST /api/sms/send` с `Authorization: Bearer`, `type: universal_otp`,
  `template_type` по `kind` (1 подтверждение, 2 сброс пароля, 3 регистрация, 4 вход), `service_name` (`devsmsServiceName`:
  название без апострофов и прочего, 2–50 символов, иначе `Xmenu`), `otp_code`, `callback_url` при секрете и https
  `PUBLIC_API_URL`; телефон без «+». Ключа идемпотентности у этого вызова нет, поэтому повторов нет вообще (обрыв →
  `unavailable`, гость просит новый код). Отказ названия (403, `charged: false`) один раз повторяется с `Xmenu`: 20 отказов
  подряд приостанавливают OTP на сутки (403 `blocked_until` → `forbidden`, код `otp_suspended`), принятое название
  обнуляет счёт. Таймаут 10 с, редиректов нет. Ошибка только `SmsProviderError` (`reason`: `auth`, `payment`, `forbidden`,
  `content_blocked`, `limit`, `rejected`, `unavailable`; повторять имеет смысл только `unavailable`; нехватка баланса
  приходит как 400 → `rejected`, о балансе предупреждает суточная проверка), ошибку axios с ключом не логируем и не
  пробрасываем. `delayed` всегда `false`.
- Гостю и владельцу любая ошибка провайдера → `503 sms_unavailable` (`CustomerOtpService`, ожидание 12 с). Тревоги
  `SmsAlertService`: одна на причину в час (Redis `sms:alert:*`), `auth`/`payment`/`forbidden`/`content_blocked` и лимит
  ключа (`KEY_*`); при `payment` сразу читается баланс.
- Статусы: вебхук `POST /sms/devsms/:secret` (`SmsDeliveryReportService`): секрет за константное время, иначе 404;
  из тела только `sms_id`, статус из `GET /api/sms/status`, запись `updateMany` по `provider_id`. Приходит ли отчёт для
  universal OTP, документация DevSMS не говорит (проверить на живом ключе).
- `sms_message` (`sms/models/sms-message.prisma`): без телефона и текста; `organization_id` с `SetNull`; срок 90 дней в
  `privacy-retention`. Задача `sms-daily` (09:00 Asia/Tashkent, `sms-daily.queue.ts`): строка `sms day: …` по назначениям
  и при devsms `GET /api/balance` (ниже `SMS_BALANCE_ALERT_THRESHOLD` → тревога). Других запросов баланса нет, кроме
  реакции на отказ по оплате.
- Каждый текст SMS в одну часть (70 символов UCS-2, 160 GSM-7) с самым длинным `smsBrand` кириллицей: `sms-parts.spec.ts`.

## Лимиты заказов гостя
`POST /orders` в транзакции записи, под блокировкой строки заведения (`UPDATE … order_seq`): незавершённые заказы гостя
не больше меньшего из `maxActiveOrders` заведения и `ORDER_ACTIVE_LIMIT_PER_CUSTOMER` (`429 too_many_active_orders`),
заказы за последний час не больше `ORDER_HOURLY_LIMIT_PER_CUSTOMER` (`429 rate_limited`); `order/domain/order-limits.ts`.

## Персональные данные
Контракт: `docs/API.md`, «Удаление аккаунта гостя и сроки хранения»; факты для юриста: `../docs/PRIVACY-FACTS.md`.
- ПДн гостя знает один файл `customer/services/customer-anonymizer.service.ts`: столбцы заказа (`ORDER_PII_CLEARED`/
  `ORDER_HAS_PII`: `phone`, `comment`, `address_snapshot`, `guest_telegram_*`, `door_problem_reason`, `refund_note`),
  условные в `clearOrderPii` (`cancel_reason` кроме кодов `SYSTEM_CANCEL_REASONS` из `order-state-machine.ts`, причина
  `restaurant` в `order_status_event.note`, текст после `refund_manual_done:`, `pos_order.street_id`/`house`) и гостя
  (`GUEST_PII_CLEARED`, `anonymizeGuests`: адреса и сессии удаляются). Их зовут `DELETE /customers/me`
  (`GuestDeletionService`), задача сроков и скрипт `npm run privacy:delete-guest` (по умолчанию пробный запуск,
  `--apply` пишет). Состав, суммы, статусы, даты и коды заказа остаются. Новый код причины отмены или заметки
  журнала, который пишет платформа, добавь в `SYSTEM_CANCEL_REASONS`, иначе обезличивание его сотрёт.
- После удаления гостя (коммит) его живые `sid` идут в денилист `sid:revoked:<sid>` (`customer-sid-denylist.ts`, общий
  с `CustomerSessionService`), токен сразу 401; id обезличенных заказов (удаление и задача сроков) уходят в очередь
  `guest-message-erasure` (`GuestMessageErasureQueue` ставит по имени очереди, обработчик в `privacy`): карточка чата
  филиала и карточки курьеров правятся на «Данные гостя удалены» (best effort, повтор только при 429, 5xx, обрыве).
  Новое сообщение бота с ПДн гостя хранит свой `message_id` и правится там же.
- Ежедневная задача `privacy-retention` (`modules/privacy`, 03:00 `Asia/Tashkent`, `upsertJobScheduler` с `pattern` и
  `tz`): заказы в любом статусе старше `ORDER_PII_RETENTION_DAYS`, гости без входа и заказов дольше того же срока
  (`inactiveGuest`), `staff_auth_event` и `customer_auth_event` старше 90 дней,
  истёкшие `staff_session` и `customer_session` (7 дней), `sms_message` старше 90 дней, `application` старше `APPLICATION_RETENTION_DAYS`, мёртвые `staff_push_subscription`; пакетами, идемпотентно.
- Правило: новое поле с ПДн = обезличивание в `CustomerAnonymizerService` (список `ORDER_PII_CLEARED`/`ORDER_HAS_PII`,
  `clearOrderPii` или `GUEST_PII_CLEARED`) **и** срок хранения в `privacy`, в том же PR. Читатели таких полей допускают `null`.
- Отметку о согласии с политикой бэкенд не хранит (ждёт решения юриста).
- `DELETE /organization/:id` удаляет заведение каскадом, вместе с заказами (проверено на PostgreSQL:
  `organization-delete.db.spec.ts`). При незавершённых заказах (`ACTIVE_STATUSES`) `409 has_active_orders`; проверка в
  транзакции с `FOR UPDATE` строки заведения; ночной импорт iiko (`pos-menu-<id>`) снимается после коммита.

## Лимиты публичных POST
Ключ любого лимита по IP строит `rateLimitKeyIp` (`infra/http/request-helpers.ts`): IPv4 как есть, IPv6 по /64 (один абонент владеет всей /64); в журналы и сессии идёт полный адрес `ctx.ip`. Новый лимит по IP берёт `rateLimitKeyIp(ip)`, не сырой адрес.
`PublicRateLimitGuard` (`infra/http/public-rate-limit.ts`, глобальный `APP_GUARD`): POST к `@Public()` маршрутам по IP через
`RateLimitService`; `@PublicRateLimit` добавляет строже (`/application`), `@SkipPublicRateLimit` снимает (вебхуки Click,
Payme, Telegram). Новый публичный POST с `@Public()` попадает под общий лимит сам; вебхук провайдера пометь Skip.
CORS `origin: true` оставлен осознанно, обоснование в `docs/API.md`.

## Правила
- Никаких захардкоженных кодов и секретов. Не логируй токены ботов, ключи провайдеров, OTP-коды.
- Вебхуки оплаты идемпотентны, подписи проверяются ключом именно этого тенанта.
- Любое изменение меню или slug вызывает ревалидацию QR (`revalidate-queue`, ключи заданий: `docs/REVALIDATE.md`).
- Новые эндпоинты с DTO и Swagger; изменение контракта обновляет `docs/*_API.md` в том же коммите.
- DTO и тело запроса не раскладываются в `prisma.*.create/update/upsert` (`...dto`, `data: dto`, приведение к
  `Prisma.*Input`): `data` собирается явным списком полей (аудит B-01: вложенный ввод связи писал в чужое заведение).
  У каждого свойства DTO есть проверка типа, одного `@IsOptional()` мало; массив или объект DTO-класса проверяется
  поэлементно (`@ValidateNested` + `@Type`, тип элемента тест читает из исходника; `infra/validators/dto-fields.spec.ts`);
  файл приходит только через `@UploadedFile(s)`, в DTO его поля нет, Swagger описывает его `@ApiBody`.
- Путь файла на диске задаёт только multer (или `PosImageStore`); `FileService.deleteFileWithFs` удаляет только
  обычный файл внутри `uploads/` (без выхода `..` и symlink наружу).
- Новая бизнес-логика с тестами рядом (`*.spec.ts`). Тестовые подставки называй `*.fake.ts` (не попадают в сборку).
