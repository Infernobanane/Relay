CREATE TABLE "billing_controls" (
	"book" text PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "budget_periods" (
	"book" text NOT NULL,
	"month" text NOT NULL,
	"scope" text NOT NULL,
	"limit" numeric(32, 12),
	"perCall" numeric(32, 12),
	"spent" numeric(32, 12) DEFAULT '0' NOT NULL,
	"reserved" numeric(32, 12) DEFAULT '0' NOT NULL,
	CONSTRAINT "budget_periods_book_month_scope_pk" PRIMARY KEY("book","month","scope"),
	CONSTRAINT "nonnegative_budgets" CHECK ("budget_periods"."spent" >= 0 and "budget_periods"."reserved" >= 0 and "budget_periods"."limit" >= 0 and "budget_periods"."perCall" >= 0)
);
--> statement-breakpoint
CREATE TABLE "price_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"source" text NOT NULL,
	"inputRate" numeric(12, 6) NOT NULL,
	"outputRate" numeric(12, 6) NOT NULL,
	"maxOutput" integer NOT NULL,
	"keyVersion" text NOT NULL,
	"validFrom" timestamp with time zone DEFAULT now() NOT NULL,
	"validUntil" timestamp with time zone,
	"retiredAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "budget_reservations" (
	"jobId" uuid PRIMARY KEY NOT NULL,
	"priceId" uuid NOT NULL,
	"projectId" uuid NOT NULL,
	"entryId" uuid NOT NULL,
	"book" text NOT NULL,
	"month" text NOT NULL,
	"state" text NOT NULL,
	"maximum" numeric(32, 12) NOT NULL,
	"maxInput" integer NOT NULL,
	"actual" numeric(32, 12),
	"inputTokens" integer,
	"outputTokens" integer,
	"providerId" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"jobId" uuid NOT NULL,
	"kind" text NOT NULL,
	"eventKey" text NOT NULL,
	"amount" numeric(32, 12) NOT NULL,
	"actorId" text,
	"reason" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_events_jobId_eventKey_unique" UNIQUE("jobId","eventKey")
);
--> statement-breakpoint
ALTER TABLE "agent_previews" ADD COLUMN "quote" jsonb;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_jobId_jobs_id_fk" FOREIGN KEY ("jobId") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_priceId_price_versions_id_fk" FOREIGN KEY ("priceId") REFERENCES "public"."price_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_projectId_projects_id_fk" FOREIGN KEY ("projectId") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_entryId_entries_id_fk" FOREIGN KEY ("entryId") REFERENCES "public"."entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_jobId_budget_reservations_jobId_fk" FOREIGN KEY ("jobId") REFERENCES "public"."budget_reservations"("jobId") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_actorId_user_id_fk" FOREIGN KEY ("actorId") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_versions_book_validFrom_index" ON "price_versions" USING btree ("book","validFrom");--> statement-breakpoint
CREATE INDEX "budget_reservations_book_month_projectId_index" ON "budget_reservations" USING btree ("book","month","projectId");--> statement-breakpoint
CREATE INDEX "budget_reservations_entryId_index" ON "budget_reservations" USING btree ("entryId");
--> statement-breakpoint
INSERT INTO "billing_controls" ("book") VALUES ('simulation'), ('live');
--> statement-breakpoint
INSERT INTO "price_versions" ("book","provider","model","source","inputRate","outputRate","maxOutput","keyVersion")
VALUES ('simulation','simulation','relay-test-v1','Lokaler Testtarif',0,0,2000,'local');
