-- Wave 20R2: iiko without schedules. The delivered steps wait for their command by webhook or one check
-- (on_way_sent, delivered_sent), the check after webhook silence counts from pos_event_at, and the nightly
-- menu import of an unchanged menu writes nothing (menu_hash).
ALTER TYPE "PosDeliveredPush" ADD VALUE 'on_way_sent';
ALTER TYPE "PosDeliveredPush" ADD VALUE 'delivered_sent';

ALTER TABLE "pos_integration" ADD COLUMN "menu_hash" TEXT;

ALTER TABLE "pos_order" ADD COLUMN "pos_event_at" TIMESTAMP(3);
