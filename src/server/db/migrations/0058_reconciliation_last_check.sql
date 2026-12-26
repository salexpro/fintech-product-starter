ALTER TABLE "recon_sources" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recon_sources" ADD COLUMN "checked_to" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recon_sources" ADD COLUMN "checked_journals_before" timestamp with time zone;