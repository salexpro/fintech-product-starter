-- Keys, endpoints and deliveries are acted on from the ops console, so
-- each carries a version the database bumps on every update
-- (rowVersion() in src/server/db/schema/columns.ts, and the trigger of
-- 0018_row_version). Written by hand: Drizzle does not model triggers.
SELECT attach_row_version('api_keys');--> statement-breakpoint
SELECT attach_row_version('webhook_endpoints');--> statement-breakpoint
SELECT attach_row_version('webhook_deliveries');
