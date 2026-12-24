CREATE TABLE "mcp_client_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"userId" text NOT NULL,
	"issuer" text NOT NULL,
	"resource" text NOT NULL,
	"clientId" text NOT NULL,
	"subject" text NOT NULL,
	"profileId" uuid NOT NULL,
	"version" integer NOT NULL,
	"invoke" boolean NOT NULL,
	"dailyLimit" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"revokedAt" timestamp with time zone,
	CONSTRAINT "mcp_client_grants_channelId_id_unique" UNIQUE("channelId","id")
);
--> statement-breakpoint
CREATE TABLE "mcp_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channelId" uuid NOT NULL,
	"clientGrantId" uuid NOT NULL,
	"requestKey" text NOT NULL,
	"fingerprint" text NOT NULL,
	"prompt" text,
	"quote" jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"deniedAt" timestamp with time zone,
	CONSTRAINT "mcp_requests_requestKey_unique" UNIQUE("requestKey"),
	CONSTRAINT "mcp_requests_channelId_id_unique" UNIQUE("channelId","id")
);
--> statement-breakpoint
ALTER TABLE "jobs" ALTER COLUMN "runId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ALTER COLUMN "stepId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ALTER COLUMN "sessionId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ALTER COLUMN "previewId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "budget_reservations" ALTER COLUMN "entryId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "clientRequestId" uuid;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD COLUMN "clientGrantId" uuid;--> statement-breakpoint
ALTER TABLE "mcp_client_grants" ADD CONSTRAINT "mcp_client_grants_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_client_grants" ADD CONSTRAINT "mcp_client_grants_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_client_grants" ADD CONSTRAINT "client_channel_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_client_grants" ADD CONSTRAINT "client_profile_fk" FOREIGN KEY ("projectId","profileId","version") REFERENCES "public"."agent_profile_versions"("projectId","profileId","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_requests" ADD CONSTRAINT "mcp_request_grant_fk" FOREIGN KEY ("channelId","clientGrantId") REFERENCES "public"."mcp_client_grants"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_active_client" ON "mcp_client_grants" USING btree ("channelId","clientId","subject","profileId") WHERE "mcp_client_grants"."revokedAt" is null;--> statement-breakpoint
CREATE INDEX "mcp_client_grants_clientId_subject_index" ON "mcp_client_grants" USING btree ("clientId","subject");--> statement-breakpoint
CREATE INDEX "mcp_requests_clientGrantId_createdAt_index" ON "mcp_requests" USING btree ("clientGrantId","createdAt");--> statement-breakpoint
CREATE INDEX "mcp_requests_expiresAt_index" ON "mcp_requests" USING btree ("expiresAt");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "job_client_request_fk" FOREIGN KEY ("channelId","clientRequestId") REFERENCES "public"."mcp_requests"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_clientGrantId_mcp_client_grants_id_fk" FOREIGN KEY ("clientGrantId") REFERENCES "public"."mcp_client_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_clientRequestId_unique" UNIQUE("clientRequestId");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "job_origin" CHECK (("jobs"."clientRequestId" is null and "jobs"."runId" is not null and "jobs"."stepId" is not null and "jobs"."sessionId" is not null and "jobs"."previewId" is not null) or
     ("jobs"."clientRequestId" is not null and "jobs"."runId" is null and "jobs"."stepId" is null and "jobs"."sessionId" is null and "jobs"."previewId" is null and not "jobs"."publishToChannel"));--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "reservation_origin" CHECK (num_nonnulls("budget_reservations"."entryId","budget_reservations"."clientGrantId") = 1);