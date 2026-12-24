CREATE TABLE "plan_releases" (
	"planId" uuid NOT NULL,
	"key" text NOT NULL,
	"jobId" uuid NOT NULL,
	"messageId" uuid NOT NULL,
	"approvedBy" text NOT NULL,
	"evidenceId" uuid,
	"knowledgeId" uuid,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_releases_planId_key_pk" PRIMARY KEY("planId","key"),
	CONSTRAINT "plan_releases_jobId_unique" UNIQUE("jobId")
);
--> statement-breakpoint
CREATE TABLE "task_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channelId" uuid NOT NULL,
	"entryId" uuid NOT NULL,
	"revision" integer NOT NULL,
	"version" integer NOT NULL,
	"draft" jsonb NOT NULL,
	"costs" jsonb NOT NULL,
	"createdBy" text NOT NULL,
	"approvedBy" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"approvedAt" timestamp with time zone,
	CONSTRAINT "task_plans_entryId_version_unique" UNIQUE("entryId","version")
);
--> statement-breakpoint
ALTER TABLE "agent_previews" ADD COLUMN "propose" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD COLUMN "planId" uuid;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD COLUMN "planKey" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "suggestion" jsonb;--> statement-breakpoint
ALTER TABLE "run_steps" ADD COLUMN "propose" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run_steps" ADD COLUMN "planId" uuid;--> statement-breakpoint
ALTER TABLE "run_steps" ADD COLUMN "planKey" text;--> statement-breakpoint
ALTER TABLE "run_steps" ADD COLUMN "handoffIds" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_releases" ADD CONSTRAINT "plan_releases_planId_task_plans_id_fk" FOREIGN KEY ("planId") REFERENCES "public"."task_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_releases" ADD CONSTRAINT "plan_releases_jobId_jobs_id_fk" FOREIGN KEY ("jobId") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_releases" ADD CONSTRAINT "plan_releases_messageId_messages_id_fk" FOREIGN KEY ("messageId") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_releases" ADD CONSTRAINT "plan_releases_approvedBy_user_id_fk" FOREIGN KEY ("approvedBy") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_releases" ADD CONSTRAINT "plan_releases_evidenceId_messages_id_fk" FOREIGN KEY ("evidenceId") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_releases" ADD CONSTRAINT "plan_releases_knowledgeId_entries_id_fk" FOREIGN KEY ("knowledgeId") REFERENCES "public"."entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plans" ADD CONSTRAINT "task_plans_createdBy_user_id_fk" FOREIGN KEY ("createdBy") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plans" ADD CONSTRAINT "task_plans_approvedBy_user_id_fk" FOREIGN KEY ("approvedBy") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plans" ADD CONSTRAINT "plan_entry_fk" FOREIGN KEY ("channelId","entryId") REFERENCES "public"."entries"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plans" ADD CONSTRAINT "plan_revision_fk" FOREIGN KEY ("entryId","revision") REFERENCES "public"."entry_revisions"("entryId","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_planId_task_plans_id_fk" FOREIGN KEY ("planId") REFERENCES "public"."task_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_planId_task_plans_id_fk" FOREIGN KEY ("planId") REFERENCES "public"."task_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_steps_planId_planKey_index" ON "run_steps" USING btree ("planId","planKey");