-- Custom MCP servers (the mcp_servers module, src/mcp-servers/): doorways of a project with an address of their own,
-- chosen content, chosen tools and credentials that open nothing else.
--
-- mcp_servers: owner_id is the person whose access bounds the server; NULL (the account was deleted) stops it until
--   somebody takes it over. address is the last part of its URL and never changes. definition: JSON
--   (src/mcp-servers/model.ts).
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  address TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  enabled BIGINT NOT NULL DEFAULT 1,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  definition TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX mcp_servers_project ON mcp_servers(project_id);

-- Tokens of one server (tsm_…). access: "read" (never writes, whatever the server allows) or "server" (what the server
--   allows). created_by: whoever made it; their access bounds it too, and NULL stops it. allowed_ips: JSON, NULL = any.
CREATE TABLE mcp_server_tokens (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'read' CHECK (access IN ('read','server')),
  allowed_ips TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX mcp_server_tokens_server ON mcp_server_tokens(server_id);

-- Tool calls per server and day (UTC).
CREATE TABLE mcp_server_usage (
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  calls BIGINT NOT NULL DEFAULT 0,
  errors BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (server_id, day)
);
