-- The transitions log is append-only: a move that was recorded stays as
-- it was. forbid_update_delete() comes from the ledger_guards migration.
CREATE TRIGGER state_transitions_append_only
  BEFORE UPDATE OR DELETE ON state_transitions
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
