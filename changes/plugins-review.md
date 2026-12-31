Summary:
- Plugins can ask which field names the documents of a type (`ctx.schema.titleField`)

### Added
- **Plugin API: the title field of a type.** `ctx.schema.titleField(type)` names the field that holds the title of a type's documents, by the rule the Studio and the server use. Validators get it as `titleField`, and Studio modules have `titleFieldOf(type)`.
- **Plugin API: the AI budget.** `ctx.llm.budgetRefusal` says whether the project's AI budget is used up, for a plugin that calls an AI service of its own.
