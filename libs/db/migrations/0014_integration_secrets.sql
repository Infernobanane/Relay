CREATE TABLE "integration_secrets" (
	"key" text PRIMARY KEY NOT NULL,
	"ciphertext" text NOT NULL,
	"expiresAt" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "integration_secrets_expiresAt_index" ON "integration_secrets" USING btree ("expiresAt");