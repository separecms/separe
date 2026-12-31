Summary:
- Plugins can ask which field names the documents of a type (`ctx.schema.titleField`)

### Added
- **Plugin API: the title field of a type.** `ctx.schema.titleField(type)` names the field that holds the title of a type's documents, by the rule the Studio and the server use. Validators get it as `titleField`, and Studio modules have `titleFieldOf(type)`.
