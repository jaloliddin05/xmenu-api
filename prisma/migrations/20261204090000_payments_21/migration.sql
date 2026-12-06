-- Wave 21 (docs/PAYMENTS.md): refunds that wait for a person, how a cash order was settled, no "card to the
-- courier" payment method any more. Old orders paid with card keep payment_method = card.

-- CreateEnum
CREATE TYPE "public"."RefundManualReason" AS ENUM ('payme_cabinet', 'provider_rejected', 'retries_exhausted', 'provider_unknown');

-- CreateEnum
CREATE TYPE "public"."RefundSource" AS ENUM ('provider', 'manual');

-- CreateEnum
CREATE TYPE "public"."SettledWith" AS ENUM ('cash', 'card', 'unknown');

-- AlterEnum
ALTER TYPE "public"."OrderPaymentStatus" ADD VALUE 'refund_manual';

-- AlterTable
ALTER TABLE "public"."customer_order" ADD COLUMN     "refund_manual_reason" "public"."RefundManualReason",
ADD COLUMN     "refund_note" VARCHAR(200),
ADD COLUMN     "refund_source" "public"."RefundSource",
ADD COLUMN     "refunded_at" TIMESTAMP(3),
ADD COLUMN     "refunded_by_staff_id" TEXT,
ADD COLUMN     "settled_with" "public"."SettledWith";

-- The card switch goes away: a venue left without a working method keeps one (cash). Online works only with an
-- enabled provider (docs/PAYMENTS.md, section 2)
UPDATE "public"."organization_order_settings" s
SET "delivery_pay_cash" = true
WHERE s."delivery_pay_card" AND NOT s."delivery_pay_cash"
  AND NOT (s."delivery_pay_online" AND EXISTS (
    SELECT 1 FROM "public"."organization_payment_provider" p
    WHERE p."organization_id" = s."organization_id" AND p."is_enabled"
  ));

-- AlterTable
ALTER TABLE "public"."organization_order_settings" DROP COLUMN "delivery_pay_card";

-- CreateIndex
CREATE INDEX "customer_order_organization_id_payment_status_idx" ON "public"."customer_order"("organization_id", "payment_status");
