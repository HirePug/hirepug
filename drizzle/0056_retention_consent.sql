DROP VIEW "public"."live_candidate";--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "retention_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "retention_days_with_consent" integer;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "retention_days_without_consent" integer;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "retention_consent_text" text DEFAULT 'Keep my details for future openings' NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "retention_consent_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" DROP COLUMN "candidate_retention_days";--> statement-breakpoint
CREATE VIEW "public"."live_candidate" AS (select "id", "organization_id", "full_name", "email", "phone", "pronouns", "birth_date", "location", "address", "linkedin_url", "github_url", "x_url", "website_url", "retention_consent_at", "is_sample", "pooled_at", "pooled_by", "deleted_at", "deleted_by", "restored_at", "created_at", "updated_at" from "candidate" where "candidate"."deleted_at" is null);