-- A conversion made before polling_since existed counts its polling age
-- from when it was placed, as it did until then. A conversion made from
-- now on gets it when the issuer takes it. Written by hand: Drizzle does
-- not generate an update of data.
UPDATE "conversions"
   SET "polling_since" = "created_at"
 WHERE "polling_since" IS NULL;
