ALTER TABLE "price_versions" ADD COLUMN "cachedRate" numeric(12, 6) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_connections" ADD COLUMN "grantId" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD COLUMN "grantId" uuid;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD COLUMN "cachedTokens" integer;