#!/usr/bin/env bash
# Upgrade test for one migration on a NON-EMPTY database.
#
#   DATABASE_URL=postgresql://user:pass@host:5432/scratch_db scripts/check-migration-upgrade.sh
#
# 1. applies every migration before $TARGET_MIGRATION (default: channels_publication),
# 2. inserts a venue with settings, as it would exist before that migration,
# 3. applies the remaining migrations (`prisma migrate deploy`),
# 4. checks the existing row kept its data and got the column defaults,
#    and the venue bot's webhook secret was replaced by its sha256 hash,
#    the venue delivery zone, fee and minimum became a zone of each of its branches (delivery_pricing),
#    and the venue's owner became its owner row in organization_member,
# 5. checks the tenant_domain rules on that venue (one verified host per venue, pending claims by
#    several venues, cascade on delete),
# 6. before $POS_MIGRATION (default: pos_wave15) gives the venue an enabled iiko integration with a sent
#    and a queued order and a stop list, then checks they survive it: the order sent before is marked
#    confirmed, the stop rows keep the whole dish, one row per branch/dish/size is enforced,
# 7. before $DELIVERY_V2_MIGRATION gives five venues wave 19 delivery rules (only zones, only distance rules,
#    only a default rule with and without a per-km price, everything together) and checks the venue settings,
#    the zones and branch.delivery_enabled they become (docs/DELIVERY.md, section 12),
# 8. before $COURIER_ACTIVE_MIGRATION inserts an active and a disabled courier with one phone and Telegram account,
#    then checks both survive and the phone and Telegram account are unique among the active couriers only,
# 9. checks that one iiko organization belongs to one live integration (a disconnected one frees it).
#
# DATABASE_URL must point at an EMPTY scratch database: the script refuses to run otherwise.
# Needs psql and the project's dependencies (npx prisma). Exit code 1 on any mismatch.
set -euo pipefail

: "${DATABASE_URL:?set DATABASE_URL to an empty scratch database}"
TARGET_MIGRATION="${TARGET_MIGRATION:-20261031120000_channels_publication}"
POS_MIGRATION="${POS_MIGRATION:-20261120090000_pos_wave15}"
DELIVERY_V2_MIGRATION="${DELIVERY_V2_MIGRATION:-20261208090000_delivery_v2}"
COURIER_ACTIVE_MIGRATION="${COURIER_ACTIVE_MIGRATION:-20261212090000_courier_active_unique}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PSQL=(psql --dbname="$DATABASE_URL" -v ON_ERROR_STOP=1 -qtA)

tables="$("${PSQL[@]}" -c "select count(*) from information_schema.tables where table_schema = 'public'")"
if [ "$tables" != "0" ]; then
  echo "FAIL: database is not empty ($tables tables); use a fresh scratch database" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/prisma/migrations"
