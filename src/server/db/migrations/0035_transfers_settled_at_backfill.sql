-- A transfer that settled before settled_at existed gets the time it
-- settled: completed_at for one that is still settled, and otherwise
-- the time of its first move to settled in the transitions log. It is
-- kept after a return, so a deposit the bank took back after it
-- arrived is told so. Written by hand: Drizzle does not generate an
-- update of data.
UPDATE "transfers" AS t
   SET "settled_at" = CASE
     WHEN t."state" = 'settled' THEN t."completed_at"
     ELSE (
       SELECT st."created_at"
         FROM "state_transitions" AS st
        WHERE st."aggregate_type" = 'transfer'
          AND st."aggregate_id" = t."id"::text
          AND st."to_state" = 'settled'
        ORDER BY st."id"
        LIMIT 1
     )
   END
 WHERE t."settled_at" IS NULL;
