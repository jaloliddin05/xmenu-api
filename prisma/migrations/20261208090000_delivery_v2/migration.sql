-- Delivery v2 (docs/DELIVERY.md, sections 2 and 12): one pricing mode per venue (delivery_settings) and zones per
-- branch (delivery_zone; polygon null = the whole venue delivery area), delivery_enabled on the branch, the price
-- snapshot on the order. Adds only: the wave 19 tables (branch_delivery_zone, branch_delivery_distance, the price
-- columns of delivery_area) and branch.accepts_delivery stay until 23E. Runs on a non-empty database
-- (scripts/check-migration-upgrade.sh); what the transfer loses is reported with RAISE NOTICE.

-- CreateEnum
CREATE TYPE "public"."DeliveryPricingMode" AS ENUM ('fixed', 'zone', 'distance', 'zone_distance');

-- AlterTable
ALTER TABLE "public"."branch" ADD COLUMN     "delivery_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "public"."customer_order" ADD COLUMN     "delivery_fee_before_free" INTEGER,
ADD COLUMN     "delivery_zone_id" TEXT,
ADD COLUMN     "distance_m" INTEGER,
ADD COLUMN     "free_applied" BOOLEAN,
ADD COLUMN     "pricing_mode" "public"."DeliveryPricingMode",
ADD COLUMN     "zone_name" TEXT;

