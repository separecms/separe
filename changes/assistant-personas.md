Summary:
- Added: personas of the AI assistant. Pick how it answers under the message box (**Answer as: Separe**, Short, Detailed, Technical or your own); the choice is per conversation, and your last choice is your default. A persona never changes what the assistant may do.

### Added

- **Personas** ([guide](../docs/guides/ai-assistant.md#personas)): four built-in personas, all on: **Separe** (the default, always on), **Short** (low effort), **Detailed** (high effort, with starters) and **Technical** (starts with the schema tools, with starters).
  - The picker under the message box; the header names the persona; the empty chat shows its starter questions.
  - The choice is stored on the conversation. A switch applies from the next message, and the conversation marks it. A new conversation starts with your last choice.
  - A persona changes the prompt, the reasoning effort (Anthropic) and the toolsets loaded from the first message. It never changes access: the same tools, the same Run/Cancel cards.
  - Outside projects: the built-in personas and the server's own.
- **Manage personas** at three levels: **Server admin › AI › Personas**, **Organization settings › AI instructions** and **Settings › AI › Personas**. Instance, organization and project admins create their own (name, id, description, effort, toolsets, starters), switch personas off for the levels below and set the default. Plugins can bring personas (`provides.personas` in the manifest); they show where the plugin is on.
- **Instructions for one persona:** `appliesTo.personas` (the editor's **Personas** field) limits an instruction to the assistant while one of these personas is picked. The prompt preview lists the others as `other_persona`.
- **HTTP API:** `GET|PATCH /v1/instance/ai/personas`, `/v1/organizations/:oid/ai/personas` and `/v1/projects/:pid/ai/personas` (with `dryRun`; activity `ai.personas_updated`). The assistant's turn takes `persona`; the status routes list `personas`, `defaultPersona` and `persona`; conversations and messages carry `persona`. Errors `404 persona_not_found`, `409 persona_disabled` and `400 invalid_persona`.
- **MCP:** `update_settings` section `ai.personas` at scope `project`, `organization` and `instance`; `get_project_context` lists `personas { default, list }`; `upsert_ai_instruction` takes `appliesTo.personas`.
- **Demo:** the project persona *SEO writer* with three starters and the instruction *SEO writer brief* limited to it.

### Changed

- The database stores the persona of a conversation and of each message of the person (migration `048_assistant_personas`).
