-- An order and a conversion each carry a version, so a write can say
-- which copy it was decided on (rowVersion() in
-- src/server/db/schema/columns.ts). The database bumps it on every
-- update, through the trigger that 0018_row_version defines. Written
-- by hand: Drizzle does not model triggers.
SELECT attach_row_version('orders');
--> statement-breakpoint
SELECT attach_row_version('conversions');
