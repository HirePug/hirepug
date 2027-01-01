ALTER TABLE "candidate" ADD COLUMN "pronouns" text;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "birth_date" date;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "github_url" text;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "x_url" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "form_fields" jsonb DEFAULT '{"phone":"optional","pronouns":"hidden","birthDate":"hidden","address":"hidden","linkedinUrl":"optional","githubUrl":"hidden","xUrl":"hidden","websiteUrl":"hidden","resume":"required","coverLetter":"optional"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "job" DROP COLUMN "resume_field";--> statement-breakpoint
ALTER TABLE "job" DROP COLUMN "phone_field";--> statement-breakpoint
ALTER TABLE "job" DROP COLUMN "linkedin_field";--> statement-breakpoint
ALTER TABLE "job" DROP COLUMN "cover_letter_field";