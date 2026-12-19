ALTER TABLE "notification_deliveries" ADD COLUMN "first_attempt_at" timestamp with time zone;--> statement-breakpoint
DELETE FROM "notification_action_tokens" AS "nat"
USING (
  SELECT
    "token_hash",
    ROW_NUMBER() OVER (PARTITION BY "delivery_id" ORDER BY "expires_at" DESC, "token_hash" DESC) AS "rn"
  FROM "notification_action_tokens"
  WHERE "used_at" IS NULL
) AS "dups"
WHERE "nat"."token_hash" = "dups"."token_hash"
  AND "dups"."rn" > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_action_tokens_active_delivery_id_key" ON "notification_action_tokens" USING btree ("delivery_id") WHERE "notification_action_tokens"."used_at" IS NULL;--> statement-breakpoint
CREATE INDEX "reminder_jobs_user_id_fire_at_idx" ON "reminder_jobs" USING btree ("user_id","fire_at");
