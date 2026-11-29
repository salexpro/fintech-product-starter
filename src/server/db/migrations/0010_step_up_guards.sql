-- A step-up grant is proof that a person verified at one moment, for one
-- scope. Nothing about it may change afterwards, except that a
-- single-use grant is marked consumed, once. Without this guard a bug
-- could extend a grant, move it to another scope or user, or bring a
-- spent one back.
CREATE FUNCTION step_up_grants_assert_consume_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'step-up grant % is already consumed', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.consumed_at IS NULL
     OR (to_jsonb(NEW) - 'consumed_at') <> (to_jsonb(OLD) - 'consumed_at') THEN
    RAISE EXCEPTION 'step-up grant % can only be marked consumed', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER step_up_grants_consume_only
  BEFORE UPDATE ON step_up_grants
  FOR EACH ROW EXECUTE FUNCTION step_up_grants_assert_consume_only();
