CREATE TABLE "desktop_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"userId" text NOT NULL,
	"tokenHash" text NOT NULL,
	"model" text,
	"inventory" jsonb NOT NULL,
	"enabled" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"after" integer NOT NULL,
	"turn" jsonb,
	"error" text,
	"seenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"revokedAt" timestamp with time zone,
	CONSTRAINT "desktop_links_tokenHash_unique" UNIQUE("tokenHash"),
	CONSTRAINT "desktop_links_channelId_id_unique" UNIQUE("channelId","id")
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "message_author_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "desktopId" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "desktopModel" text;--> statement-breakpoint
ALTER TABLE "desktop_links" ADD CONSTRAINT "desktop_links_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "desktop_links" ADD CONSTRAINT "desktop_links_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "desktop_links" ADD CONSTRAINT "desktop_links_projectId_channelId_channels_projectId_id_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "active_desktop" ON "desktop_links" USING btree ("channelId") WHERE "desktop_links"."revokedAt" is null;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channelId_desktopId_desktop_links_channelId_id_fk" FOREIGN KEY ("channelId","desktopId") REFERENCES "public"."desktop_links"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_desktopId_clientMessageId_unique" UNIQUE("desktopId","clientMessageId");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "message_author_check" CHECK (
      ("messages"."origin"='desktop' and "messages"."desktopId" is not null and "messages"."desktopModel" is not null and "messages"."chatLinkId" is null and "messages"."userId" is null and "messages"."clientMessageId" is not null and "messages"."jobId" is null)
      or ("messages"."desktopId" is null and "messages"."desktopModel" is null and (
      ("messages"."origin" = 'human' and "messages"."chatLinkId" is null and "messages"."userId" is not null and "messages"."clientMessageId" is not null and "messages"."jobId" is null)
      or ("messages"."origin" = 'mcp' and "messages"."chatLinkId" is not null and "messages"."userId" is null and "messages"."clientMessageId" is not null and "messages"."jobId" is null)
      or ("messages"."origin" = 'agent' and "messages"."chatLinkId" is null and "messages"."userId" is null and "messages"."clientMessageId" is null and "messages"."jobId" is not null)))
    );