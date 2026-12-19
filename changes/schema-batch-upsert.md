Summary:
- Agents set up a whole content model in one step: `upsert_type { types: [...] }` (and `PATCH /v1/projects/<project>/schema`) saves several types together, so references among them resolve in any order.
- Schema problems say what to do next: an unknown reference target suggests creating the type in the same call, and a rule that is not an object (`invalid_rule`) shows the rule object to write.

### Added
- **Several types in one step.** The MCP tool `upsert_type` takes `types`, a list of type definitions, instead of `definition`. They are checked together with the rest of the schema, so a `post` that references an `author` created in the same call is valid whatever the order. The call saves all of them in one schema version or none: one invalid type answers `422 invalid_schema` and nothing is written. `dryRun: true` returns the changes of all of them. Types the call does not list are kept; `ifVersion` applies to each listed type. A schema managed in code refuses the write with `409 schema_managed_in_code`, and a dry run still previews it.
- **`PATCH /v1/projects/<project>/schema`** does the same over HTTP: `{ types, dryRun?, force?, ifVersion? }`, with `schema:write`.
- **Schema check codes `invalid_rule` and `unknown_rule`.** A `validation` entry that is not an object, such as a Sanity rule function sent as text, has the code `invalid_rule` and a hint with the rule objects to write (`{ "required": true }`, `{ "min": 1, "max": 80 }`, `{ "expr": "…" }`). A key that is not a rule has `unknown_rule` and a hint listing the rule keys.

### Changed
- **`unknown_reference_target` hint.** Besides the closest document type, it says to create the missing type in the same call (`upsert_type { types }`) or first.
