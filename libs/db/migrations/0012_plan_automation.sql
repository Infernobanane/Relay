ALTER TABLE "jobs" ADD COLUMN "automationId" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "correction" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "automationEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_plans" ADD COLUMN "automationState" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_plans" ADD COLUMN "automationId" uuid;--> statement-breakpoint
ALTER TABLE "task_plans" ADD COLUMN "automationUserId" text;--> statement-breakpoint
ALTER TABLE "task_plans" ADD COLUMN "automationSessionId" text;--> statement-breakpoint
ALTER TABLE "task_plans" ADD CONSTRAINT "task_plans_automationUserId_user_id_fk" FOREIGN KEY ("automationUserId") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_plans" ADD CONSTRAINT "task_plans_automationId_unique" UNIQUE("automationId");