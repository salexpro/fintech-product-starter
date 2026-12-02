ALTER TABLE "transfers" ADD COLUMN "parked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "transfers_parked_idx" ON "transfers" USING btree ("state","parked_at","id");