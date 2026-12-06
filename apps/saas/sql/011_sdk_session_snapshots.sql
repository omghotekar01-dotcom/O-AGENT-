-- Explicitly enabled SDK discovery on an enrolled, signed worker.
CREATE TABLE sdk_session_snapshots (
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 kind varchar(40) NOT NULL CHECK (kind IN ('claude_agent_turn','copilot_sdk_turn')),
 session_id varchar(120) NOT NULL,
 cwd varchar(600) NOT NULL,
 title varchar(160) NOT NULL,
 modified_at timestamptz,
 synced_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,device_id,kind,session_id)
);
ALTER TABLE sdk_session_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE sdk_session_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON sdk_session_snapshots FOR ALL
 USING (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid);
