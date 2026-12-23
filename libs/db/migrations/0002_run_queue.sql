CREATE TYPE "public"."job_state" AS ENUM('queued', 'claimed', 'dispatching', 'stopping', 'succeeded', 'cancelled', 'blocked', 'failed', 'uncertain');--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"jobId" uuid NOT NULL,
	"actorId" text,
	"action" text NOT NULL,
	"decision" "job_state" NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_requests" (
	"userId" text NOT NULL,
	"key" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"jobId" uuid NOT NULL,
	CONSTRAINT "job_requests_userId_key_pk" PRIMARY KEY("userId","key")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"runId" uuid NOT NULL,
	"stepId" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"sessionId" text NOT NULL,
	"previewId" uuid NOT NULL,
	"state" "job_state" DEFAULT 'queued' NOT NULL,
	"leaseId" uuid,
	"leaseUntil" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatchedAt" timestamp with time zone,
	"finishedAt" timestamp with time zone,
	"result" text,
	"inputCharacters" integer,
	CONSTRAINT "jobs_stepId_attempt_unique" UNIQUE("stepId","attempt")
);
--> statement-breakpoint
CREATE TABLE "run_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"runId" uuid NOT NULL,
	"position" integer NOT NULL,
	"profileId" uuid NOT NULL,
	"version" integer NOT NULL,
	"sourceIds" uuid[] NOT NULL,
	CONSTRAINT "run_steps_runId_position_unique" UNIQUE("runId","position"),
	CONSTRAINT "run_steps_runId_id_unique" UNIQUE("runId","id")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"entryId" uuid NOT NULL,
	"revision" integer NOT NULL,
	"userId" text NOT NULL,
	"fingerprint" text NOT NULL,
	"planVersion" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_userId_entryId_revision_fingerprint_unique" UNIQUE("userId","entryId","revision","fingerprint"),
	CONSTRAINT "runs_projectId_channelId_id_unique" UNIQUE("projectId","channelId","id")
);
--> statement-breakpoint
CREATE TABLE "step_dependencies" (
	"runId" uuid NOT NULL,
	"stepId" uuid NOT NULL,
	"predecessorId" uuid NOT NULL,
	CONSTRAINT "step_dependencies_runId_stepId_predecessorId_pk" PRIMARY KEY("runId","stepId","predecessorId")
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_jobId_jobs_id_fk" FOREIGN KEY ("jobId") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actorId_user_id_fk" FOREIGN KEY ("actorId") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requests" ADD CONSTRAINT "job_requests_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requests" ADD CONSTRAINT "job_requests_jobId_jobs_id_fk" FOREIGN KEY ("jobId") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "job_run_fk" FOREIGN KEY ("projectId","channelId","runId") REFERENCES "public"."runs"("projectId","channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "job_step_fk" FOREIGN KEY ("runId","stepId") REFERENCES "public"."run_steps"("runId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "step_run_fk" FOREIGN KEY ("projectId","channelId","runId") REFERENCES "public"."runs"("projectId","channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "step_profile_fk" FOREIGN KEY ("projectId","profileId","version") REFERENCES "public"."agent_profile_versions"("projectId","profileId","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "run_channel_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "run_entry_fk" FOREIGN KEY ("channelId","entryId") REFERENCES "public"."entries"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "run_revision_fk" FOREIGN KEY ("entryId","revision") REFERENCES "public"."entry_revisions"("entryId","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_dependencies" ADD CONSTRAINT "dependency_step_fk" FOREIGN KEY ("runId","stepId") REFERENCES "public"."run_steps"("runId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_dependencies" ADD CONSTRAINT "dependency_predecessor_fk" FOREIGN KEY ("runId","predecessorId") REFERENCES "public"."run_steps"("runId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_jobId_createdAt_index" ON "audit_events" USING btree ("jobId","createdAt");--> statement-breakpoint
CREATE INDEX "jobs_state_leaseUntil_createdAt_index" ON "jobs" USING btree ("state","leaseUntil","createdAt");--> statement-breakpoint
CREATE INDEX "jobs_channelId_createdAt_index" ON "jobs" USING btree ("channelId","createdAt");