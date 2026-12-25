CREATE TABLE "mcp_chat_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projectId" uuid NOT NULL,
	"channelId" uuid NOT NULL,
	"userId" text NOT NULL,
	"issuer" text NOT NULL,
	"resource" text NOT NULL,
	"clientId" text NOT NULL,
	"subject" text NOT NULL,
	"name" text NOT NULL,
	"after" integer NOT NULL,
	"dailyLimit" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"revokedAt" timestamp with time zone,
	CONSTRAINT "mcp_chat_links_channelId_id_unique" UNIQUE("channelId","id")
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "message_author_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "chatLinkId" uuid;--> statement-breakpoint
ALTER TABLE "mcp_chat_links" ADD CONSTRAINT "mcp_chat_links_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_chat_links" ADD CONSTRAINT "mcp_chat_links_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_chat_links" ADD CONSTRAINT "mcp_chat_links_projectId_channelId_channels_projectId_id_fk" FOREIGN KEY ("projectId","channelId") REFERENCES "public"."channels"("projectId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_chat_links_clientId_subject_index" ON "mcp_chat_links" USING btree ("clientId","subject");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_chat_name" ON "mcp_chat_links" USING btree ("channelId",lower("name")) WHERE "mcp_chat_links"."revokedAt" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_chat_actor" ON "mcp_chat_links" USING btree ("channelId","issuer","clientId","subject") WHERE "mcp_chat_links"."revokedAt" is null;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "message_chat_link_fk" FOREIGN KEY ("channelId","chatLinkId") REFERENCES "public"."mcp_chat_links"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_chatLinkId_clientMessageId_unique" UNIQUE("chatLinkId","clientMessageId");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "message_author_check" CHECK (
      ("messages"."origin" = 'human' and "messages"."chatLinkId" is null and "messages"."userId" is not null and "messages"."clientMessageId" is not null and "messages"."jobId" is null)
      or ("messages"."origin" = 'mcp' and "messages"."chatLinkId" is not null and "messages"."userId" is null and "messages"."clientMessageId" is not null and "messages"."jobId" is null)
      or ("messages"."origin" = 'agent' and "messages"."chatLinkId" is null and "messages"."userId" is null and "messages"."clientMessageId" is null and "messages"."jobId" is not null)
    );