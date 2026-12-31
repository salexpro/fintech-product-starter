ALTER TABLE "kyc_applications" ADD COLUMN "declared_exposed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Written by hand: what was answered before this column was there.
UPDATE "kyc_applications" SET "declared_exposed" = true WHERE "politically_exposed" AND "submissions" > 0;
