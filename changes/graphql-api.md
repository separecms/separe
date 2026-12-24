Module: graphql

Summary:
- GraphQL: a read-only GraphQL API for each dataset, made from the content model, with a GraphQL mode in the query screen and `separe graphql schema`. An optional module, off by default.

### Added
- **GraphQL API** (module `graphql`, off by default). Each dataset answers GraphQL at `/p/<project>/v1/data/graphql/<dataset>`, with POST or GET. There is nothing to write or deploy: the schema follows the content model.
  - **Queries:** one document by id or slug, a list with `where`, `orderBy`, `limit` and `offset`, and a count per document type. References, page builders (unions), images with size and crop, rich text as JSON, languages with fallbacks and sites.
  - **Access** is that of the query API: the same tokens, perspectives, rate limits, cache and CDN purge. The schema is made for the caller, so types and fields it may not read are neither in introspection nor in an error message.
  - **Limits** are checked before anything is read: size, depth, fields, aliases, items per list and a cost. An operation runs as one query, however many references it follows.
  - **Names that collide** are left out of the schema and reported, never guessed.
- **Query screen:** a **GraphQL** mode with a first query of the project, a list of the queries, the schema with search, variables and a link to share.
- **`separe graphql schema`** writes the schema for an editor or a code generator; `GET …/data/graphql/<dataset>/schema` returns it over HTTP.
- Error codes `graphql_syntax_error`, `graphql_invalid_query`, `graphql_invalid_variables`, `graphql_invalid_argument`, `graphql_read_only`, `graphql_too_complex`, `graphql_introspection_disabled` and `graphql_unavailable`, inside the GraphQL error format with a `hint`.

### Changed
- The server package has one more dependency, `graphql` (the reference implementation, MIT). It is loaded only when the module is used.
