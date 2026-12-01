-- A transfer parked before parked_from existed gets the state it was
-- parked from, read from its last move to parked in the transitions
-- log. A person may later send it back only to that state. Written by
-- hand: Drizzle does not generate an update of data.
UPDATE "transfers" AS t
   SET "parked_from" = (
     SELECT st."from_state"
       FROM "state_transitions" AS st
      WHERE st."aggregate_type" = 'transfer'
        AND st."aggregate_id" = t."id"::text
        AND st."to_state" = 'parked'
      ORDER BY st."id" DESC
      LIMIT 1
   )
 WHERE t."state" = 'parked'
   AND t."parked_from" IS NULL;
