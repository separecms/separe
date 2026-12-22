## Ollama, local and cloud

Summary:
- **Ollama and Ollama Cloud are providers of their own**, at the server and an organization: the address is filled in, the models load, and Test connection says whether a model calls tools, returns structured output and has enough context, with the setting to change.

### Added
- **Ollama** (`kind: "ollama"`) and **Ollama Cloud** (`kind: "ollama-cloud"`) in **Server admin › AI** and **Organization settings › AI › Connections**, over the OpenAI-compatible adapter. A local model costs nothing in the usage; images are detected.
- **The model list** shows tools and the context a model runs with, leaves out embedding and decision models, checks a cloud key for free and says when the account has no credit left.
- **Test connection** for Ollama models has `checks` (structured output, tools, context) and hints for `402`, `400`, a model that is not downloaded and Separe in Docker.
- The JSON schema of an AI action is part of the prompt for Ollama models, because Ollama's cloud does not enforce it.
- [Server AI: Ollama](docs/guides/ai/ollama.md).

### Changed
- The Ollama preset of the custom provider is gone. Saved custom connections to Ollama work as before.
