CREATE TABLE "answer_reviews" (
	"jobId" uuid NOT NULL,
	"userId" text NOT NULL,
	"quality" integer NOT NULL,
	"evidence" text NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_reviews_jobId_userId_pk" PRIMARY KEY("jobId","userId"),
	CONSTRAINT "review_quality" CHECK ("answer_reviews"."quality" between 1 and 5),
	CONSTRAINT "review_evidence" CHECK ("answer_reviews"."evidence" in ('supported','partial','unsupported','none'))
);
--> statement-breakpoint
ALTER TABLE "answer_reviews" ADD CONSTRAINT "answer_reviews_jobId_jobs_id_fk" FOREIGN KEY ("jobId") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_reviews" ADD CONSTRAINT "answer_reviews_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;