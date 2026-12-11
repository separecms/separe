Summary:
- Added: a detail for every AI persona. Click one in the list to see where it is available, its effort, tools and suggested questions, and what shapes its answers: the built-in guidance or your own text, and every instruction limited to it.
- Changed: creating and editing a persona is a dialog with plain-language help, toolsets as checkboxes, suggested questions as a list, a **How it answers** text and a live preview of the chat.

### Added

- **A persona's detail** ([guide](../docs/guides/ai-assistant.md#a-personas-detail)) in **Server admin › AI › Personas**, **Organization settings › AI instructions** and **Settings › AI › Personas**. A click on a row opens it; the row's switch does not.
  - Where it is available, with its switch and **Set as default**.
  - What shapes its answers: the built-in or plugin guidance (read-only), or the description of your own persona, and every instruction limited to it, with its level, title and a preview. Each opens in **Instructions**; **Add an instruction** starts one already limited to the persona.
  - Its effort, the tools it loads first (with their titles and descriptions) and its suggested questions.
  - Your level's own personas are edited and deleted from the detail; built-ins, plugin personas and those of a level above are read-only.
- **How it answers** in the persona editor: the persona's own instructions, saved as the always-on instruction `persona-<id>` at the persona's level, limited to it (`appliesTo.personas`). It keeps the instructions' versions and checks: the save is checked first, and a text over the always-on budget is refused with nothing saved. Empty text, or deleting the persona, deletes it. A text an agent proposed keeps waiting for review, and the editor says so.
- `?persona=<id>` on the Instructions screens starts a new instruction limited to that persona.
- **HTTP API:** `GET …/ai/personas` returns each persona's `guidance` (a built-in's or plugin's prompt text; `null` for your own). MCP `get_settings { section: "ai.personas" }` shows it too.

### Changed

- **The persona editor** is a dialog (full screen on a phone) instead of a side sheet. The id is made from the name and shown as a small detail you can change; effort is four choices with a plain line each; tools are checkboxes of the server's toolsets with their descriptions (`GET /v1/agent/tool-groups`); suggested questions (the starters) are a list of up to six rows. A preview shows the **Answer as** picker and the empty chat's suggestions.
- **Demo:** the SEO writer's instruction is its own text, *How SEO writer answers* (`persona-seo-writer`).
