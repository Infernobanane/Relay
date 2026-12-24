CREATE TABLE "mcp_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" text NOT NULL,
	"name" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_servers_fingerprint_unique" UNIQUE("fingerprint")
);
--> statement-breakpoint
CREATE TABLE "tool_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channelId" uuid NOT NULL,
	"grantId" uuid NOT NULL,
	"userId" text NOT NULL,
	"sessionId" text NOT NULL,
	"requestId" uuid NOT NULL,
	"entryId" uuid NOT NULL,
	"revision" integer NOT NULL,
	"topic" text NOT NULL,
	"state" text NOT NULL,
	"durationMs" integer,
	"sourceRevision" text,
	"body" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone,
	CONSTRAINT "tool_calls_userId_requestId_unique" UNIQUE("userId","requestId")
);
--> statement-breakpoint
CREATE TABLE "tool_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"serverId" uuid NOT NULL,
	"profileId" uuid NOT NULL,
	"version" integer NOT NULL,
	"tool" text NOT NULL,
	"schemaVersion" integer NOT NULL,
	"external" boolean DEFAULT false NOT NULL,
	"dailyLimit" integer NOT NULL,
	"timeoutMs" integer NOT NULL,
	"userId" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"revokedAt" timestamp with time zone,
	CONSTRAINT "tool_grants_channelId_id_unique" UNIQUE("channelId","id")
);
--> statement-breakpoint
ALTER TABLE "agent_previews" ADD COLUMN "mcpCallId" uuid;--> statement-breakpoint
ALTER TABLE "run_steps" ADD COLUMN "mcpCallId" uuid;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "tool_calls_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "tool_grant_fk" FOREIGN KEY ("channelId","grantId") REFERENCES "public"."tool_grants"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "tool_entry_fk" FOREIGN KEY ("channelId","entryId") REFERENCES "public"."entries"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_grants" ADD CONSTRAINT "tool_grants_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_grants" ADD CONSTRAINT "tool_grants_serverId_mcp_servers_id_fk" FOREIGN KEY ("serverId") REFERENCES "public"."mcp_servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_grants" ADD CONSTRAINT "tool_grants_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_grants" ADD CONSTRAINT "tool_channel_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_grants" ADD CONSTRAINT "tool_profile_fk" FOREIGN KEY ("projectId","profileId","version") REFERENCES "public"."agent_profile_versions"("projectId","profileId","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_calls_channelId_createdAt_index" ON "tool_calls" USING btree ("channelId","createdAt");--> statement-breakpoint
CREATE INDEX "tool_calls_expiresAt_index" ON "tool_calls" USING btree ("expiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_active_profile" ON "tool_grants" USING btree ("channelId","profileId") WHERE "tool_grants"."revokedAt" is null;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_mcpCallId_tool_calls_id_fk" FOREIGN KEY ("mcpCallId") REFERENCES "public"."tool_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_mcpCallId_tool_calls_id_fk" FOREIGN KEY ("mcpCallId") REFERENCES "public"."tool_calls"("id") ON DELETE no action ON UPDATE no action;