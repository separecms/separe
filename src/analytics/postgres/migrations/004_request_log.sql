-- What the request log takes, kept with every write and delete of the log, so its size limit and its retention need no
-- scan: the rows and bytes of each project on each UTC day (`day` is the partition, epoch seconds), and the time (ms) of
-- the newest request of a project that the size limit removed.
CREATE TABLE request_days (day bigint NOT NULL, project text COLLATE "C" NOT NULL, rows bigint NOT NULL, bytes bigint NOT NULL, PRIMARY KEY (day, project))
  WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE request_log (project text COLLATE "C" PRIMARY KEY, cut bigint NOT NULL);
