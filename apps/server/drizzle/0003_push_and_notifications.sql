CREATE TABLE "notification_action_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"allowed_actions" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"claim_expires_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"status_code" integer,
	"error" text,
	"tag" text NOT NULL,
	"clicked_at" timestamp with time zone,
	"action" text,
	CONSTRAINT "notification_deliveries_status_check" CHECK ("notification_deliveries"."status" IN ('pending', 'sending', 'accepted', 'gone', 'failed')),
	CONSTRAINT "notification_deliveries_attempts_check" CHECK ("notification_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text NOT NULL,
	"device_label" text,
	"platform" text DEFAULT 'webpush' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_success_at" timestamp with time zone,
	"failure_count" smallint DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "push_subscriptions_platform_check" CHECK ("push_subscriptions"."platform" IN ('webpush', 'fcm', 'unifiedpush')),
	CONSTRAINT "push_subscriptions_failure_count_check" CHECK ("push_subscriptions"."failure_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "reminder_jobs" ADD COLUMN "handled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_action_tokens" ADD CONSTRAINT "notification_action_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_action_tokens" ADD CONSTRAINT "notification_action_tokens_job_id_reminder_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."reminder_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_action_tokens" ADD CONSTRAINT "notification_action_tokens_delivery_id_notification_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."notification_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_job_id_reminder_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."reminder_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_subscription_id_push_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_action_tokens_job_id_idx" ON "notification_action_tokens" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "notification_action_tokens_delivery_id_idx" ON "notification_action_tokens" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "notification_action_tokens_expires_at_idx" ON "notification_action_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "notification_action_tokens_used_at_idx" ON "notification_action_tokens" USING btree ("used_at") WHERE "notification_action_tokens"."used_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_job_subscription_key" ON "notification_deliveries" USING btree ("job_id","subscription_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_subscription_id_idx" ON "notification_deliveries" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_retry_idx" ON "notification_deliveries" USING btree ("next_retry_at") WHERE "notification_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "notification_deliveries_sending_claim_expires_idx" ON "notification_deliveries" USING btree ("claim_expires_at") WHERE "notification_deliveries"."status" = 'sending';--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_active_endpoint_key" ON "push_subscriptions" USING btree ("endpoint") WHERE "push_subscriptions"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "push_subscriptions_active_user_id_idx" ON "push_subscriptions" USING btree ("user_id") WHERE "push_subscriptions"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "reminder_jobs_dispatching_claim_expires_idx" ON "reminder_jobs" USING btree ("claim_expires_at") WHERE "reminder_jobs"."status" = 'dispatching';--> statement-breakpoint
CREATE INDEX "reminder_jobs_dispatching_task_id_idx" ON "reminder_jobs" USING btree ("task_id") WHERE "reminder_jobs"."status" = 'dispatching';--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_jobs_snoozed_from_job_id_key" ON "reminder_jobs" USING btree ("snoozed_from_job_id") WHERE "reminder_jobs"."snoozed_from_job_id" IS NOT NULL;