-- An identity application carries a version that a reviewer's decision
-- is checked against (rowVersion() in src/server/db/schema/columns.ts).
-- The database bumps it on every update, through the trigger that
-- 0018_row_version defines. Written by hand: Drizzle does not model
-- triggers.
SELECT attach_row_version('kyc_applications');
