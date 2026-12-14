Summary:
- Changed: a search of a word that most documents contain takes about half the time on both engines, and a repeated search answers from the query cache until the dataset changes (TES-738).
- Breaking: search totals for a token or a session stop at 10,000 matches, as far as pages reach, with `capped: true` beyond.

### Upgrade notes

- A website or script that shows search totals: show `total` as "10,000+" when the answer has `capped: true`, as anonymous totals ("1000+") already need. Pages still reach the first 10,000 matches; nothing else changes.

### Changed

- **Search of common words** (TES-738). One search of a word that almost every post has, at 50,000 documents, in process with the query cache off: 105 ms → 55 ms on SQLite, 360 ms → 225 ms on Postgres. With 16 searches at a time over HTTP (`npm run bench -- --only search`), a repeated search answers from the cache: about 2,400 a second on SQLite and 75 to 230 on Postgres, against 5 to 10 and 2 to 3 before. Measured back to back on a busy machine: compare the ratios, not the figures. What changed:
  - SQLite ranks only the best rows it keeps (bm25 as a column under SQLite's bounded sort, instead of FTS5 sorting every match), and counts and facets read the matches as they stream, so a capped count stops early.
  - Postgres matches each text search configuration in a branch of its own (the heap scan tested the whole condition again on every row, reading each row's tsvector), and ranks each match before grouping them by document (the tsvectors went through the sort and spilled to disk).
  - What a search found (the page of hits, the total) is kept in the query cache until the dataset changes, keyed by the words, the filters with the caller's access, the page, the schema and the index generation. Highlights, projections and the read check of each hit still run on every request. Not with a `filter`, and not while the index is being updated ([Search matches](docs/self-hosting/performance-and-caching.md#search-matches)).
- **Totals with a token or a session stop at 10,000** (`capped: true`), as far as pages reach. Anonymous totals still stop at 1,000. Facet counts are unchanged.
