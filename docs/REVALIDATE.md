# Ревалидация фронтов (QR-меню и сайт доставки)

Бэкенд ставит задания в очередь `revalidate-queue` (BullMQ), когда меняется то, что фронты отдают из кэша (ISR).
Через 1 с (серия правок склеивается в одно задание) процессор шлёт `POST` в приложение. Страницы фронтов обновляются этим
сбросом; запасной срок `revalidate` 3600 с во фронтах только ограничивает жизнь страницы, если сброс потерян. Задание, которое уже выполняется, не заменяется: новое изменение
получает своё задание. После успешного сброса цели бэкенд шлёт `content.changed` в публичный поток заведения
(`docs/API.md`, «События (SSE)»), и открытые страницы перечитывают данные. Кроме сервисов из таблицы ниже, сброс ставит
`LiveMutationInterceptor` после любой мутации публичного ресурса (`live/live-resources.ts`, `PUBLIC_RESOURCES`), так
забытый вызов не оставляет гостям старую страницу. Код: `src/modules/revalidate-queue/`.
Одно изменение даёт по заданию на каждую цель:

| Цель | Адрес | Секрет | Когда ставится |
|---|---|---|---|
| `qr` (`xmenu-qr`) | `{NEXT_PUBLIC_URL}/api/revalidate` | `REVALIDATE_SECRET` | все `route`, кроме `branches` и `domains` |
| `client` (`xmenu-client`) | `CLIENT_REVALIDATE_URL` (полный адрес) | `CLIENT_REVALIDATE_SECRET` | все `route`, если `CLIENT_REVALIDATE_URL` задан |

## Изменение (`TenantChange`)
| `route` | Что изменилось | Кто ставит |
|---|---|---|
| `menu` | категории, блюда, группы допов, допы | category, product, additional-product |
| `organization` | имя, тип, slug, логотип, баннер, описание (`PUT /organization/:id`) | `OrganizationService.update` |
| `settings` | настройки заведения (`PUT /organization/:id/settings`), настройки заказа и зона (`PUT /order-settings`) | `OrganizationSettingsService.replace`, `OrderSettingsController` |
| `branches` | филиалы, часы работы, исключения | `BranchService` |
| `channels` | каналы (QR, заказы, режим) и публикация (`PUT /organization/:id/channels`, `publish`, `unpublish`) | `PublicationService`, `TelegramBotService` (подключение и отключение бота меняют `channels.auth.telegram`) |
| `domains` | свой домен подтверждён или подтверждённый удалён (`POST …/domains/:id/verify`, `DELETE …/domains/:id`, добавление при `DOMAIN_VERIFY_SKIP`) | `TenantDomainService` |

Поля: `tenantId` (id организации), `route`, `oldSlug` (только при смене slug, иначе `null`), `host` (только для
`domains`: подтверждённый или удалённый хост в каноническом виде, иначе `null`). Вызывающий может передать
`slug`, но в очередь он не попадает: процессор читает текущий slug по `tenantId` в момент выполнения задания (в том числе
при повторе после ошибки), поэтому переименование между постановкой и выполнением не отправит старый slug. Нет
организации (удалена) → задание пропускается; нет slug → пропускается задание QR.

## Идентификатор задания
`revalidate-{target}-{route}-{tenantId}`, для `domains` `revalidate-client-domains-{tenantId}-{host}` (части
URI-кодируются, без `:`; две правки разных доменов за 20 с дают два задания, каждое со своим хостом). Повторная правка того же тенанта и того же
`route` за 20 с заменяет ожидающее задание; разные тенанты, цели и `route` друг друга не затирают. Slug в ключ не
входит: он меняется, id нет.

## Тело запроса к QR (формат не менять, его читает `xmenu-qr`)
```json
{ "route": "menu", "slug": "mant", "secret": "<REVALIDATE_SECRET>" }
{ "route": "organization", "id": "<org id>", "newSlug": "…", "oldSlug": "…", "secret": "<REVALIDATE_SECRET>" }
```
Смена slug (`organization` с `oldSlug`, отличным от `slug`) уходит вторым видом, всё остальное (`menu`, `settings`,
`organization` без смены slug, `channels`) первым. Без slug задание QR пропускается.

### Что читает QR (`xmenu-qr/src/app/api/revalidate/route.js`)
`{ route, slug, secret, data }`; `id`, `slug`, `oldSlug`, `newSlug` принимаются и на верхнем уровне, и в `data`.
Для `route: 'menu'` сбрасывает `/{locale}/{slug}` по трём языкам (нужен `slug`). Для `route: 'organization'`
сбрасывает `/{locale}/organization/{id}`, `/{locale}/{oldSlug}` и `/{locale}/{newSlug}`; нужно хотя бы одно из
`id`, `oldSlug`, `newSlug`. Ответы: 503 при пустом секрете, 401 при неверном, 400 при плохом теле.

## Тело запроса к сайту доставки (приёмник пишет `xmenu-client`, задача C2)
```json
{
  "secret": "<CLIENT_REVALIDATE_SECRET>",
  "tenantId": "<org id>",
  "route": "menu | organization | settings | branches | channels | domains",
  "slug": "mant",
  "oldSlug": null,
  "host": null
}
```
- `tenantId` всегда есть; по нему клиент сбрасывает тег `tenant:{tenantId}` (рекомендуется: все данные тенанта в
  ISR помечены этим тегом).
- `slug` текущий (может быть `null`, если slug не задан); `oldSlug` не `null` только при смене slug: старый поддомен
  `{oldSlug}.xmenu.uz` надо сбросить (истории slug нет, старый адрес после ревалидации отдаёт 404).
- `host` не `null` только при `route: "domains"`: хост, который начал или перестал вести на заведение. Клиент
  сбрасывает тег ответа by-host для этого хоста (рекомендуется `tenant-host:{host}`), остальное покрывает
  `tenant:{tenantId}` (в том числе `primaryDomain` в конфиге).
- `route` подсказывает, что изменилось; клиент может сбрасывать всё по тегу и не различать `route`.
- Ожидаемые ответы: 200 при успехе; 401 при неверном секрете; 503, если секрет на стороне клиента пуст; 400 при плохом
  теле. Любой ответ, кроме 200, бэкенд считает ошибкой и повторяет (12 попыток, экспоненциально от 30 с, около суток:
  сброс остаётся главным путём: запасной срок фронтов 3600 с не заменяет повторы, а лишь ограничивает жизнь страницы).

## Окружение
- `NEXT_PUBLIC_URL` (адрес QR), `REVALIDATE_SECRET` (совпадает с QR; при пустом секрете QR отвечает 503, задания
  повторяются и падают).
- Проверка при старте (`revalidate-config.ts`): адрес цели задан, а секрет пуст (`NEXT_PUBLIC_URL` без
  `REVALIDATE_SECRET` или `CLIENT_REVALIDATE_URL` без `CLIENT_REVALIDATE_SECRET`) → при `NODE_ENV=production` API не
  запускается с понятной ошибкой, в остальных режимах предупреждение в логе.
- `CLIENT_REVALIDATE_URL` (полный адрес приёмника, например `http://127.0.0.1:3002/api/revalidate` на том же
  сервере), `CLIENT_REVALIDATE_SECRET` (совпадает с клиентом). Пустой `CLIENT_REVALIDATE_URL`: заданий для клиента нет.
