CREATE TABLE cloud_ai (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  issuer text NOT NULL, subject text NOT NULL,
  secrets jsonb NOT NULL DEFAULT '{}',
  quota_day date, attempts integer NOT NULL DEFAULT 0,
  last_attempt timestamptz, lease uuid, lease_until timestamptz
);
ALTER TABLE cloud_ai ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_ai FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON cloud_ai FOR ALL USING (
  tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
  AND issuer=current_setting('oagent.identity_issuer',true)
  AND subject=current_setting('oagent.identity_subject',true)
);
