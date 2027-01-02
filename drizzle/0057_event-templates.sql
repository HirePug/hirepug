CREATE TABLE "event_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"duration_minutes" integer DEFAULT 60 NOT NULL,
	"location_type" text DEFAULT 'video' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"include_candidate" boolean DEFAULT true NOT NULL,
	"position" integer NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "location_type" text DEFAULT 'video' NOT NULL;--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "instructions" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "include_candidate" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "event_templates_added" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stage" ADD COLUMN "event_template_id" uuid;--> statement-breakpoint
ALTER TABLE "event_template" ADD CONSTRAINT "event_template_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_template_organization_id_name_index" ON "event_template" USING btree ("organization_id",lower("name"));--> statement-breakpoint
ALTER TABLE "stage" ADD CONSTRAINT "stage_event_template_id_event_template_id_fk" FOREIGN KEY ("event_template_id") REFERENCES "public"."event_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stage_event_template_id_index" ON "stage" USING btree ("event_template_id");