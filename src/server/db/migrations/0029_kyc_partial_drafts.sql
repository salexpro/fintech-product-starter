ALTER TABLE "kyc_applications" ALTER COLUMN "residence_country" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kyc_applications" ALTER COLUMN "employment_status" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kyc_applications" ALTER COLUMN "source_of_funds" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kyc_applications" ALTER COLUMN "politically_exposed" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kyc_applications" ADD CONSTRAINT "kyc_applications_sent_answers_check" CHECK ("kyc_applications"."state" = 'draft' or ("kyc_applications"."residence_country" is not null and "kyc_applications"."employment_status" is not null and "kyc_applications"."source_of_funds" is not null and "kyc_applications"."politically_exposed" is not null));