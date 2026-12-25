## Craft

Module: craft, ai

Summary:
- Added: **Craft.** A place where you build with AI: say what you need, and it plans, proposes the content types, the content and the settings, and checks the result. A module, off by default. Any agent can work the same way with the skill `separe-craft`.
- Added: **Speak to the assistant.** The server turns a recording into text for the message box. It is never stored.
- Breaking: a custom agent with the slug `craft` gets a new slug, because Craft's own agent has the name.

### Upgrade notes
- Only if you have a custom agent with the slug `craft`: its slug is `craft-` and the first characters of its id after the upgrade (Settings › AI › Agents). Use the new slug, or the id, wherever you start that agent: automations, API calls and MCP calls.

### Added
- **The module `craft`** (needs `ai`), with the built-in agent `craft`, its own switch and higher limits per message: 60 tool rounds, 200 tool calls, 20 minutes, 3 USD ([Craft](docs/self-hosting/modules.md#craft-craft)).
- **`surface`** (`assistant` or `craft`) in assistant turns, status and conversation lists, and in the MCP tools `ask_assistant` and `list_ai_runs`. A mismatch is `409 conversation_surface` ([HTTP API](docs/reference/http-api/ai.md#craft)).
- **A plan** in Craft's conversations: the tool `set_craft_plan`, the event `plan` and `plan` on the conversation. A wrong shape is `400 invalid_plan`.
- **Open in Craft:** `PATCH …/ai/assistant/conversations/:id { "surface": "craft" }` moves your own conversation, one way. Activity: `ai.conversation_moved`.
- **Spoken messages:** `POST …/ai/assistant/:dataset/transcribe` and `POST /v1/ai/assistant/transcribe`, at most 5 minutes and 10 MB, for people signed in to the Studio. New codes: `unsupported_audio`, `audio_too_long` ([Speak instead of typing](docs/guides/ai-assistant.md#speak-instead-of-typing)).
- **OpenRouter turns speech into text**, for spoken messages, captions and transcripts. Pick the model in Server admin › AI › Use for › Transcription ([Models](docs/guides/ai/models.md)).
- **The assistant builds more of a content model:** reusable groups, page builders, private and translated types, publishing dates, a featured image and the fields of plugins such as SEO ([Schema changes](docs/guides/ai-assistant.md#schema-changes)).
- **`read_docs` reads agent skills** by their address, `separe://skill/<name>`, and the assistant has the tool inside a project too.
- **The skill `separe-craft`**, over MCP and `/v1/skills`: from a person's plain words to a checked project ([Skills](docs/getting-started/connect-an-agent.md#the-skills)).
- Demo: Craft is on, with a conversation that has a plan and the draft page it made.

### Changed
- **An answer of the assistant ends after 10 minutes of work** and says what is left. Write *continue* to go on.
- After you apply or discard proposed documents, the assistant knows it in its next answer. Documents proposed together can refer to each other.
