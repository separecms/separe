---
updated: 2026-12-22
---

# Server AI: security, agents and troubleshooting

How the server keeps AI safe, what agents can do with it, its HTTP routes and doctor checks, how to turn it off, and what to do when a call fails.

Where the setting comes from, setting it up in the Studio and what AI stores are on [Server AI](../ai.md).

**On this page**

- [Security](#security)
- [For agents](#for-agents)
- [HTTP API](#http-api)
- [Doctor](#doctor)
- [Turn it off](#turn-it-off)
- [Troubleshooting](#troubleshooting)

## Security

- **Instance admins only.** The page, the API and the MCP tools are for instance admins. Organization administrators, project admins, and API, project and organization tokens are refused (`401` or `403`). Agents need an instance admin's personal agent token.
- **An organization's connections** are for its administrators and instance admins, with public addresses only ([Connections of an organization](projects.md#connections-of-an-organization)).
- **Keys and header values are sealed.** They are encrypted with `SEPARE_SECRET_KEY` (AES-256-GCM) before they are stored, and never returned.
  - `secrets.providers.<id>.apiKey` and `.headers.<name>` show only `set`, `hint` (the first and last four characters, such as `sk-o…9550`), and when they changed.
  - The audit log entry `instance.ai_updated` records the main provider and model, the changed fields, the fallbacks, `apiKey: "set" | "removed" | "kept"`, and which secrets changed by name (`openrouter.apiKey:set`). Never a value.
  - MCP masks `apiKey` and `secrets`.
  - Paste the value itself, as one line. A line break or an environment reference (`env:NAME`) answers `422 invalid_llm_settings`, for the server and an organization alike.
  - A provider's answer and a network error are shown and logged with the key and the header values replaced by `[redacted]`.
  - Saving a secret without a secret key answers `400 secret_key_missing`.
  - If the secret key changes, the stored values cannot be decrypted. `problem` says so, and entering them again fixes it.
- **Private hosts are allowed, metadata hosts are not.** A base URL may point at a private or loopback host (Ollama or vLLM on your network), because only instance admins can set it.
  - A link-local address (`169.254.0.0/16`, `fe80::/10`, where cloud metadata services live), `0.0.0.0` and `metadata.google.internal` are refused (`422 invalid_llm_settings`). That holds also when a host name resolves to one, and for IPv6 forms that embed such an address (IPv4-mapped, NAT64, 6to4).
  - The check runs when the server connects, on every call: the address that was checked is the address it connects to (DNS-rebinding safe).
  - A redirect is followed only to the same origin, and is checked the same way. A redirect to another host is not followed, so the key never reaches it.
  - A base URL may not contain credentials.
- **What is sent.** AI features send the document fields they work on (and, for alt text, the image) to the provider of the model that answers, including a fallback's provider.

Audit actions: `instance.ai_updated` and `instance.ai_reset`, and for an organization's connections `organization.ai_updated` and `organization.ai_reset`.

## For agents

The server's AI providers, their keys and the models are Studio only. An agent reads them and tests them; a person changes them in **Server admin › AI** ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).

An agent with an instance admin's personal agent token (with `admin` and no organization scope) uses `get_settings` with `scope: "instance"` and `section: "ai"`, plus `test_ai` and `list_ai_models`. Organization and project tokens get `403 forbidden` for this scope.

1. Read the settings: the source, the providers and models, which secrets are set, and the LLM in effect.

   ```json
   { "name": "get_settings", "arguments": { "scope": "instance", "section": "ai" } }
   ```

2. `list_ai_models` with the provider and its key, to find model ids. `q` filters, and `vision: true` keeps models that accept images.
3. `test_ai { scope: "instance" }` checks every model in effect, at any time.
4. For a change, tell the user what to change and why. `update_settings` with `scope: "instance"` and `section: "ai"` answers `403 studio_only`, with the Studio screen in `details.url`.

The purposes are `assistant`, `translation` and `transcription`. `get_settings` returns them in `settings.purposes`, and what each one uses in `effective.purposes`.

`get_settings` with `about: true` returns the manual of the section.

Per project:

- **`get_settings { section: "ai" }`** shows the project's AI settings, and whether you may use AI.
- **`update_settings { section: "ai", value }`** changes the assistant's name and the knowledge sources. Always use `dryRun: true` first. Who may use AI, the models and the budget are Studio only (`403 studio_only`).
- **`test_ai`** tests the project's set, or a draft `models` (instance admins).
- **`get_ai_usage`** (`by: "agent"` for the cost per agent), and **`list_ai_calls`** read the usage totals and the AI log (`id`: one call with its body, for admins only).
- **Instructions**: `list_ai_instructions` (`id`, `versions: true`), `preview_ai_prompt` and `propose_instruction`. `level: "instance"` reaches the server's instructions. Writing instructions is Studio only.
- **Agents and runs**: `list_ai_agents` (`agent` for one) and `list_ai_runs` (`id` for one). The assistant's conversations are `list_ai_runs { kind: "conversation" }` and `list_ai_runs { id: "conv_…" }` (project admins; `instance: true` for every project). Changing agents is Studio only.
- **Custom agents** (the `agents` module): `set_ai_agents_paused { paused: true }` (`scope: "instance"` pauses every agent of the server; resuming is Studio only), `start_ai_run`, `cancel_ai_run`, `update_ai_run` and `revert_ai_run`. Load them with `?toolsets=core,ai`.

See [MCP tools: AI](../../reference/mcp-tools/ai.md#ai), [MCP tools: Instance](../../reference/mcp-tools/instance.md#instance), and the `separe-admin` skill.

## HTTP API

The routes of this page are in the HTTP API reference, with their fields and errors:

- **The server's LLM** (`/v1/instance/ai`, instance admins): [Server LLM](../../reference/http-api/ai.md#server-llm).
- **Projects, budgets, usage and the AI log** (`/v1/projects/:pid/ai`, `/v1/instance/ai/projects`, `…/calls`, `…/usage`): [Project AI and the AI log](../../reference/http-api/ai.md#project-ai-and-the-ai-log).
- **Instructions, agents and runs**: [Instructions, agents and runs](../../reference/http-api/ai.md#instructions-agents-and-runs).

Check the setting from a script:

```bash
curl "$SEPARE/v1/instance/ai" -H "authorization: Bearer $TOKEN"
```

## Doctor

The doctor checks the LLM in its `ai` check:

```bash
npx separe-server doctor
```

`GET /v1/instance/doctor` runs the same check. MCP `get_instance_status` runs it without outbound calls; `test_ai { scope: "instance" }` calls each model.

It reads the connections saved in Server admin › AI, and those of every organization that has its own (Organization settings › AI). Each one is a line of its own.

1. It reports the main provider, its model and the number of fallbacks.
2. It lists each used provider's models (a free call) to check its key:
   - `ok` when every key is accepted;
   - `fail`, with the provider's answer, when one is refused (`warn` for an organization's: the server itself works);
   - `warn` when a custom endpoint has no model list.

Keys and header values appear in `details` only as their hint (the first and last four characters), never in full. With `--offline`, it reports the setting without calling anyone.

## Turn it off

AI is the `ai` [module](../../self-hosting/modules.md#ai-ai-on-by-default). It is on by default. Turn it off for a server, an organization or a project that should have no AI at all:

- for the server, in **Server admin › Modules & plugins** (MCP `update_settings`, `scope: "instance"`, section `modules`), or with `separe-server instance off ai`;
- for an organization, in **Organization settings › Modules & plugins** (`PATCH /v1/organizations/:oid/modules` with `{ "modules": { "ai": false } }`);
- for one project, in **Settings › Modules & plugins**:

```http
PATCH /v1/projects/:pid/modules
content-type: application/json

{ "modules": { "ai": false } }
```

While it is off:

- **Server admin › AI**, **Settings › AI**, the assistant and the ✨ AI assist menus are hidden.
- The AI routes answer `404 module_disabled`: `/v1/instance/ai…`, `/v1/projects/:pid/ai…`, `/p/:pid/v1/ai/assistant…` and `/p/:pid/v1/agent/action…`.
- The AI MCP tools are not offered, and AI automation steps fail with `module_disabled` (the editor does not offer them).
- Saved actions do not run, and no prompt gets instructions. Plugins with `"llm": "required"` are off; others read `ctx.llm.available: false`.
- Nothing calls a language model. The AI log and conversations are kept, and their retention job keeps running.

These keep working: content, media, translating by hand or with a translation provider, and agents that connect over MCP (they bring their own model).

Turning AI off with the module is different from `enabled: false` in [Projects](projects.md#projects): that keeps the AI settings visible to admins and answers `403 ai_disabled`; the module removes AI from the project altogether.

## When the provider fails

A failed call says in plain words what happened and what to do next. It is the same in the assistant, AI actions, translation, agents' runs and over MCP. No answer has the key, an address, or the provider's full response.

**Trying again helps**, for everyone:

- `agent_provider_rate_limited`: the provider is busy. Wait a minute.
- `agent_provider_timeout`: it did not answer in time. Try again, or ask for less at once.
- `agent_provider_unreachable`: it could not be reached.
- `agent_provider_error`: it has a problem of its own.

**An administrator has to fix it.** Everyone reads `agent_provider_setup`: the AI service needs attention from an administrator. Instance admins read the cause:

- `agent_provider_auth`: the provider rejected the key. Replace it in Server admin › AI and test the connection.
- `agent_provider_no_credit`: the account has no credit left. Add credit at the provider, or choose another one.
- `agent_provider_model_unknown`: the provider does not know the model. Choose another model. For a custom endpoint also check the base URL.

The AI log keeps every failed call. The provider's own answer is there in one line, for instance admins. Project admins read `agent_provider_setup` in their project's log.

## Troubleshooting

- **`module_disabled` (404) with `details.module: "ai"`.** The AI module is off for the server, the organization or the project. See [Turn it off](#turn-it-off) for where to turn it on again.
- **`invalid_llm_settings`.** A field is invalid or missing. `details.field` names it (`providers[1].baseUrl`, `models[0].model`, `secrets.gateway`), and `details.missing` lists all missing ones.
  - Anthropic, OpenAI, OpenRouter and Ollama Cloud need a key.
  - Custom endpoints need a base URL.
  - Every model except Anthropic's needs a model id.
  - Every listed header needs a value.
  - It also appears when a stored secret cannot be decrypted. Enter it again.
- **`llm_test_failed` with `agent_provider_auth`.** The provider refused the key. For a gateway, check the key and its extra headers.
- **`llm_test_failed` with `agent_provider_unreachable`.** The base URL is wrong, or the server cannot reach it (firewall, DNS, no outbound HTTPS). For Separe in Docker, `localhost` is the container. Use the host's address.
- **`llm_test_failed` with `agent_provider_model_unknown`.** A wrong model id, or a base URL without `/v1`.
- **`llm_test_failed` with `agent_provider_error`.** The provider has a problem of its own. The result's `response` has its answer.
- **`llm_test_failed` with `agent_output_invalid`.** The endpoint answered, but not with JSON. It does not support JSON schema output. Choose another model or server. The OpenRouter list shows `structuredOutputs`.
- **`llm_models_unavailable`.** The provider refused the key, or the endpoint has no model list (`details.status: 404`, common for gateways). Type the model id, and use **Test connection**.
- **`llm_vision_unavailable`.** A request with images, and no model accepts them. Set **Accepts images** on a model that can see images, or add one as a fallback.
- **`llm_not_configured` (409).** The server has no LLM (AI actions, steps, translation, plugins, `POST /v1/instance/ai/test`). Or none of the project's models has a connection in Server admin › AI any more. Choose a provider, or set the project's `models` again (or to `null`).
- **`ai_disabled` (403).** The project is not allowed to use the server's models. An instance admin allows it (**Allowed to use the server's models** in Server admin › AI › Projects) with `PATCH /v1/projects/<project>/ai { "enabled": true }`. AI automation steps need it on too.
- **`ai_forbidden` (403).** Your role is not in the project's AI `roles`, or the token has no `ai:use`. A project admin adds the role, and tokens get `ai:use`.
- **`ai_budget_exceeded` (402).** The project spent its budget for the period (`details.period`: day, week or month). AI resumes at `details.resetsAt` (UTC), or an instance admin raises `budget.limitUsd` (`0` = unlimited). With `details.scope: "organization"`, the organization's connection reached its [spending cap](projects.md#spending-cap), and an administrator of the organization raises it.
- **`invalid_ai_settings` (400).** A project AI setting is invalid. `details.field` names it, and `hint` says what is allowed. `assistant` and `contexts` are not settings: the hint names the assistant agent and instructions.
- **`ai_instructions_too_large` (422).** Saving an instruction would put a prompt over 24,000 characters of always-on instructions. `details.surfaces` names the prompts. Shorten it, narrow it with `appliesTo`, or make it `on_request`.
- **`secret_key_missing` when saving.** Set `SEPARE_SECRET_KEY` on the server, and restart. Generate it with:

  ```bash
  openssl rand -base64 32
  ```

- **Costs show as unknown.** Set prices on the models, or use OpenRouter, which reports the cost.
