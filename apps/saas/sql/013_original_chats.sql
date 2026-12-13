ALTER TABLE sdk_session_snapshots ADD COLUMN visible_messages jsonb NOT NULL DEFAULT '[]';
CREATE TABLE original_chats (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 issuer text NOT NULL, subject text NOT NULL,
 provider text NOT NULL, external_id text NOT NULL,
 project text NOT NULL, title text NOT NULL,
 modified_at timestamptz, synced_at timestamptz NOT NULL DEFAULT now(),
 messages jsonb NOT NULL,
 UNIQUE(tenant_id,issuer,subject,provider,external_id)
);
ALTER TABLE original_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE original_chats FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_scope ON original_chats FOR ALL
 USING (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
    AND issuer=current_setting('oagent.identity_issuer',true)
    AND subject=current_setting('oagent.identity_subject',true))
 WITH CHECK (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid
    AND issuer=current_setting('oagent.identity_issuer',true)
    AND subject=current_setting('oagent.identity_subject',true));
