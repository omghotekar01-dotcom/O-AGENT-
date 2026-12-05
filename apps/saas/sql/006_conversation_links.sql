-- Explicit private conversation bookmarks; never provider credentials or scraped data.
CREATE TABLE conversation_links (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider varchar(24) NOT NULL CHECK (provider IN ('chatgpt','claude','gemini','grok','perplexity','deepseek','copilot','cursor')),
  title varchar(120) NOT NULL,
  project varchar(120) NOT NULL DEFAULT '',
  url varchar(400) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,provider,url)
);
CREATE INDEX conversation_links_recent ON conversation_links(tenant_id,created_at DESC);
ALTER TABLE conversation_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON conversation_links FOR ALL
  USING (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('oagent.tenant_id',true),'')::uuid);
