ALTER TABLE "note" ADD COLUMN "is_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "emailed_ids" uuid[] DEFAULT '{}' NOT NULL;