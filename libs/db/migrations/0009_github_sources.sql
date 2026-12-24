CREATE TABLE "repository_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"checkedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"installationId" text NOT NULL,
	"repositoryId" text NOT NULL,
	"repository" text NOT NULL,
	"branch" text NOT NULL,
	"paths" text[] NOT NULL,
	"external" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"userId" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_bindings_channelId_repositoryId_branch_unique" UNIQUE("channelId","repositoryId","branch")
);
--> statement-breakpoint
ALTER TABLE "agent_previews" ADD COLUMN "github" jsonb;--> statement-breakpoint
ALTER TABLE "run_steps" ADD COLUMN "github" jsonb;--> statement-breakpoint
ALTER TABLE "repository_bindings" ADD CONSTRAINT "repository_bindings_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_bindings" ADD CONSTRAINT "repository_bindings_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_bindings" ADD CONSTRAINT "binding_channel_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;