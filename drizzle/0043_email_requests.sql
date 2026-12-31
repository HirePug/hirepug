CREATE TABLE "email_request" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"version" text NOT NULL,
	"queued" integer NOT NULL,
	"not_sent" uuid[] NOT NULL,
	"is_scheduled" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_request" ADD CONSTRAINT "email_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_request" ADD CONSTRAINT "email_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_request_organization_id_index" ON "email_request" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "email_request_user_id_index" ON "email_request" USING btree ("user_id");