-- CreateTable
CREATE TABLE "public"."delivery_settings" (
    "organization_id" TEXT NOT NULL,
    "pricing_mode" "public"."DeliveryPricingMode" NOT NULL,
    "fixed_price" INTEGER NOT NULL,
    "base_price" INTEGER NOT NULL,
    "included_km" INTEGER NOT NULL,
    "per_km_price" INTEGER NOT NULL,
    "rounding_step" INTEGER NOT NULL,
    "distance_coeff_permille" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "public"."delivery_zone" (
    "id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "polygon" JSONB,
    "position" INTEGER NOT NULL,
    "price" INTEGER,
    "min_order_sum" INTEGER,
    "free_from_sum" INTEGER,
    "is_active" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_zone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_zone_branch_id_position_idx" ON "public"."delivery_zone"("branch_id", "position");

-- At most one "whole delivery area" zone (no polygon) per branch
CREATE UNIQUE INDEX "delivery_zone_one_whole_area_per_branch" ON "public"."delivery_zone"("branch_id") WHERE "polygon" IS NULL;

-- AddForeignKey
ALTER TABLE "public"."delivery_settings" ADD CONSTRAINT "delivery_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."delivery_zone" ADD CONSTRAINT "delivery_zone_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data (docs/DELIVERY.md, section 12).
-- 1-2. Settings of every venue (the code never substitutes a missing row). A venue with any wave 19 rule keeps
-- straight-line distances (coefficient 1000); the rest get the platform defaults. Mode: branch zones -> zone;
-- else a branch distance rule -> distance; else the default rule -> distance when it charges per km, fixed with
-- its base price otherwise. Distance parameters: the default rule, else the distance rule of the branch with the
-- most orders in 90 days (a tie: the smaller branch id).
INSERT INTO "public"."delivery_settings" ("organization_id", "pricing_mode", "fixed_price", "base_price",
  "included_km", "per_km_price", "rounding_step", "distance_coeff_permille", "updated_at")
SELECT o."id",
  (CASE
    WHEN f.has_zones THEN 'zone'
    WHEN f.has_distance THEN 'distance'
    WHEN da."organization_id" IS NOT NULL AND da."price_per_km" > 0 THEN 'distance'
    ELSE 'fixed'
  END)::"public"."DeliveryPricingMode",
  CASE
    WHEN NOT f.has_zones AND NOT f.has_distance AND da."organization_id" IS NOT NULL AND da."price_per_km" = 0
      THEN da."base_price"
    ELSE 0
  END,
  COALESCE(da."base_price", br."base_price", 0),
  COALESCE(ROUND(da."included_km"), ROUND(br."included_km"), 3)::INTEGER,
  COALESCE(da."price_per_km", br."price_per_km", 0),
  COALESCE(s."delivery_price_step", 1000),
  CASE WHEN f.has_zones OR f.has_distance OR da."organization_id" IS NOT NULL THEN 1000 ELSE 1300 END,
  now()
FROM "public"."organization" o
LEFT JOIN "public"."organization_order_settings" s ON s."organization_id" = o."id"
LEFT JOIN "public"."delivery_area" da ON da."organization_id" = o."id"
CROSS JOIN LATERAL (
  SELECT
    EXISTS (SELECT 1 FROM "public"."branch_delivery_zone" z JOIN "public"."branch" b ON b."id" = z."branch_id"
      WHERE b."organization_id" = o."id") AS has_zones,
    EXISTS (SELECT 1 FROM "public"."branch_delivery_distance" d JOIN "public"."branch" b ON b."id" = d."branch_id"
      WHERE b."organization_id" = o."id") AS has_distance
) f
LEFT JOIN LATERAL (
  SELECT d.*
  FROM "public"."branch_delivery_distance" d
  JOIN "public"."branch" b ON b."id" = d."branch_id"
  WHERE b."organization_id" = o."id"
  ORDER BY (SELECT count(*) FROM "public"."customer_order" co
    WHERE co."branch_id" = b."id" AND co."created_at" >= now() - INTERVAL '90 days') DESC, b."id"
  LIMIT 1
) br ON true;

-- 3. Branch zones one to one, in their order: "Зона N", a zero minimum is no minimum
INSERT INTO "public"."delivery_zone" ("id", "branch_id", "name", "polygon", "position", "price", "min_order_sum",
  "free_from_sum", "is_active", "updated_at")
SELECT gen_random_uuid()::text, z."branch_id",
  'Зона ' || row_number() OVER (PARTITION BY z."branch_id" ORDER BY z."position", z."id"),
  z."polygon",
  (row_number() OVER (PARTITION BY z."branch_id" ORDER BY z."position", z."id") - 1)::INTEGER,
  z."price", NULLIF(z."min_order", 0), z."free_from", true, now()
FROM "public"."branch_delivery_zone" z;

-- 4. A branch distance rule becomes a 64-point circle of max_km around the branch, after its zones
INSERT INTO "public"."delivery_zone" ("id", "branch_id", "name", "polygon", "position", "price", "min_order_sum",
  "free_from_sum", "is_active", "updated_at")
SELECT gen_random_uuid()::text, d."branch_id",
  'До ' || replace(d."max_km"::text, '.', ',') || ' км',
  (SELECT jsonb_agg(jsonb_build_array(
      round((b."latitude" + d."max_km" * 1000 / 111320.0 * cos(2 * pi() * i / 64))::numeric, 6),
      round((b."longitude" + d."max_km" * 1000 / (111320.0 * cos(radians(b."latitude"))) * sin(2 * pi() * i / 64))::numeric, 6)
    ) ORDER BY i)
    FROM generate_series(0, 63) AS i),
  (SELECT count(*) FROM "public"."delivery_zone" e WHERE e."branch_id" = d."branch_id")::INTEGER,
  d."base_price", NULLIF(d."min_order", 0), d."free_from", true, now()
FROM "public"."branch_delivery_distance" d
JOIN "public"."branch" b ON b."id" = d."branch_id";

-- 5. The default rule: "the whole delivery area" (no polygon) last on every delivering branch of the venue; the
-- area parts stay the outer boundary
INSERT INTO "public"."delivery_zone" ("id", "branch_id", "name", "polygon", "position", "price", "min_order_sum",
  "free_from_sum", "is_active", "updated_at")
SELECT gen_random_uuid()::text, b."id", 'Вся зона доставки', NULL,
  (SELECT count(*) FROM "public"."delivery_zone" e WHERE e."branch_id" = b."id")::INTEGER,
  da."base_price", NULLIF(da."min_order", 0), da."free_from", true, now()
FROM "public"."delivery_area" da
JOIN "public"."branch" b ON b."organization_id" = da."organization_id"
WHERE b."accepts_delivery";

-- 6. Losses, for the wave report
DO $$
DECLARE
  r RECORD;
BEGIN
  -- Mode zone: the per-km surcharge of distance and default rules is gone, their zones keep the base price
  FOR r IN
    SELECT o."id" AS org, o."name", b."id" AS branch, d."price_per_km"
    FROM "public"."delivery_settings" ds
    JOIN "public"."organization" o ON o."id" = ds."organization_id"
    JOIN "public"."branch" b ON b."organization_id" = o."id"
    JOIN "public"."branch_delivery_distance" d ON d."branch_id" = b."id"
    WHERE ds."pricing_mode" = 'zone' AND d."price_per_km" > 0
  LOOP
    RAISE NOTICE 'delivery_v2 loss: org=% (%) branch=%: mode zone, the distance rule loses % per km', r.org, r."name", r.branch, r."price_per_km";
  END LOOP;
  FOR r IN
    SELECT o."id" AS org, o."name", da."price_per_km"
    FROM "public"."delivery_settings" ds
    JOIN "public"."organization" o ON o."id" = ds."organization_id"
    JOIN "public"."delivery_area" da ON da."organization_id" = o."id"
    WHERE ds."pricing_mode" = 'zone' AND da."price_per_km" > 0
  LOOP
    RAISE NOTICE 'delivery_v2 loss: org=% (%) branch=*: mode zone, the default rule loses % per km', r.org, r."name", r."price_per_km";
  END LOOP;
  -- Mode distance: a branch rule other than the one the venue took now prices by the venue parameters
  FOR r IN
    SELECT o."id" AS org, o."name", b."id" AS branch, d."base_price", d."included_km", d."price_per_km",
      ds."base_price" AS v_base, ds."included_km" AS v_km, ds."per_km_price" AS v_per_km
    FROM "public"."delivery_settings" ds
    JOIN "public"."organization" o ON o."id" = ds."organization_id"
    JOIN "public"."branch" b ON b."organization_id" = o."id"
    JOIN "public"."branch_delivery_distance" d ON d."branch_id" = b."id"
    WHERE ds."pricing_mode" = 'distance'
      AND (d."base_price" <> ds."base_price" OR d."included_km" <> ds."included_km" OR d."price_per_km" <> ds."per_km_price")
  LOOP
    RAISE NOTICE 'delivery_v2 loss: org=% (%) branch=%: the branch rule %/% km/% per km is replaced by the venue %/% km/%',
      r.org, r."name", r.branch, r."base_price", r."included_km", r."price_per_km", r.v_base, r.v_km, r.v_per_km;
  END LOOP;
  -- Whole kilometres only
  FOR r IN
    SELECT o."id" AS org, o."name", ds."included_km", src.km
    FROM "public"."delivery_settings" ds
    JOIN "public"."organization" o ON o."id" = ds."organization_id"
    JOIN LATERAL (
      SELECT da."included_km" AS km FROM "public"."delivery_area" da WHERE da."organization_id" = o."id"
      UNION ALL
      SELECT d."included_km" FROM "public"."branch_delivery_distance" d JOIN "public"."branch" b ON b."id" = d."branch_id"
        WHERE b."organization_id" = o."id"
    ) src ON src.km <> trunc(src.km)
  LOOP
    RAISE NOTICE 'delivery_v2 loss: org=% (%) branch=*: included % km rounded, the venue has % km', r.org, r."name", r.km, r."included_km";
  END LOOP;
END $$;

-- 7. Delivery stays on where the branch took deliveries and now has an active zone
UPDATE "public"."branch" b SET "delivery_enabled" = true
WHERE b."accepts_delivery"
  AND EXISTS (SELECT 1 FROM "public"."delivery_zone" z WHERE z."branch_id" = b."id" AND z."is_active");

-- 8-9. Publication and placed orders are not touched: a published venue stays published, old orders keep a null
-- snapshot.
