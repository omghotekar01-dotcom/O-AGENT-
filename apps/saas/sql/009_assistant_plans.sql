-- Private durable plan envelopes. Actual execution stays in existing runs.
CREATE TABLE assistant_plans (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  issuer text NOT NULL,
  subject text NOT NULL,
  request_key char(64) NOT NULL,
  plan_hash char(64) NOT NULL,
  run_ids uuid[] NOT NULL CHECK (cardinality(run_ids) BETWEEN 2 AND 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,issuer,subject,request_key)
);
CREATE INDEX assistant_plans_recent ON assistant_plans(tenant_id,issuer,subject,created_at DESC);
ALTER TABLE assistant_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_scope ON assistant_plans FOR ALL
 USING (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
    AND issuer=current_setting('oagent.identity_issuer',true)
    AND subject=current_setting('oagent.identity_subject',true))
 WITH CHECK (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
    AND issuer=current_setting('oagent.identity_issuer',true)
    AND subject=current_setting('oagent.identity_subject',true));
