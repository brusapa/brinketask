CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TABLE "checklist_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"text" text NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"sort_key" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "reminder_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reminder_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"occurrence_date" date NOT NULL,
	"occurrence_time" time,
	"fire_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"claimed_at" timestamp with time zone,
	"claim_expires_at" timestamp with time zone,
	"generation" integer NOT NULL,
	"snoozed_from_job_id" uuid,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "reminder_jobs_status_check" CHECK ("reminder_jobs"."status" IN ('pending', 'dispatching', 'done', 'cancelled', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"trigger_type" text DEFAULT 'time' NOT NULL,
	"offset_minutes" integer,
	"days_before" integer,
	"at_time" time,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "reminders_trigger_type_check" CHECK ("reminders"."trigger_type" IN ('time', 'location', 'wifi')),
	CONSTRAINT "reminders_time_trigger_xor_check" CHECK ("reminders"."trigger_type" <> 'time' OR (("reminders"."offset_minutes" IS NOT NULL AND "reminders"."offset_minutes" >= 0 AND "reminders"."days_before" IS NULL AND "reminders"."at_time" IS NULL) OR ("reminders"."offset_minutes" IS NULL AND "reminders"."days_before" IS NOT NULL AND "reminders"."days_before" >= 0)))
);
--> statement-breakpoint
CREATE TABLE "task_completions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"occurrence_date" date,
	"occurrence_time" time,
	"completed_at" timestamp with time zone NOT NULL,
	"completed_by" uuid NOT NULL,
	"kind" text NOT NULL,
	"reverts_id" uuid,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "task_completions_kind_check" CHECK ("task_completions"."kind" IN ('completed', 'skipped', 'reverted')),
	CONSTRAINT "task_completions_reverts_check" CHECK (("task_completions"."kind" = 'reverted' AND "task_completions"."reverts_id" IS NOT NULL) OR ("task_completions"."kind" <> 'reverted' AND "task_completions"."reverts_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"list_id" uuid NOT NULL,
	"parent_id" uuid,
	"created_by" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"priority" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"sort_key" text COLLATE "C" NOT NULL,
	"date_kind" text DEFAULT 'none' NOT NULL,
	"due_date" date,
	"due_time" time,
	"time_zone" text,
	"due_at" timestamp with time zone,
	"rrule" text,
	"repeat_from" text,
	"series_start" date,
	"occurrence_count" integer DEFAULT 0 NOT NULL,
	"create_fingerprint" text,
	"delete_batch_id" uuid,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce("title", '')), 'A') || setweight(to_tsvector('simple', coalesce("description", '')), 'B')) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tasks_id_list_id_key" UNIQUE("id","list_id"),
	CONSTRAINT "tasks_parent_not_self_check" CHECK ("tasks"."parent_id" <> "tasks"."id"),
	CONSTRAINT "tasks_subtask_no_rrule_check" CHECK ("tasks"."parent_id" IS NULL OR "tasks"."rrule" IS NULL),
	CONSTRAINT "tasks_priority_check" CHECK ("tasks"."priority" IN (0, 1, 3, 5)),
	CONSTRAINT "tasks_status_check" CHECK ("tasks"."status" IN ('open', 'completed')),
	CONSTRAINT "tasks_date_kind_check" CHECK ("tasks"."date_kind" IN ('none', 'allday', 'datetime')),
	CONSTRAINT "tasks_repeat_from_check" CHECK ("tasks"."repeat_from" IS NULL OR "tasks"."repeat_from" IN ('due', 'completion')),
	CONSTRAINT "tasks_occurrence_count_check" CHECK ("tasks"."occurrence_count" >= 0),
	CONSTRAINT "tasks_date_consistency_check" CHECK (("tasks"."date_kind" = 'none' AND "tasks"."due_date" IS NULL AND "tasks"."due_time" IS NULL AND "tasks"."time_zone" IS NULL AND "tasks"."due_at" IS NULL) OR ("tasks"."date_kind" = 'allday' AND "tasks"."due_date" IS NOT NULL AND "tasks"."due_time" IS NULL AND "tasks"."time_zone" IS NULL AND "tasks"."due_at" IS NULL) OR ("tasks"."date_kind" = 'datetime' AND "tasks"."due_date" IS NOT NULL AND "tasks"."due_time" IS NOT NULL AND (("tasks"."time_zone" IS NULL AND "tasks"."due_at" IS NULL) OR ("tasks"."time_zone" IS NOT NULL AND "tasks"."due_at" IS NOT NULL)))),
	CONSTRAINT "tasks_recurrence_consistency_check" CHECK (("tasks"."rrule" IS NULL AND "tasks"."repeat_from" IS NULL AND "tasks"."series_start" IS NULL) OR ("tasks"."rrule" IS NOT NULL AND "tasks"."repeat_from" IS NOT NULL AND "tasks"."series_start" IS NOT NULL AND "tasks"."date_kind" <> 'none')),
	CONSTRAINT "tasks_delete_batch_consistency_check" CHECK ("tasks"."deleted_at" IS NOT NULL OR "tasks"."delete_batch_id" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_jobs" ADD CONSTRAINT "reminder_jobs_reminder_id_reminders_id_fk" FOREIGN KEY ("reminder_id") REFERENCES "public"."reminders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_jobs" ADD CONSTRAINT "reminder_jobs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_jobs" ADD CONSTRAINT "reminder_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_jobs" ADD CONSTRAINT "reminder_jobs_snoozed_from_job_id_reminder_jobs_id_fk" FOREIGN KEY ("snoozed_from_job_id") REFERENCES "public"."reminder_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_completions" ADD CONSTRAINT "task_completions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_completions" ADD CONSTRAINT "task_completions_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_completions" ADD CONSTRAINT "task_completions_reverts_id_task_completions_id_fk" FOREIGN KEY ("reverts_id") REFERENCES "public"."task_completions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_list_id_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_id_list_id_fkey" FOREIGN KEY ("parent_id","list_id") REFERENCES "public"."tasks"("id","list_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "checklist_items_task_sort_key_idx" ON "checklist_items" USING btree ("task_id","sort_key");--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_jobs_idempotency_key_key" ON "reminder_jobs" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "reminder_jobs_pending_task_id_idx" ON "reminder_jobs" USING btree ("task_id") WHERE "reminder_jobs"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "reminder_jobs_pending_fire_at_idx" ON "reminder_jobs" USING btree ("fire_at") WHERE "reminder_jobs"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "reminder_jobs_pending_user_id_idx" ON "reminder_jobs" USING btree ("user_id") WHERE "reminder_jobs"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "reminders_task_id_idx" ON "reminders" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_completions_reverts_id_key" ON "task_completions" USING btree ("reverts_id") WHERE "task_completions"."reverts_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "task_completions_completed_by_completed_at_idx" ON "task_completions" USING btree ("completed_by","completed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "task_completions_task_occurrence_idx" ON "task_completions" USING btree ("task_id","occurrence_date","occurrence_time");--> statement-breakpoint
CREATE INDEX "tasks_list_status_sort_key_idx" ON "tasks" USING btree ("list_id","status","sort_key") WHERE "tasks"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "tasks_list_due_date_idx" ON "tasks" USING btree ("list_id","due_date") WHERE "tasks"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "tasks_parent_id_idx" ON "tasks" USING btree ("parent_id") WHERE "tasks"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "tasks_due_at_idx" ON "tasks" USING btree ("due_at") WHERE "tasks"."deleted_at" IS NULL AND "tasks"."due_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tasks_search_vector_idx" ON "tasks" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "tasks_title_trgm_idx" ON "tasks" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE FUNCTION "tasks_enforce_max_depth"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_grandparent_id uuid;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_id INTO v_grandparent_id
      FROM tasks
      WHERE id = NEW.parent_id
      FOR SHARE;
    IF v_grandparent_id IS NOT NULL THEN
      RAISE EXCEPTION 'subtasks cannot have subtasks (no grandchildren)'
        USING ERRCODE = '23514', CONSTRAINT = 'tasks_no_grandchildren';
    END IF;
    IF TG_OP = 'UPDATE' AND EXISTS (
      SELECT 1 FROM tasks WHERE parent_id = NEW.id
    ) THEN
      RAISE EXCEPTION 'a task with subtasks cannot become a subtask (no grandchildren)'
        USING ERRCODE = '23514', CONSTRAINT = 'tasks_no_grandchildren';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "tasks_enforce_max_depth_trigger"
BEFORE INSERT OR UPDATE OF "parent_id" ON "tasks"
FOR EACH ROW
EXECUTE FUNCTION "tasks_enforce_max_depth"();