cp "$ROOT/prisma/schema.prisma" "$ROOT/prisma/migrations/migration_lock.toml" "$tmp/prisma/"
found=0
for dir in "$ROOT"/prisma/migrations/*/; do
  name="$(basename "$dir")"
  if [[ "$name" < "$TARGET_MIGRATION" ]]; then
    cp -r "$dir" "$tmp/prisma/migrations/$name"
  elif [ "$name" = "$TARGET_MIGRATION" ]; then
    found=1
  fi
done
if [ "$found" != "1" ]; then
  echo "FAIL: migration $TARGET_MIGRATION not found" >&2
  exit 1
fi

cd "$ROOT"
echo "== applying migrations before $TARGET_MIGRATION"
npx prisma migrate deploy --schema "$tmp/prisma/schema.prisma"

echo "== inserting a venue with data (state before $TARGET_MIGRATION)"
"${PSQL[@]}" <<'SQL'
insert into organization (id, name, slug, type, is_active, url)
values ('00000000-0000-4000-8000-000000000001', 'Mant', 'mant', 'restaurant', true, 'https://mant.example');
insert into organization_settings (organization_id, theme, currency, default_language, languages, support_phone, city, updated_at)
values ('00000000-0000-4000-8000-000000000001', '{"brand":"#EE2E17"}', 'UZS', 'ru', '{ru,uz}', '+998711234567', 'Tashkent', now());
insert into organization_order_settings (organization_id, delivery_service_fee, min_order_delivery, min_order_pickup,
  eta_min, eta_max, acceptance_timeout_seconds, payment_timeout_seconds, max_active_orders, delivery_zone, updated_at)
values ('00000000-0000-4000-8000-000000000001', 10000, 50000, 0, 25, 40, 300, 900, 5,
  '[[41.30, 69.20], [41.30, 69.30], [41.35, 69.25]]', now());
insert into branch (id, organization_id, title, address, latitude, longitude, updated_at)
values ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', 'Center', 'Tashkent', 41.31, 69.25, now()),
       ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-000000000001', 'North', 'Tashkent', 41.34, 69.26, now());
insert into organization_telegram_bot (id, organization_id, telegram_bot_id, username, token_encrypted, webhook_secret, updated_at)
values ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000001', '123456789', 'mant_bot',
  'encrypted', 'plain-webhook-secret', now());
insert into "user" (id, phone, password, first_name, "isActive")
values ('00000000-0000-4000-8000-0000000000a1', '+998901112233', 'hash', 'Owner', true);
update organization set owner_id = '00000000-0000-4000-8000-0000000000a1' where id = '00000000-0000-4000-8000-000000000001';
SQL

echo "== applying the migrations before $POS_MIGRATION"
mkdir -p "$tmp/pos/prisma/migrations"
cp "$ROOT/prisma/schema.prisma" "$ROOT/prisma/migrations/migration_lock.toml" "$tmp/pos/prisma/"
for dir in "$ROOT"/prisma/migrations/*/; do
  name="$(basename "$dir")"
  if [[ "$name" < "$POS_MIGRATION" ]]; then
    cp -r "$dir" "$tmp/pos/prisma/migrations/$name"
  fi
done
if [ ! -d "$ROOT/prisma/migrations/$POS_MIGRATION" ]; then
  echo "FAIL: migration $POS_MIGRATION not found" >&2
  exit 1
fi
npx prisma migrate deploy --schema "$tmp/pos/prisma/schema.prisma"

echo "== inserting an iiko integration with orders and a stop list (state before $POS_MIGRATION)"
"${PSQL[@]}" <<'SQL'
insert into category (id, organization_id) values ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000001');
insert into product (id, price, unit, category_id)
values ('00000000-0000-4000-8000-0000000000e1', 30000, 'gr', '00000000-0000-4000-8000-0000000000c1');
insert into customer (id, phone, name, organization_id, updated_at)
values ('00000000-0000-4000-8000-0000000000f1', '+998901234567', 'Guest', '00000000-0000-4000-8000-000000000001', now());
insert into pos_integration (id, organization_id, status, api_key_encrypted, external_org_id, address_format, webhook_secret_hash, updated_at)
values ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 'active', 'v1:encrypted', 'iiko-org',
  'legacy', 'hash', now());
insert into customer_order (id, number, organization_id, customer_id, branch_id, status, fulfillment, idempotency_key,
  request_hash, phone, payment_method, payment_status, currency, subtotal, total, updated_at)
values ('00000000-0000-4000-8000-000000000201', 1, '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000f1',
  '00000000-0000-4000-8000-0000000000a1', 'accepted', 'delivery', 'k1', 'h1', '+998901234567', 'cash', 'not_required', 'UZS', 30000, 30000, now()),
       ('00000000-0000-4000-8000-000000000202', 2, '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000f1',
  '00000000-0000-4000-8000-0000000000a1', 'accepted', 'pickup', 'k2', 'h2', '+998901234567', 'cash', 'not_required', 'UZS', 30000, 30000, now());
insert into pos_order (id, order_id, integration_id, state, pos_number, sent_at, updated_at)
values ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000101',
  'sent', '1042', '2026-11-18 10:00:00', now()),
       ('00000000-0000-4000-8000-000000000302', '00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000101',
  'queued', null, null, now());
