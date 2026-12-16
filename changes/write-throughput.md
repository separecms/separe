Summary:
- Writes keep their speed on a server that has served reads: 16 concurrent writers create about 35 % more drafts a second than before, and as many as one writer.

### Fixed
- **Write throughput after reads.** Once a read had built the dataset's lists by type (the Studio's lists, counts, untyped queries), every write copied the list of all drafts to keep the per-type counts, so each write cost more as drafts accumulated, and concurrent writers, which ran after the single-writer scenario had added thousands of drafts, fell behind one writer. The counts now move with each change. On the 10,000-document SQLite benchmark after the read scenarios (median of three): one writer 860 drafts a second instead of 740, 16 concurrent writers 865 instead of 630, MCP `create_document` 505 instead of 395. On Postgres, 16 concurrent writers create 230 to 265 drafts a second instead of 155 to 165.

### Changed
- **Search index writes on SQLite** reuse their prepared statements instead of compiling four to five statements on every write (about 3 % of a write's CPU time).
- **Passages.** A new document without text has no passages to replace, and its write opens no transaction for them (one database round trip less on Postgres).
