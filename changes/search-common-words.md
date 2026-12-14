Summary:
- Changed: searching a word that most documents contain is several times faster on both engines, and a repeated search reuses what it found until the dataset changes (TES-738).
- Breaking: search totals for a token or a session stop at 10,000 matches, as far as pages reach, with `capped: true` beyond.

### Upgrade notes

- A website or script that shows search totals: show `total` as "10,000+" when the answer has `capped: true`, as anonymous totals ("1000+") already need. Pages still reach the first 10,000 matches; nothing else changes.

### Changed

- **Search of common words** (TES-738). Measured with 16 searches at a time of words that almost every post has (`npm run bench -- --only search`):
  - SQLite ranks only the best rows it keeps (bm25 as a column under SQLite's bounded sort, instead of FTS5 sorting every match), and counts and facets read the matches as they stream, so a capped count stops early.
  - Postgres matches each text search configuration in a branch of its own. The heap scan no longer tests the whole condition again on every row, which read each row's tsvector out of TOAST.
  - What a search found (the page of hits, the total) is kept in the query cache until the dataset changes, keyed by the words, the filters with the caller's access, the page, the schema and the index generation. Highlights, projections and the read check of each hit still run on every request. Not with a `filter`, and not while the index is being updated ([Search matches](docs/self-hosting/performance-and-caching.md#search-matches)).
- **Totals with a token or a session stop at 10,000** (`capped: true`), as far as pages reach. Anonymous totals still stop at 1,000. Facet counts are unchanged.
