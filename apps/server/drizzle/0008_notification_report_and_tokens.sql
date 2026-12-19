ALTER TABLE "notification_deliveries" ADD COLUMN "first_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "actioned_at" timestamp with time zone;--> statement-breakpoint
UPDATE "notification_deliveries" SET "actioned_at" = "clicked_at", "clicked_at" = NULL WHERE "action" IS NOT NULL AND "actioned_at" IS NULL;--> statement-breakpoint
CREATE INDEX "reminder_jobs_user_id_fire_at_idx" ON "reminder_jobs" USING btree ("user_id","fire_at");