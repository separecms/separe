Summary:
- Changed: the issues report reads only the documents that have issues, through an index (it read every document of the dataset: 10 ms at 50,000 documents, even with no issue).
- Changed: a database view with rollups finds each row's related documents once per dataset version, for its filter, order and columns, and later pages and requests reuse them.
- Changed: a published sitemap file is kept as its encoded bytes, as custom feeds are, instead of being encoded on every request.

### Changed

- **Issues report** (`GET /data/issues/<dataset>`, the issues the Studio marks in lists): the documents with errors and the documents with only stray-data warnings are two index lookups. One condition with an OR of both made SQLite and Postgres read the counts of every document. Migration `044_documents_warned.sql` (both engines) adds the partial index on documents with warnings; it is built once at the upgrade.
- **Rollups and correlated sub-queries:** a sub-query that compares with the document around it (`*[_type == "post" && author._ref == ^._id && …]`, a rollup per row of a view) keeps its matches for the dataset version, keyed by its condition and the outer values and parameters it reads. It applies only when the condition reads nothing but the document's own fields, those values and pure functions; a condition with `->`, a sub-query, `match`, `now()` or `$identity` is evaluated as before. The equality index such a filter uses is built on its first use, and the conjuncts the type list and the equality index answer are checked directly. Results are unchanged.
- **Sitemap files:** a file of a published sitemap is rendered once and kept as UTF-8 bytes; a file of 27,500 URLs is 4 MB, and encoding it was most of each request.
