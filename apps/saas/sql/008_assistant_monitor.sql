-- Tenant owner opt-in to generic failure alerts, using existing browser push.
CREATE TABLE assistant_monitor (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  failure_alerts boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE assistant_monitor ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_monitor FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON assistant_monitor FOR ALL
  USING (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid);
