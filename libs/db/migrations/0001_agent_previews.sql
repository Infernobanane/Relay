CREATE TABLE "agent_leads" (
	"projectId" uuid PRIMARY KEY NOT NULL,
	"profileId" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"userId" text NOT NULL,
	"sessionId" text NOT NULL,
	"entryId" uuid NOT NULL,
	"revision" integer NOT NULL,
	"profileId" uuid NOT NULL,
	"version" integer NOT NULL,
	"sourceIds" uuid[] NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_profiles_projectId_id_unique" UNIQUE("projectId","id"),
	CONSTRAINT "agent_profiles_projectId_name_unique" UNIQUE("projectId","name")
);
--> statement-breakpoint
CREATE TABLE "agent_profile_versions" (
	"projectId" uuid NOT NULL,
	"profileId" uuid NOT NULL,
	"version" integer NOT NULL,
	"connection" text NOT NULL,
	"model" text NOT NULL,
	"name" text NOT NULL,
	"instructions" text NOT NULL,
	"active" boolean NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_profile_versions_projectId_profileId_version_pk" PRIMARY KEY("projectId","profileId","version")
);
--> statement-breakpoint
CREATE TABLE "project_connections" (
	"projectId" uuid NOT NULL,
	"connection" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "project_connections_projectId_connection_pk" PRIMARY KEY("projectId","connection")
);
--> statement-breakpoint
CREATE TABLE "provider_connections" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_projectId_profileId_agent_profiles_projectId_id_fk" FOREIGN KEY ("projectId","profileId") REFERENCES "public"."agent_profiles"("projectId","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_sessionId_session_id_fk" FOREIGN KEY ("sessionId") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_projectId_channelId_channels_projectId_id_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_channelId_entryId_entries_channelId_id_fk" FOREIGN KEY ("channelId","entryId") REFERENCES "public"."entries"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_entryId_revision_entry_revisions_entryId_revision_fk" FOREIGN KEY ("entryId","revision") REFERENCES "public"."entry_revisions"("entryId","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_previews" ADD CONSTRAINT "agent_previews_projectId_profileId_version_agent_profile_versions_projectId_profileId_version_fk" FOREIGN KEY ("projectId","profileId","version") REFERENCES "public"."agent_profile_versions"("projectId","profileId","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profile_versions" ADD CONSTRAINT "agent_profile_versions_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profile_versions" ADD CONSTRAINT "agent_profile_versions_projectId_profileId_agent_profiles_projectId_id_fk" FOREIGN KEY ("projectId","profileId") REFERENCES "public"."agent_profiles"("projectId","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profile_versions" ADD CONSTRAINT "agent_profile_versions_projectId_connection_project_connections_projectId_connection_fk" FOREIGN KEY ("projectId","connection") REFERENCES "public"."project_connections"("projectId","connection") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_connections" ADD CONSTRAINT "project_connections_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_connections" ADD CONSTRAINT "project_connections_connection_provider_connections_key_fk" FOREIGN KEY ("connection") REFERENCES "public"."provider_connections"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_previews_expiresAt_index" ON "agent_previews" USING btree ("expiresAt");