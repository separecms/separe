## Relations in one place, and the relation map

Summary:
- **Relation map:** a new **Relations** screen shows how your documents point at each other, by type or by document, and lists what nothing points at and relations that lead nowhere. Agents read it with `get_backlinks { map }`.
- **One Relation field in the type builder:** several documents and the name on the other side are its settings.

### Added

- **Studio › Relations** ([guide](docs/guides/relation-map.md)): a map of types or documents, around one type or one document (one or two steps), with filters by type and kind of relation, a panel with the relations in words, and the same data as a list. Works with the keyboard, in light and dark, and without motion when the system asks for it. A large dataset opens by type; the map draws up to 2,000 documents and says when there are more.
- **What stands out:** documents nothing points at, the most linked ones, relations to a missing document and to one that is not published.
- **From the editor:** **Referenced by › Show on the relation map**, and **Relation map** in ⌘K.
- **HTTP:** `GET /p/:projectId/v1/data/graph/:dataset`. **MCP:** `get_backlinks` takes `map` (`{}`, or `by`, `focus`, `depth`, `kinds`, `findings`); without it, the answer is the same as before. Both read with the caller's own access: what they may not read is neither shown nor counted.
- **Type builder:** **Show on the other side** sets the `inverse` of a relation.

### Changed

- **Type builder:** **Relation** replaces the entries Reference and List of references. What is stored is the same, and existing schemas do not change.
