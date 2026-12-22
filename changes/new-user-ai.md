## AI for somebody new to it

Module: ai, automations

Summary:
- Changed: with a spent AI budget or no model, the assistant stays readable and says until when and who can change it.
- Changed: when the AI provider fails, people read what to do next in plain words; the cause is for instance admins only.
- Changed: the input of the AI steps in automations is a text field with the value picker.

### Added
- **A paused assistant** keeps its place. A note in place of the message box says what happened, until when, and who can change it, with a link for instance admins. Conversations stay to read and search ([When it is paused](docs/guides/ai-assistant.md#when-it-is-paused)). The status routes have `paused` and `tools`.
- **One live line** in the chat says what the assistant is doing, in words (*Searching the content for “pricing”*). Screen readers hear it at a calm pace. The `tool` event has `doing`.
- **Ask again** on a stopped answer.
- **Provider errors** `agent_provider_setup`, `agent_provider_no_credit`, `agent_provider_model_unknown` and `agent_provider_timeout` ([When the provider fails](docs/guides/ai/operations.md#when-the-provider-fails)).

### Changed
- **Suggested questions** are ones the assistant has a tool for, for this person: their permissions, a read-only role and the modules that are on decide it.
- **`agent_provider_auth`** is for instance admins and their credentials. Everyone else gets `agent_provider_setup` (`502`), also in a project's AI log.
- **The `input` of `ai.classify`, `ai.extract` and `ai.agent`** is a text field in the step dialog. Stored expressions and data keep working and open as they are.
- Lists of AI calls and runs show the reason of a failure in words; the code is in the detail.

### Fixed
- **The budget link in the chat** goes to where the budget is. It sent project admins to a page where they cannot change it.

### Security
- **Provider errors do not carry the provider's response.** It could name the server's account, its model or an internal address. Instance admins read one cleaned line of it in the AI log.
