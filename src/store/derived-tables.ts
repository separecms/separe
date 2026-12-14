// TES-432: tables derived from the content inside the database: the search index (search_docs, search_terms,
// search_state; on SQLite also the FTS5 tables search_fts and search_grams with their shadow tables). They are never
// copied between engines (`separe instance move`, server backups of Postgres): the two engines keep the index in
// different shapes, and the target rebuilds it from the documents before its first search.
export const isDerivedTable = (table: string): boolean => /^search_/.test(table) // TES-763: search_passages and search_files too
