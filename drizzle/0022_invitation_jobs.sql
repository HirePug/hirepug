ALTER TABLE "invitation" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "job_role" text;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE set null ON UPDATE no action;