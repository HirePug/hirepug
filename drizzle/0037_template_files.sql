CREATE TABLE "email_template_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"template_id" uuid,
	"file_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_template_file" ADD CONSTRAINT "email_template_file_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_file" ADD CONSTRAINT "email_template_file_template_id_email_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."email_template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_template_file" ADD CONSTRAINT "email_template_file_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_template_file_organization_id_index" ON "email_template_file" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "email_template_file_template_id_index" ON "email_template_file" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "email_template_file_file_id_index" ON "email_template_file" USING btree ("file_id");