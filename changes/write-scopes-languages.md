## Limits on changes: languages, agent credentials and AI agents

Summary:
- A limit on changes can name languages: a translator changes only their languages, and the editor opens in the first of them.
- Personal agent tokens, connected apps and custom AI agents can have a limit of their own. It only narrows what their person may do.

### Added
- **Only these languages** in a limit on changes (`writeScope.locales`). In a type with one document per language, only documents in these languages change. In a type with all languages in one document, only the texts in these languages change, also inside blocks. Translation jobs and AI translation leave out the other languages and list them ([Languages](../docs/reference/permissions.md#languages)).
- The editor of a person limited to languages opens in the first one they may change. The other languages can be read, have a lock in the language menu, and say why they are read-only.
- **Limit on changes** for a personal agent token and for a connected app under **Account › Connections**, and for an app connected to one project under **Settings › API › Connections**. `PATCH /v1/auth/agent-grants/:id` sets the limit of an app. Connecting the app again keeps it, and the consent screen shows it ([Limits on changes](../docs/guides/ai-agents.md#limits-on-changes)).
- **Limit on changes** for a custom AI agent (`scope.writeScope`). The agent's instructions say what it may change, so it does not try the rest ([What it may change](../docs/guides/custom-agents.md#what-it-may-change)).
- `separe-server tokens create` takes `--write-locales`, `--write-fields` and `--write-filter`, for project and personal agent tokens ([Limit a token](../docs/reference/cli/server.md#limit-a-token)).
- The demo has a *German translator*, and its *SEO reviewer* agent changes only the fields Excerpt and SEO.

- The form of a limit starts with ready choices: **Only these languages**, **Only these fields** and **Only own documents**. A website, a field value or a filter is under **More**. It is the same form for roles, tokens, connected apps and AI agents.
- A person with a limit can start any AI agent their permissions cover: the run is held to the person's limit too.

### Changed
- Read-only fields look read-only in the editor, also when only some fields of a form are.

### Fixed
- AI actions that create a document in a type with one document per language set its language.
