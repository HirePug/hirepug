DROP INDEX "candidate_organization_id_email_index";--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "candidate_organization_id_deleted_at_index" ON "candidate" USING btree ("organization_id","deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_organization_id_email_index" ON "candidate" USING btree ("organization_id",lower("email")) WHERE "candidate"."deleted_at" is null;--> statement-breakpoint
CREATE VIEW "public"."live_application" AS (select "id", "organization_id", "job_id", "candidate_id", "stage_id", "status", "rejected_reason_id", "rejected_details", "origin", "source_id", "resume_file_id", "cover_letter", "consent_given_at", "reply_token", "applied_at", "deleted_at", "created_at", "updated_at" from "application" where "application"."deleted_at" is null);--> statement-breakpoint
CREATE VIEW "public"."live_candidate" AS (select "id", "organization_id", "full_name", "email", "phone", "pronouns", "birth_date", "location", "address", "linkedin_url", "github_url", "x_url", "website_url", "is_sample", "pooled_at", "pooled_by", "deleted_at", "deleted_by", "restored_at", "created_at", "updated_at" from "candidate" where "candidate"."deleted_at" is null);