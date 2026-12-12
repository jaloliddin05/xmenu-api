-- A disabled courier frees the phone and the Telegram account: uniqueness only among the active couriers.
-- Prisma cannot express partial unique indexes: the model keeps plain indexes.
DROP INDEX "public"."courier_organization_id_phone_key";
DROP INDEX "public"."courier_organization_id_telegram_user_id_key";

CREATE INDEX "courier_organization_id_phone_idx" ON "public"."courier"("organization_id", "phone");
CREATE INDEX "courier_organization_id_telegram_user_id_idx" ON "public"."courier"("organization_id", "telegram_user_id");

CREATE UNIQUE INDEX "courier_active_phone_key" ON "public"."courier"("organization_id", "phone") WHERE "is_active";
CREATE UNIQUE INDEX "courier_active_telegram_user_id_key" ON "public"."courier"("organization_id", "telegram_user_id") WHERE "is_active" AND "telegram_user_id" IS NOT NULL;
