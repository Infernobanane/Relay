ALTER TABLE "messages" ALTER COLUMN "userId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "clientMessageId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "publishToChannel" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "origin" text DEFAULT 'human' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "jobId" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_channelId_id_unique" UNIQUE("channelId","id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "message_job_channel_fk" FOREIGN KEY ("channelId","jobId") REFERENCES "public"."jobs"("channelId","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_jobId_unique" UNIQUE("jobId");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "message_author_check" CHECK (
      ("messages"."origin" = 'human' and "messages"."userId" is not null and "messages"."clientMessageId" is not null and "messages"."jobId" is null)
      or ("messages"."origin" = 'agent' and "messages"."userId" is null and "messages"."clientMessageId" is null and "messages"."jobId" is not null)
    );
