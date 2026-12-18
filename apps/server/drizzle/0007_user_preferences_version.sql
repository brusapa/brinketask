ALTER TABLE "users" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_date_format_check" CHECK ("users"."date_format" IN ('dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_version_check" CHECK ("users"."version" >= 1);--> statement-breakpoint
UPDATE "reminders" AS "r"
SET "at_time" = "u"."default_allday_reminder_time"
FROM "tasks" AS "t"
INNER JOIN "lists" AS "l" ON "l"."id" = "t"."list_id"
INNER JOIN "users" AS "u" ON "u"."id" = "l"."owner_id"
WHERE "r"."task_id" = "t"."id"
  AND "r"."days_before" IS NOT NULL
  AND "r"."at_time" IS NULL;
