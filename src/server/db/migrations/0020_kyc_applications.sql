CREATE TABLE "kyc_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"submissions" integer DEFAULT 0 NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"provider_reference" text,
	"check_url" text,
	"residence_country" text NOT NULL,
	"employment_status" text NOT NULL,
	"source_of_funds" text NOT NULL,
	"politically_exposed" boolean NOT NULL,
	"expected_activity" text,
	"requested_info" text,
	"outcome_reason" text,
	"retry_allowed" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kyc_applications_state_check" CHECK ("kyc_applications"."state" in ('draft', 'submitted', 'hosted_check', 'checking', 'needs_info', 'in_review', 'approved', 'rejected', 'expired')),
	CONSTRAINT "kyc_applications_residence_country_check" CHECK ("kyc_applications"."residence_country" in ('AU', 'BR', 'CA', 'DE', 'JP', 'PT', 'GB', 'US')),
	CONSTRAINT "kyc_applications_employment_status_check" CHECK ("kyc_applications"."employment_status" in ('employed', 'self_employed', 'student', 'retired', 'not_working')),
	CONSTRAINT "kyc_applications_source_of_funds_check" CHECK ("kyc_applications"."source_of_funds" in ('salary', 'savings', 'business_income', 'investments', 'gift_or_inheritance')),
	CONSTRAINT "kyc_applications_expected_activity_check" CHECK ("kyc_applications"."expected_activity" is null or "kyc_applications"."expected_activity" in ('under_1000', 'from_1000_to_10000', 'over_10000')),
	CONSTRAINT "kyc_applications_requested_info_check" CHECK ("kyc_applications"."requested_info" is null or "kyc_applications"."requested_info" in ('expected_activity')),
	CONSTRAINT "kyc_applications_outcome_reason_check" CHECK ("kyc_applications"."outcome_reason" is null or "kyc_applications"."outcome_reason" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "kyc_applications_counts_check" CHECK ("kyc_applications"."submissions" >= 0 and "kyc_applications"."attempt" >= 0)
);
--> statement-breakpoint
ALTER TABLE "kyc_applications" ADD CONSTRAINT "kyc_applications_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_applications_one_open" ON "kyc_applications" USING btree ("customer_id") WHERE "kyc_applications"."state" in ('draft', 'submitted', 'hosted_check', 'checking', 'needs_info', 'in_review');--> statement-breakpoint
CREATE INDEX "kyc_applications_customer_idx" ON "kyc_applications" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "kyc_applications_due_idx" ON "kyc_applications" USING btree ("next_attempt_at") WHERE "kyc_applications"."state" in ('hosted_check', 'checking');--> statement-breakpoint
CREATE INDEX "kyc_applications_review_idx" ON "kyc_applications" USING btree ("updated_at") WHERE "kyc_applications"."state" = 'in_review';--> statement-breakpoint
CREATE INDEX "kyc_applications_reference_idx" ON "kyc_applications" USING btree ("provider_reference") WHERE "kyc_applications"."provider_reference" is not null;