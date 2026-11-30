-- An attempt is counted when its handler run starts, not when the event
-- is claimed. started_at tells the two apart: null while a claimed event
-- waits for its turn, set once its handler has started.
-- Claims made before this migration have no started_at, so the reclaim
-- treats them as never started and gives them back. The old claim had
-- already counted their attempt, and the next run counts one more. An
-- event that was in flight at its last attempt during the deploy can
-- therefore get one run more than the maximum. No row is filled in:
-- an old worker still running would trip the check when it finished.
ALTER TABLE "outbox_events" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_started_check" CHECK ("outbox_events"."started_at" is null or "outbox_events"."status" = 'processing');
