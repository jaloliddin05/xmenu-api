-- Wave 21E (docs/PAYMENTS.md, 4.2 p. 8 and 4.3 p. 3): the refund sweeper's marks and Payme's late confirmation
-- of a refund marked by hand.

-- AlterTable
ALTER TABLE "public"."customer_order" ADD COLUMN     "refund_provider_confirmed_at" TIMESTAMP(3),
ADD COLUMN     "refund_requested_at" TIMESTAMP(3),
ADD COLUMN     "refund_requeued_at" TIMESTAMP(3);
