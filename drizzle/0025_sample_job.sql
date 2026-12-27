ALTER TABLE "candidate" ADD COLUMN "is_sample" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "is_sample" boolean DEFAULT false NOT NULL;