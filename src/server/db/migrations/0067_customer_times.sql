-- Written by hand, before the index that Drizzle generated.
--
-- The list of customers pages by a cursor that keeps milliseconds, and
-- the database wrote these times with microseconds, as in migration 0048.
-- From now on the app writes them.
UPDATE "customers"
   SET "created_at" = date_trunc('milliseconds', "created_at")
 WHERE "created_at" <> date_trunc('milliseconds', "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_created_idx" ON "customers" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
