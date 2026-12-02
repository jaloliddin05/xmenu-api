-- Wave SMS: delivery records of SMS (smsxabarnoma delivery reports, daily counters). No phone and no text;
-- deleted after 90 days by the retention job.

-- CreateEnum
CREATE TYPE "public"."sms_purpose" AS ENUM ('guest_otp', 'staff_otp', 'staff_notice', 'branch_escalation');

-- CreateTable
CREATE TABLE "public"."sms_message" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "purpose" "public"."sms_purpose" NOT NULL,
    "organization_id" TEXT,
    "status" TEXT NOT NULL,
    "parts" INTEGER,
    "cost" DECIMAL(12,2),
    "error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sms_message_provider_id_key" ON "public"."sms_message"("provider_id");

-- CreateIndex
CREATE UNIQUE INDEX "sms_message_idempotency_key_key" ON "public"."sms_message"("idempotency_key");

-- CreateIndex
CREATE INDEX "sms_message_created_at_idx" ON "public"."sms_message"("created_at");

-- AddForeignKey
ALTER TABLE "public"."sms_message" ADD CONSTRAINT "sms_message_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