insert into pos_stop_item (id, integration_id, branch_id, product_id, balance)
values ('00000000-0000-4000-8000-000000000401', '00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-0000000000a1',
  '00000000-0000-4000-8000-0000000000e1', 0);
SQL

echo "== applying the migrations before $DELIVERY_V2_MIGRATION"
mkdir -p "$tmp/dv2/prisma/migrations"
cp "$ROOT/prisma/schema.prisma" "$ROOT/prisma/migrations/migration_lock.toml" "$tmp/dv2/prisma/"
for dir in "$ROOT"/prisma/migrations/*/; do
  name="$(basename "$dir")"
  if [[ "$name" < "$DELIVERY_V2_MIGRATION" ]]; then
    cp -r "$dir" "$tmp/dv2/prisma/migrations/$name"
  fi
done
if [ ! -d "$ROOT/prisma/migrations/$DELIVERY_V2_MIGRATION" ]; then
  echo "FAIL: migration $DELIVERY_V2_MIGRATION not found" >&2
  exit 1
fi
npx prisma migrate deploy --schema "$tmp/dv2/prisma/schema.prisma"

echo "== inserting couriers, one active and one disabled (state before $COURIER_ACTIVE_MIGRATION)"
"${PSQL[@]}" <<'SQL'
insert into courier (id, organization_id, name, phone, is_active, telegram_user_id, disabled_at, updated_at) values
  ('00000000-0000-4000-8000-000000000c01', '00000000-0000-4000-8000-000000000001', 'Active', '+998900000001', true, 'tg-1', null, now()),
  ('00000000-0000-4000-8000-000000000c02', '00000000-0000-4000-8000-000000000001', 'Disabled', '+998900000002', false, 'tg-2', now(), now());
SQL

echo "== inserting wave 19 delivery rules of five venues (state before $DELIVERY_V2_MIGRATION)"
# 701: only branch zones (zb2 takes no deliveries); 702: only distance rules (db1 has more orders in 90 days);
# 703: only a default rule without a per-km price (fb2 takes no deliveries); 704: only a default rule with one;
# 705: everything together. Mant (the first venue) has its zones from delivery_pricing.
"${PSQL[@]}" <<'SQL'
insert into organization (id, name, slug, type, is_active) values
  ('00000000-0000-4000-8000-000000000701', 'Zones', 'dv2-zones', 'cafe', true),
  ('00000000-0000-4000-8000-000000000702', 'Distance', 'dv2-distance', 'cafe', true),
  ('00000000-0000-4000-8000-000000000703', 'Fixed default', 'dv2-fixed', 'cafe', true),
  ('00000000-0000-4000-8000-000000000704', 'Per-km default', 'dv2-perkm', 'cafe', true),
  ('00000000-0000-4000-8000-000000000705', 'All', 'dv2-all', 'cafe', true);
insert into branch (id, organization_id, title, address, latitude, longitude, accepts_delivery, updated_at) values
  ('00000000-0000-4000-8000-000000000711', '00000000-0000-4000-8000-000000000701', 'zb1', 'T', 41.30, 69.25, true, now()),
  ('00000000-0000-4000-8000-000000000712', '00000000-0000-4000-8000-000000000701', 'zb2', 'T', 41.32, 69.27, false, now()),
  ('00000000-0000-4000-8000-000000000721', '00000000-0000-4000-8000-000000000702', 'db1', 'T', 41.30, 69.25, true, now()),
  ('00000000-0000-4000-8000-000000000722', '00000000-0000-4000-8000-000000000702', 'db2', 'T', 41.35, 69.30, true, now()),
  ('00000000-0000-4000-8000-000000000731', '00000000-0000-4000-8000-000000000703', 'fb1', 'T', 41.30, 69.25, true, now()),
  ('00000000-0000-4000-8000-000000000732', '00000000-0000-4000-8000-000000000703', 'fb2', 'T', 41.31, 69.26, false, now()),
  ('00000000-0000-4000-8000-000000000741', '00000000-0000-4000-8000-000000000704', 'pb1', 'T', 41.30, 69.25, true, now()),
  ('00000000-0000-4000-8000-000000000751', '00000000-0000-4000-8000-000000000705', 'ab1', 'T', 41.30, 69.25, true, now()),
  ('00000000-0000-4000-8000-000000000752', '00000000-0000-4000-8000-000000000705', 'ab2', 'T', 41.36, 69.31, true, now());
insert into branch_delivery_zone (id, branch_id, position, polygon, price, min_order, free_from) values
  ('00000000-0000-4000-8000-000000000781', '00000000-0000-4000-8000-000000000711', 5, '[[41.2,69.2],[41.2,69.3],[41.4,69.3]]', 12000, 30000, 200000),
  ('00000000-0000-4000-8000-000000000782', '00000000-0000-4000-8000-000000000711', 2, '[[41.25,69.2],[41.25,69.3],[41.35,69.3],[41.35,69.2]]', 10000, 0, null),
  ('00000000-0000-4000-8000-000000000783', '00000000-0000-4000-8000-000000000712', 0, '[[41.2,69.2],[41.2,69.3],[41.4,69.3]]', 9000, 0, null),
  ('00000000-0000-4000-8000-000000000784', '00000000-0000-4000-8000-000000000751', 0, '[[41.2,69.2],[41.2,69.3],[41.4,69.3]]', 15000, 0, null);
insert into branch_delivery_distance (branch_id, base_price, included_km, price_per_km, max_km, min_order, free_from) values
  ('00000000-0000-4000-8000-000000000721', 8000, 2.4, 1500, 5, 0, null),
  ('00000000-0000-4000-8000-000000000722', 9000, 3, 2000, 7, 40000, 150000),
  ('00000000-0000-4000-8000-000000000751', 5000, 1, 1000, 3, 0, null),
  ('00000000-0000-4000-8000-000000000752', 5500, 1, 1000, 4.5, 0, null);
insert into delivery_area (organization_id, base_price, included_km, price_per_km, min_order, free_from, updated_at) values
  ('00000000-0000-4000-8000-000000000703', 12000, 3, 0, 50000, null, now()),
  ('00000000-0000-4000-8000-000000000704', 7000, 2, 1000, 0, null, now()),
  ('00000000-0000-4000-8000-000000000705', 6000, 1, 500, 0, null, now());
insert into delivery_area_part (id, organization_id, position, source, geometry) values
  ('00000000-0000-4000-8000-000000000791', '00000000-0000-4000-8000-000000000703', 0, 'custom', '[[[41.1,69.0],[41.1,69.5],[41.5,69.5],[41.5,69.0]]]'),
  ('00000000-0000-4000-8000-000000000792', '00000000-0000-4000-8000-000000000704', 0, 'custom', '[[[41.1,69.0],[41.1,69.5],[41.5,69.5],[41.5,69.0]]]'),
  ('00000000-0000-4000-8000-000000000793', '00000000-0000-4000-8000-000000000705', 0, 'custom', '[[[41.1,69.0],[41.1,69.5],[41.5,69.5],[41.5,69.0]]]');
insert into customer (id, phone, name, organization_id, updated_at)
values ('00000000-0000-4000-8000-0000000007f1', '+998901234500', 'Guest', '00000000-0000-4000-8000-000000000702', now());
insert into customer_order (id, number, organization_id, customer_id, branch_id, status, fulfillment, idempotency_key,
  request_hash, phone, payment_method, payment_status, currency, subtotal, total, updated_at)
values
  ('00000000-0000-4000-8000-0000000007c1', 1, '00000000-0000-4000-8000-000000000702', '00000000-0000-4000-8000-0000000007f1',
   '00000000-0000-4000-8000-000000000721', 'completed', 'delivery', 'dv2-1', 'h', '+998901234500', 'cash', 'not_required', 'UZS', 50000, 50000, now()),
  ('00000000-0000-4000-8000-0000000007c2', 2, '00000000-0000-4000-8000-000000000702', '00000000-0000-4000-8000-0000000007f1',
   '00000000-0000-4000-8000-000000000721', 'completed', 'delivery', 'dv2-2', 'h', '+998901234500', 'cash', 'not_required', 'UZS', 50000, 50000, now()),
  ('00000000-0000-4000-8000-0000000007c3', 3, '00000000-0000-4000-8000-000000000702', '00000000-0000-4000-8000-0000000007f1',
   '00000000-0000-4000-8000-000000000722', 'completed', 'delivery', 'dv2-3', 'h', '+998901234500', 'cash', 'not_required', 'UZS', 50000, 50000, now()),
  ('00000000-0000-4000-8000-0000000007c4', 4, '00000000-0000-4000-8000-000000000702', '00000000-0000-4000-8000-0000000007f1',
   '00000000-0000-4000-8000-000000000722', 'completed', 'delivery', 'dv2-4', 'h', '+998901234500', 'cash', 'not_required', 'UZS', 50000, 50000, now()),
  ('00000000-0000-4000-8000-0000000007c5', 5, '00000000-0000-4000-8000-000000000702', '00000000-0000-4000-8000-0000000007f1',
   '00000000-0000-4000-8000-000000000722', 'completed', 'delivery', 'dv2-5', 'h', '+998901234500', 'cash', 'not_required', 'UZS', 50000, 50000, now());
-- db2 has more orders in total, but two of them are older than 90 days and do not count
update customer_order set created_at = now() - interval '120 days'
where id in ('00000000-0000-4000-8000-0000000007c4', '00000000-0000-4000-8000-0000000007c5');
SQL

echo "== applying the remaining migrations"
npx prisma migrate deploy

echo "== checking the existing row"
row="$("${PSQL[@]}" -F '|' -c "select name, slug, is_active, url, qr_enabled, delivery_enabled, delivery_mode, coalesce(published_at::text, 'NULL') from organization where id = '00000000-0000-4000-8000-000000000001'")"
expected='Mant|mant|t|https://mant.example|t|f|site|NULL'
if [ "$row" != "$expected" ]; then
  echo "FAIL: organization row is '$row', expected '$expected'" >&2
  exit 1
fi
settings="$("${PSQL[@]}" -F '|' -c "select currency, default_language, city, theme->>'brand' from organization_settings where organization_id = '00000000-0000-4000-8000-000000000001'")"
if [ "$settings" != 'UZS|ru|Tashkent|#EE2E17' ]; then
  echo "FAIL: settings row changed: '$settings'" >&2
  exit 1
fi

# Payment at delivery (delivery_payment_methods): an existing venue takes cash only (the card switch is gone,
# payments_21)
orders="$("${PSQL[@]}" -F '|' -c "select min_order_pickup, acceptance_timeout_seconds, delivery_price_step, courier_mode, delivery_pay_cash, delivery_pay_online from organization_order_settings where organization_id = '00000000-0000-4000-8000-000000000001'")"
if [ "$orders" != '0|300|100|own|t|f' ]; then
  echo "FAIL: order settings row is '$orders', expected '0|300|100|own|t|f'" >&2
  exit 1
fi

# The venue zone with its fee and minimum is now the first zone of every branch
zones="$("${PSQL[@]}" -c "select string_agg(branch_id || ':' || position || ':' || price || ':' || min_order || ':' || coalesce(free_from::text, 'NULL') || ':' || jsonb_array_length(polygon), ',' order by branch_id) from branch_delivery_zone where branch_id in ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2')")"
expected_zones='00000000-0000-4000-8000-0000000000a1:0:10000:50000:NULL:3,00000000-0000-4000-8000-0000000000a2:0:10000:50000:NULL:3'
if [ "$zones" != "$expected_zones" ]; then
  echo "FAIL: branch delivery zones are '$zones', expected '$expected_zones'" >&2
  exit 1
fi

# The webhook secret is hashed in place: the connected bot keeps working without reconnecting
bot="$("${PSQL[@]}" -c "select webhook_secret_hash = encode(sha256(convert_to('plain-webhook-secret', 'UTF8')), 'hex') from organization_telegram_bot where id = '00000000-0000-4000-8000-0000000000b1'")"
if [ "$bot" != 't' ]; then
  echo "FAIL: webhook secret of the existing bot is not its sha256 hash ('$bot')" >&2
  exit 1
fi

# organization.owner_id became the owner row in organization_member
member="$("${PSQL[@]}" -F '|' -c "select user_id, role, status, phone, first_name from organization_member where organization_id = '00000000-0000-4000-8000-000000000001'")"
if [ "$member" != '00000000-0000-4000-8000-0000000000a1|owner|active|+998901112233|Owner' ]; then
  echo "FAIL: the owner was not carried over to organization_member: '$member'" >&2
  exit 1
fi

echo "== tenant_domain on the existing venue"
ORG='00000000-0000-4000-8000-000000000001'
OTHER='00000000-0000-4000-8000-000000000002'
domains="$("${PSQL[@]}" -c "select count(*) from tenant_domain")"
if [ "$domains" != "0" ]; then
  echo "FAIL: tenant_domain has $domains rows after the upgrade, expected 0" >&2
  exit 1
fi
"${PSQL[@]}" <<SQL
insert into organization (id, name, slug, type, is_active) values ('$OTHER', 'Other', 'other-cafe', 'cafe', true);
insert into tenant_domain (id, organization_id, host, verification_token)
values ('00000000-0000-4000-8000-0000000000d1', '$ORG', 'restaurant.uz', 'token-a'),
       ('00000000-0000-4000-8000-0000000000d2', '$OTHER', 'restaurant.uz', 'token-b');
update tenant_domain set status = 'verified', verified_host = host, verified_at = now()
where id = '00000000-0000-4000-8000-0000000000d1';
SQL
pending="$("${PSQL[@]}" -c "select string_agg(status || '|' || coalesce(verified_host, 'NULL'), ',' order by id) from tenant_domain")"
if [ "$pending" != 'verified|restaurant.uz,pending|NULL' ]; then
  echo "FAIL: tenant_domain rows are '$pending'" >&2
  exit 1
fi
must_fail() {
  if "${PSQL[@]}" -c "$2" >/dev/null 2>&1; then
    echo "FAIL: $1 was accepted" >&2
    exit 1
  fi
}
must_fail "a second venue verifying the same host" \
  "update tenant_domain set status = 'verified', verified_host = host where id = '00000000-0000-4000-8000-0000000000d2'"
must_fail "the same host twice for one venue" \
  "insert into tenant_domain (id, organization_id, host, verification_token) values ('00000000-0000-4000-8000-0000000000d3', '$ORG', 'restaurant.uz', 'token-c')"
"${PSQL[@]}" -c "delete from organization where id = '$OTHER'"
left="$("${PSQL[@]}" -c "select count(*) from tenant_domain where organization_id = '$OTHER'")"
if [ "$left" != "0" ]; then
  echo "FAIL: deleting a venue left $left of its domains" >&2
  exit 1
fi
"${PSQL[@]}" -c "delete from tenant_domain"

echo "== the iiko integration, its orders and stop list after $POS_MIGRATION"
pos="$("${PSQL[@]}" -F '|' -c "select status, api_key_encrypted, address_format, coalesce(alert, 'NULL'), coalesce(disconnected_at::text, 'NULL') from pos_integration where id = '00000000-0000-4000-8000-000000000101'")"
if [ "$pos" != 'active|v1:encrypted|legacy|NULL|NULL' ]; then
  echo "FAIL: pos_integration row is '$pos'" >&2
  exit 1
fi
orders="$("${PSQL[@]}" -c "select string_agg(state || ':' || coalesce(pos_number, '-') || ':' || coalesce(confirmed_at::text, 'NULL'), ',' order by id) from pos_order")"
if [ "$orders" != 'sent:1042:2026-11-18 10:00:00,queued:-:NULL' ]; then
  echo "FAIL: pos_order rows are '$orders' (the order sent before must count as confirmed)" >&2
  exit 1
fi
stops="$("${PSQL[@]}" -c "select string_agg(product_id || ':' || coalesce(option_id, 'NULL'), ',') from pos_stop_item")"
if [ "$stops" != '00000000-0000-4000-8000-0000000000e1:NULL' ]; then
  echo "FAIL: pos_stop_item rows are '$stops'" >&2
  exit 1
fi
"${PSQL[@]}" <<'SQL'
insert into additional_product_group (id, organization_id, product_id) values ('00000000-0000-4000-8000-000000000501',
  '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000e1');
insert into additional_product (id, price, additional_product_group_id) values ('00000000-0000-4000-8000-000000000601', 0,
  '00000000-0000-4000-8000-000000000501');
insert into pos_stop_item (id, integration_id, branch_id, product_id, option_id)
values ('00000000-0000-4000-8000-000000000402', '00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-0000000000a1',
  '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000601');
SQL
must_fail "the whole dish stopped twice in one branch" \
  "insert into pos_stop_item (id, integration_id, branch_id, product_id) values ('00000000-0000-4000-8000-000000000403', '00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e1')"
must_fail "one size stopped twice in one branch" \
  "insert into pos_stop_item (id, integration_id, branch_id, product_id, option_id) values ('00000000-0000-4000-8000-000000000404', '00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000601')"
# Disconnecting keeps the integration without its key, and the orders with it
"${PSQL[@]}" -c "update pos_integration set status = 'disconnected', api_key_encrypted = null, disconnected_at = now() where id = '00000000-0000-4000-8000-000000000101'"
kept="$("${PSQL[@]}" -c "select count(*) from pos_order where integration_id = '00000000-0000-4000-8000-000000000101'")"
if [ "$kept" != "2" ]; then
  echo "FAIL: $kept orders left after disconnecting, expected 2" >&2
  exit 1
fi

echo "== delivery settings and zones after $DELIVERY_V2_MIGRATION"
# venue:mode|fixed|base|included km|per km|step|coefficient; a venue with wave 19 rules keeps straight lines (1000)
dsettings="$("${PSQL[@]}" -c "select string_agg(right(o.id, 3) || ':' || s.pricing_mode || '|' || s.fixed_price || '|' || s.base_price || '|' || s.included_km || '|' || s.per_km_price || '|' || s.rounding_step || '|' || s.distance_coeff_permille, ',' order by o.id) from delivery_settings s join organization o on o.id = s.organization_id")"
expected_dsettings='001:zone|0|0|3|0|100|1000,701:zone|0|0|3|0|1000|1000,702:distance|0|8000|2|1500|1000|1000,703:fixed|12000|12000|3|0|1000|1000,704:distance|0|7000|2|1000|1000|1000,705:zone|0|6000|1|500|1000|1000'
if [ "$dsettings" != "$expected_dsettings" ]; then
  echo "FAIL: delivery_settings are '$dsettings', expected '$expected_dsettings'" >&2
  exit 1
fi
# branch:position:name:price:min:free:points (NULL = the whole delivery area):active
dzones="$("${PSQL[@]}" -c "select string_agg(right(branch_id, 3) || ':' || position || ':' || name || ':' || coalesce(price::text, 'NULL') || ':' || coalesce(min_order_sum::text, 'NULL') || ':' || coalesce(free_from_sum::text, 'NULL') || ':' || coalesce(jsonb_array_length(polygon)::text, 'NULL') || ':' || is_active, ',' order by branch_id, position) from delivery_zone")"
expected_dzones='0a1:0:Зона 1:10000:50000:NULL:3:true,0a2:0:Зона 1:10000:50000:NULL:3:true,711:0:Зона 1:10000:NULL:NULL:4:true,711:1:Зона 2:12000:30000:200000:3:true,712:0:Зона 1:9000:NULL:NULL:3:true,721:0:До 5 км:8000:NULL:NULL:64:true,722:0:До 7 км:9000:40000:150000:64:true,731:0:Вся зона доставки:12000:50000:NULL:NULL:true,741:0:Вся зона доставки:7000:NULL:NULL:NULL:true,751:0:Зона 1:15000:NULL:NULL:3:true,751:1:До 3 км:5000:NULL:NULL:64:true,751:2:Вся зона доставки:6000:NULL:NULL:NULL:true,752:0:До 4,5 км:5500:NULL:NULL:64:true,752:1:Вся зона доставки:6000:NULL:NULL:NULL:true'
if [ "$dzones" != "$expected_dzones" ]; then
  echo "FAIL: delivery zones are '$dzones', expected '$expected_dzones'" >&2
  exit 1
fi
# The circle of db1 (5 km) starts due north of the branch: 41.30 + 5000 / 111320
circle="$("${PSQL[@]}" -c "select polygon->0 from delivery_zone where branch_id = '00000000-0000-4000-8000-000000000721'")"
if [ "$circle" != '[41.344916, 69.250000]' ]; then
  echo "FAIL: the distance circle of db1 starts at '$circle'" >&2
  exit 1
fi
enabled="$("${PSQL[@]}" -c "select string_agg(right(id, 3) || ':' || delivery_enabled, ',' order by id) from branch")"
expected_enabled='0a1:true,0a2:true,711:true,712:false,721:true,722:true,731:true,732:false,741:true,751:true,752:true'
if [ "$enabled" != "$expected_enabled" ]; then
  echo "FAIL: branch.delivery_enabled is '$enabled', expected '$expected_enabled'" >&2
  exit 1
fi
must_fail "a second whole-area zone on one branch" \
  "insert into delivery_zone (id, branch_id, name, position, is_active, updated_at) values ('00000000-0000-4000-8000-0000000007e1', '00000000-0000-4000-8000-000000000731', 'x', 9, true, now())"

echo "== couriers after $COURIER_ACTIVE_MIGRATION: phone and Telegram account unique among the active ones"
couriers="$("${PSQL[@]}" -c "select string_agg(right(id, 3) || ':' || is_active, ',' order by id) from courier")"
if [ "$couriers" != 'c01:true,c02:false' ]; then
  echo "FAIL: couriers are '$couriers'" >&2
  exit 1
fi
must_fail "a second active courier with the same phone"   "insert into courier (id, organization_id, name, phone, updated_at) values ('00000000-0000-4000-8000-000000000c03', '00000000-0000-4000-8000-000000000001', 'Twin', '+998900000001', now())"
must_fail "a second active courier with the same Telegram account"   "insert into courier (id, organization_id, name, phone, telegram_user_id, updated_at) values ('00000000-0000-4000-8000-000000000c03', '00000000-0000-4000-8000-000000000001', 'Twin', '+998900000009', 'tg-1', now())"
"${PSQL[@]}" -c "insert into courier (id, organization_id, name, phone, telegram_user_id, updated_at) values ('00000000-0000-4000-8000-000000000c04', '00000000-0000-4000-8000-000000000001', 'Again', '+998900000002', 'tg-2', now())"
must_fail "enabling the disabled courier while the one added again is active"   "update courier set is_active = true where id = '00000000-0000-4000-8000-000000000c02'"

echo "== one live integration per iiko organization (20261210090000_pos_external_org_unique)"
pos_int() { # id organization status external_org_id
  echo "insert into pos_integration (id, organization_id, status, external_org_id, updated_at) values ('00000000-0000-4000-8000-0000000008$1', '00000000-0000-4000-8000-000000000$2', '$3', 'iiko-dup', now())"
}
"${PSQL[@]}" -c "$(pos_int 01 701 draft)"
must_fail "a second live integration on one iiko organization" "$(pos_int 02 702 draft)"
"${PSQL[@]}" -c "update pos_integration set status = 'disconnected' where id = '00000000-0000-4000-8000-000000000801'"
"${PSQL[@]}" -c "$(pos_int 02 702 active)"
must_fail "a disconnected integration coming back next to a live one"   "update pos_integration set status = 'needs_reconnect' where id = '00000000-0000-4000-8000-000000000801'"

echo "== schema matches the datamodel"
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel "$ROOT/prisma/schema.prisma" --exit-code

echo "OK: $TARGET_MIGRATION, $POS_MIGRATION, $DELIVERY_V2_MIGRATION and later migrations apply on a non-empty database with correct defaults"
