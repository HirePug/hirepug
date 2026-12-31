CREATE TABLE "page_section" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"job_id" uuid,
	"type" text NOT NULL,
	"position" integer NOT NULL,
	"enabled" boolean NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_section_organizationId_jobId_type_unique" UNIQUE NULLS NOT DISTINCT("organization_id","job_id","type")
);
--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "has_own_sections" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "page_section" ADD CONSTRAINT "page_section_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_section" ADD CONSTRAINT "page_section_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_section_job_id_index" ON "page_section" USING btree ("job_id");