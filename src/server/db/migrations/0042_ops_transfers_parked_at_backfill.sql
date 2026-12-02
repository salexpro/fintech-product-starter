-- A transfer parked before parked_at existed gets the time of its latest
-- move to parked in the transitions log. One that was parked and moved
-- on keeps that time too, as one parked from now on does. A parked row
-- with no such move, which the moves never write, gets the time its row
-- last changed, so the next migration can require one. Written by hand:
-- Drizzle does not generate an update of data.
UPDATE "transfers" AS t
   SET "parked_at" = COALESCE(
     (
       SELECT max(st."created_at")
         FROM "state_transitions" AS st
        WHERE st."aggregate_type" = 'transfer'
          AND st."aggregate_id" = t."id"::text
          AND st."to_state" = 'parked'
     ),
     CASE WHEN t."state" = 'parked' THEN t."updated_at" END
   )
 WHERE t."parked_at" IS NULL;
