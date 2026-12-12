CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"create_fingerprint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tags_name_check" CHECK (length(btrim("tags"."name")) BETWEEN 1 AND 100),
	CONSTRAINT "tags_color_check" CHECK ("tags"."color" IS NULL OR "tags"."color" ~ '^#[0-9a-f]{6}$')
);
--> statement-breakpoint
CREATE TABLE "task_tags" (
	"task_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "task_tags_task_id_tag_id_pk" PRIMARY KEY("task_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "folders" ADD COLUMN "create_fingerprint" text;--> statement-breakpoint
ALTER TABLE "lists" ADD COLUMN "create_fingerprint" text;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_tags" ADD CONSTRAINT "task_tags_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_tags" ADD CONSTRAINT "task_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tags_owner_lower_name_key" ON "tags" USING btree ("owner_id",lower("name")) WHERE "tags"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "tags_owner_id_idx" ON "tags" USING btree ("owner_id") WHERE "tags"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "task_tags_tag_id_idx" ON "task_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "folders_owner_sort_key_idx" ON "folders" USING btree ("owner_id","sort_key") WHERE "folders"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "list_members_user_id_idx" ON "list_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "lists_owner_sort_key_idx" ON "lists" USING btree ("owner_id","sort_key") WHERE "lists"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "lists_folder_id_idx" ON "lists" USING btree ("folder_id") WHERE "lists"."deleted_at" IS NULL AND "lists"."folder_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_name_check" CHECK (length(btrim("folders"."name")) BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_name_check" CHECK (length(btrim("lists"."name")) BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_color_check" CHECK ("lists"."color" IS NULL OR "lists"."color" ~ '^#[0-9a-f]{6}$');--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_inbox_not_deleted_check" CHECK ("lists"."kind" <> 'inbox' OR "lists"."deleted_at" IS NULL);