-- A predecessor gates execution only. No provider output is forwarded.
ALTER TABLE runs ADD COLUMN predecessor_id uuid REFERENCES runs(id),
  ADD CONSTRAINT distinct_predecessor CHECK (predecessor_id <> id);
CREATE INDEX runs_predecessor ON runs(tenant_id,predecessor_id)
  WHERE predecessor_id IS NOT NULL;

-- Run as the caller under existing tenant RLS. Chains are at most three
-- steps long. A failed prerequisite also stops its pending descendants.
CREATE FUNCTION cancel_blocked_steps() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH blocked AS (
    UPDATE runs SET status='cancelled',updated_at=now(),error='Prerequisite did not complete'
    WHERE tenant_id=NEW.tenant_id AND predecessor_id=NEW.id
      AND status IN ('queued','waiting_for_approval') RETURNING id
  )
  UPDATE approvals SET status='denied',decided_at=now(),decided_by='plan_dependency'
    WHERE tenant_id=NEW.tenant_id AND status='pending' AND run_id IN (SELECT id FROM blocked);
  RETURN NEW;
END;
$$;
CREATE TRIGGER stop_blocked_steps AFTER UPDATE OF status ON runs
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('failed','denied','cancelled'))
  EXECUTE FUNCTION cancel_blocked_steps();
