ALTER TABLE "organization" ADD COLUMN "embed_open" text DEFAULT 'widget' NOT NULL;--> statement-breakpoint
-- Placeholders are now written as [first name] instead of {{candidate_first_name}}.
UPDATE "email_template" SET
	"subject" = regexp_replace(regexp_replace(regexp_replace("subject", '\{\{\s*candidate_first_name\s*\}\}', '[first name]', 'g'), '\{\{\s*job_title\s*\}\}', '[job title]', 'g'), '\{\{\s*company_name\s*\}\}', '[company]', 'g'),
	"body" = regexp_replace(regexp_replace(regexp_replace("body", '\{\{\s*candidate_first_name\s*\}\}', '[first name]', 'g'), '\{\{\s*job_title\s*\}\}', '[job title]', 'g'), '\{\{\s*company_name\s*\}\}', '[company]', 'g');
