CREATE TABLE "stage_automation" (
	"stage_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"send_as" uuid,
	"delay_minutes" integer NOT NULL,
	"active" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "automatic_stage_id" uuid;--> statement-breakpoint
ALTER TABLE "stage_automation" ADD CONSTRAINT "stage_automation_stage_id_stage_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."stage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_automation" ADD CONSTRAINT "stage_automation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stage_automation_organization_id_index" ON "stage_automation" USING btree ("organization_id");