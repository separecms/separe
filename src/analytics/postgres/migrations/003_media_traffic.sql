-- Requests of the media library's files per UTC day (src/analytics/media-store.ts).
CREATE TABLE file_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, file text COLLATE "C" NOT NULL, missing bigint NOT NULL,
  source text COLLATE "C" NOT NULL, n bigint NOT NULL, bytes bigint NOT NULL, downloads bigint NOT NULL, errors bigint NOT NULL, nm bigint NOT NULL, plays bigint NOT NULL,
  large bigint NOT NULL, large_bytes bigint NOT NULL, PRIMARY KEY (project, bucket, dataset, file, missing, source)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE file_origin_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, file text COLLATE "C" NOT NULL, missing bigint NOT NULL,
  origin text COLLATE "C" NOT NULL, n bigint NOT NULL, bytes bigint NOT NULL, downloads bigint NOT NULL, errors bigint NOT NULL, nm bigint NOT NULL, plays bigint NOT NULL,
  large bigint NOT NULL, large_bytes bigint NOT NULL, PRIMARY KEY (project, bucket, dataset, file, missing, origin)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE file_seen (
  project text COLLATE "C" NOT NULL, dataset text COLLATE "C" NOT NULL, file text COLLATE "C" NOT NULL, last bigint NOT NULL, PRIMARY KEY (project, dataset, file)
);
