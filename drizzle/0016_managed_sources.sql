ALTER TABLE "source" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source" ADD COLUMN "archived" boolean DEFAULT false NOT NULL;