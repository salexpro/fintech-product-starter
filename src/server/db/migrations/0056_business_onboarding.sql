-- As drizzle-kit wrote it, but for the order: the foreign key goes last,
-- after the unique constraint on customers that it points at.
ALTER TABLE "customers" ADD COLUMN "kind" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "kyc_applications" ADD COLUMN "customer_kind" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_id_kind_unique" UNIQUE("id","kind");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_kind_check" CHECK ("customers"."kind" in ('person', 'business'));--> statement-breakpoint
ALTER TABLE "kyc_applications" ADD CONSTRAINT "kyc_applications_customer_kind_check" CHECK ("kyc_applications"."customer_kind" in ('person'));--> statement-breakpoint
ALTER TABLE "kyc_applications" ADD CONSTRAINT "kyc_applications_customer_kind_fk" FOREIGN KEY ("customer_id","customer_kind") REFERENCES "public"."customers"("id","kind") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "kyb_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"customer_kind" text DEFAULT 'business' NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"submissions" integer DEFAULT 0 NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"provider_reference" text,
	"requested_change" text,
	"decision_reason" text,
	"retry_allowed" boolean DEFAULT false NOT NULL,
	"purged_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kyb_applications_customer_kind_check" CHECK ("kyb_applications"."customer_kind" in ('business')),
	CONSTRAINT "kyb_applications_state_check" CHECK ("kyb_applications"."state" in ('draft', 'submitted', 'checking', 'in_review', 'needs_info', 'approved', 'rejected', 'expired')),
	CONSTRAINT "kyb_applications_purged_check" CHECK ("kyb_applications"."purged_at" is null or "kyb_applications"."state" in ('rejected', 'expired')),
	CONSTRAINT "kyb_applications_requested_change_check" CHECK ("kyb_applications"."requested_change" is null or "kyb_applications"."requested_change" in ('CHECK_COMPANY', 'CHECK_PEOPLE', 'CHECK_AUTHORITY')),
	CONSTRAINT "kyb_applications_decision_reason_check" CHECK ("kyb_applications"."decision_reason" is null or "kyb_applications"."decision_reason" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "kyb_applications_counts_check" CHECK ("kyb_applications"."submissions" >= 0 and "kyb_applications"."attempt" >= 0)
);
--> statement-breakpoint
CREATE TABLE "kyb_parties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"submission" integer NOT NULL,
	"name" text NOT NULL,
	"country" text NOT NULL,
	"share_bps" integer NOT NULL,
	"control" text,
	"is_director" boolean NOT NULL,
	"is_senior_manager" boolean NOT NULL,
	"is_applicant" boolean NOT NULL,
	"authority" text,
	"politically_exposed" boolean NOT NULL,
	"through_company" boolean NOT NULL,
	"outcome" text,
	"reason" text,
	CONSTRAINT "kyb_parties_country_check" CHECK ("kyb_parties"."country" in ('AU', 'BR', 'CA', 'DE', 'JP', 'PT', 'GB', 'US')),
	CONSTRAINT "kyb_parties_share_check" CHECK ("kyb_parties"."share_bps" between 0 and 10000),
	CONSTRAINT "kyb_parties_control_check" CHECK ("kyb_parties"."control" is null or "kyb_parties"."control" in ('voting_rights', 'appoints_board', 'other_means')),
	CONSTRAINT "kyb_parties_authority_check" CHECK (("kyb_parties"."is_applicant" and "kyb_parties"."authority" is not null and "kyb_parties"."authority" in ('director', 'employee', 'power_of_attorney')) or (not "kyb_parties"."is_applicant" and "kyb_parties"."authority" is null)),
	CONSTRAINT "kyb_parties_role_check" CHECK ("kyb_parties"."share_bps" > 0 or "kyb_parties"."control" is not null or "kyb_parties"."is_director" or "kyb_parties"."is_senior_manager" or "kyb_parties"."is_applicant"),
	CONSTRAINT "kyb_parties_outcome_check" CHECK ("kyb_parties"."outcome" is null or "kyb_parties"."outcome" in ('clear', 'refer', 'failed')),
	CONSTRAINT "kyb_parties_reason_check" CHECK ("kyb_parties"."reason" is null or "kyb_parties"."reason" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "kyb_sendings" (
	"application_id" uuid NOT NULL,
	"submission" integer NOT NULL,
	"legal_name" text,
	"legal_form" text,
	"registration_number" text,
	"country" text,
	"registered_address" text,
	"activity" text,
	"no_owner_reason" text,
	"threshold_bps" integer,
	"company_outcome" text,
	"company_reason" text,
	CONSTRAINT "kyb_sendings_application_id_submission_pk" PRIMARY KEY("application_id","submission"),
	CONSTRAINT "kyb_sendings_submission_check" CHECK ("kyb_sendings"."submission" >= 1),
	CONSTRAINT "kyb_sendings_company_check" CHECK (num_nulls("kyb_sendings"."legal_name", "kyb_sendings"."legal_form", "kyb_sendings"."registration_number", "kyb_sendings"."country", "kyb_sendings"."registered_address", "kyb_sendings"."activity") in (0, 6)),
	CONSTRAINT "kyb_sendings_sent_check" CHECK (("kyb_sendings"."threshold_bps" is null or "kyb_sendings"."legal_name" is not null) and ("kyb_sendings"."company_outcome" is null or "kyb_sendings"."threshold_bps" is not null)),
	CONSTRAINT "kyb_sendings_lists_check" CHECK (("kyb_sendings"."legal_form" is null or "kyb_sendings"."legal_form" in ('private_limited', 'corporation')) and ("kyb_sendings"."country" is null or "kyb_sendings"."country" in ('AU', 'BR', 'CA', 'DE', 'JP', 'PT', 'GB', 'US')) and ("kyb_sendings"."activity" is null or "kyb_sendings"."activity" in ('food_and_drink', 'transport', 'design_and_media', 'software')) and ("kyb_sendings"."no_owner_reason" is null or "kyb_sendings"."no_owner_reason" in ('spread_out', 'listed', 'not_found')) and ("kyb_sendings"."company_outcome" is null or "kyb_sendings"."company_outcome" in ('clear', 'refer', 'failed'))),
	CONSTRAINT "kyb_sendings_reason_check" CHECK ("kyb_sendings"."company_reason" is null or "kyb_sendings"."company_reason" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "kyb_sendings_threshold_check" CHECK ("kyb_sendings"."threshold_bps" is null or "kyb_sendings"."threshold_bps" between 1 and 2500)
);
--> statement-breakpoint
ALTER TABLE "demo_journeys" DROP CONSTRAINT "demo_journeys_record_type_check";--> statement-breakpoint
ALTER TABLE "mock_provider_records" DROP CONSTRAINT "mock_provider_records_kind_check";--> statement-breakpoint
ALTER TABLE "kyb_applications" ADD CONSTRAINT "kyb_applications_customer_kind_fk" FOREIGN KEY ("customer_id","customer_kind") REFERENCES "public"."customers"("id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyb_parties" ADD CONSTRAINT "kyb_parties_sending_fk" FOREIGN KEY ("application_id","submission") REFERENCES "public"."kyb_sendings"("application_id","submission") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyb_sendings" ADD CONSTRAINT "kyb_sendings_application_id_kyb_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."kyb_applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kyb_applications_one_open" ON "kyb_applications" USING btree ("customer_id") WHERE "kyb_applications"."state" in ('draft', 'submitted', 'checking', 'in_review', 'needs_info');--> statement-breakpoint
CREATE INDEX "kyb_applications_customer_idx" ON "kyb_applications" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "kyb_applications_due_idx" ON "kyb_applications" USING btree ("next_attempt_at") WHERE "kyb_applications"."next_attempt_at" is not null;--> statement-breakpoint
CREATE INDEX "kyb_applications_review_idx" ON "kyb_applications" USING btree ("updated_at") WHERE "kyb_applications"."state" = 'in_review';--> statement-breakpoint
CREATE UNIQUE INDEX "kyb_parties_one_applicant" ON "kyb_parties" USING btree ("application_id","submission") WHERE "kyb_parties"."is_applicant";--> statement-breakpoint
CREATE INDEX "kyb_parties_application_idx" ON "kyb_parties" USING btree ("application_id","submission");--> statement-breakpoint
ALTER TABLE "demo_journeys" ADD CONSTRAINT "demo_journeys_record_type_check" CHECK ("demo_journeys"."record_type" in ('transfer', 'order', 'conversion', 'kyc_application', 'kyb_application', 'api_key', 'webhook_endpoint'));--> statement-breakpoint
ALTER TABLE "mock_provider_records" ADD CONSTRAINT "mock_provider_records_kind_check" CHECK ("mock_provider_records"."kind" in ('kyc', 'kyb', 'screening', 'rails', 'custody', 'issuer', 'broker', 'marketData'));
--> statement-breakpoint
-- A business application carries a version that a reviewer's decision is
-- checked against (rowVersion() in src/server/db/schema/columns.ts, and
-- the trigger of 0018_row_version). Written by hand: Drizzle does not
-- model triggers.
SELECT attach_row_version('kyb_applications');
