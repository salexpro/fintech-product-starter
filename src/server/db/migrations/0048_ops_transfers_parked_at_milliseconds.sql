-- The backfill of parked_at (0042) copied times from the transitions
-- log, which the database writes with microseconds. The parked queue
-- pages by a cursor that keeps milliseconds, as every time the app
-- writes does, so a row whose time had microseconds was listed again at
-- the top of the next page. This cuts those times to the millisecond.
-- Only rows the backfill filled are touched: a park from now on gets
-- its time from the app. Written by hand: Drizzle does not generate an
-- update of data.
UPDATE "transfers"
   SET "parked_at" = date_trunc('milliseconds', "parked_at")
 WHERE "parked_at" <> date_trunc('milliseconds', "parked_at");
