-- TES-983: requests of the media library's files per UTC day (src/analytics/media-store.ts). `file` is the content hash
-- of a file a dataset holds, "(other)" for what is above the daily cap, or, with `missing` = 1, the last part of an
-- address no dataset holds ("images/<name>"). No address of a visitor, no user agent.
CREATE TABLE IF NOT EXISTS file_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, file TEXT NOT NULL, missing INTEGER NOT NULL, source TEXT NOT NULL,
  n INTEGER NOT NULL, bytes INTEGER NOT NULL, downloads INTEGER NOT NULL, errors INTEGER NOT NULL, nm INTEGER NOT NULL, plays INTEGER NOT NULL, large INTEGER NOT NULL, large_bytes INTEGER NOT NULL,
  PRIMARY KEY (project, bucket, dataset, file, missing, source)) WITHOUT ROWID;

-- The websites (origins) that asked for a file: requests with the source "website" only.
CREATE TABLE IF NOT EXISTS file_origin_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, file TEXT NOT NULL, missing INTEGER NOT NULL, origin TEXT NOT NULL,
  n INTEGER NOT NULL, bytes INTEGER NOT NULL, downloads INTEGER NOT NULL, errors INTEGER NOT NULL, nm INTEGER NOT NULL, plays INTEGER NOT NULL, large INTEGER NOT NULL, large_bytes INTEGER NOT NULL,
  PRIMARY KEY (project, bucket, dataset, file, missing, origin)) WITHOUT ROWID;

-- The last day a file was served to anyone but the Studio: one row per file, outside the daily cap, so "no request in
-- 90 days" is never said of a file that only fell under the cap.
CREATE TABLE IF NOT EXISTS file_seen (project TEXT NOT NULL, dataset TEXT NOT NULL, file TEXT NOT NULL, last INTEGER NOT NULL,
  PRIMARY KEY (project, dataset, file)) WITHOUT ROWID;
