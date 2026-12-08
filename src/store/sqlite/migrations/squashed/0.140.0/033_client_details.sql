-- Client details (TES-700, 2026-12-02): what the optional client_details module records about the client of a form
-- submission, an activity entry made in a request, a session or the last use of a token (src/client-details/).
-- Twin: src/store/postgres/migrations/033_client_details.sql.
--
-- One row per record: kind submission (ref "<dataset id>:<document id>"), activity (ref the event id), session (ref
-- the session's public id) or token (ref "api:<token id>" or "personal:<credential id>"). ip is never the full
-- address: a keyed hash or the address without its last IPv4 octet or last 80 IPv6 bits, as the settings say.
-- browser, os and device come from the user agent, country from a trusted proxy's geo header or SEPARE_GEOIP_DB,
-- screen ("<width>x<height>") from the website. expires_at: the retention job deletes the row after it; rows go with
-- their project, organization or account.
CREATE TABLE client_details (
  kind TEXT NOT NULL CHECK (kind IN ('submission','activity','session','token')),
  ref TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  ip TEXT,
  browser TEXT,
  os TEXT,
  device TEXT,
  country TEXT,
  screen TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (kind, ref)
);
CREATE INDEX client_details_expires ON client_details(expires_at);
CREATE INDEX client_details_project ON client_details(project_id);
CREATE INDEX client_details_user ON client_details(user_id);
