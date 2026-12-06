-- Owner-authored memory; no automatic capture of provider chats or secrets.
CREATE TABLE assistant_memory (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  issuer text NOT NULL,
  subject text NOT NULL,
  note varchar(500) NOT NULL CHECK (length(trim(note)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,issuer,subject,note)
);
CREATE INDEX assistant_memory_recent ON assistant_memory(tenant_id,issuer,subject,created_at DESC);
ALTER TABLE assistant_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_memory FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_scope ON assistant_memory FOR ALL
  USING (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
    AND issuer=current_setting('oagent.identity_issuer',true)
    AND subject=current_setting('oagent.identity_subject',true))
  WITH CHECK (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
    AND issuer=current_setting('oagent.identity_issuer',true)
    AND subject=current_setting('oagent.identity_subject',true));
