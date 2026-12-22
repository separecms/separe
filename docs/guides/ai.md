---
updated: 2026-12-22
---

# Server AI (Server admin › AI)

Set up the server's LLM in **Server admin › AI**, and govern AI per project: who may use it, which models, and a budget. Until a provider is set, the AI features are off, and say so with a hint.

To connect an external agent (Claude, Cursor) to Separe over MCP instead, read [AI agents](../guides/ai-agents.md). For the chat panel in the editor, read [AI assistant](../guides/ai-assistant.md).

Separe has one LLM setup per server, and an organization can add [connections of its own](ai/projects.md#connections-of-an-organization) for its projects. It runs:

- [AI actions](../guides/ai-agents.md#ai-actions) (`run_agent_action`) and [saved AI actions](../guides/ai-instructions.md#saved-ai-actions) in the ✨ menus;
- AI automation steps;
- AI translation (the `llm` translation provider);
- the [AI assistant](../guides/ai-assistant.md) in the Studio;
- [AI for images](images-and-media/library.md#ai-for-images): alt text, tags and focal points;
- plugins that call `ctx.llm`, such as [SEO insights](seo-insights.md) (title suggestions).

The setup has six provider kinds (Anthropic, OpenAI, OpenRouter, Ollama, Ollama Cloud and any OpenAI-compatible endpoint), a main model with ordered fallbacks, and prices for cost reporting. It is stored in the admin database and applied without a restart, like [Server admin › Email](../self-hosting/email.md#server-email). The LLM has no environment variables.

Each [project](ai/projects.md#projects) may not use the server's models until an instance admin allows it (**Allowed to use the server's models**). It can have its own models and a budget, its admin chooses the roles that may use AI, and every call is in its [AI log](ai/projects.md#the-ai-log).

Every call follows the [instructions](../guides/ai-instructions.md) of the server, the organization and the project.

**On this page**

- [Pages](#pages)
- [Where the setting comes from](#where-the-setting-comes-from)
- [Set it up in the Studio](#set-it-up-in-the-studio)
- [Server instructions](#server-instructions)
- [Custom agents](#custom-agents)
- [Trace export](#trace-export)
- [What AI stores](#what-ai-stores)
- [See also](#see-also)

## Pages

- [Server AI: providers and models](ai/models.md): providers, models and fallbacks, a model per purpose and transcription, vision, costs, Test connection, model lists, examples over the API and prompt caching.
- [Server AI: Ollama](ai/ollama.md): models on your own computer or in Ollama's cloud, and what Test connection says about them.
- [Server AI: projects, budgets and the AI log](ai/projects.md): a project's AI settings and models, who may use AI, budgets, the AI log, and the AI pages of the Studio.
- [Server AI: security, agents and troubleshooting](ai/operations.md): security, AI for agents, the HTTP API, doctor checks, turning AI off and troubleshooting.

## Where the setting comes from

`GET /v1/instance/ai` reports a `source`:

- **`stored`:** an instance admin saved a setting. The saved providers, models, fallbacks and keys are used.
- **`default`:** nothing is saved. There is no LLM, and the AI features are off.

A saved change applies at once, also in other server processes on the same database.

## Set it up in the Studio

1. Open **Server admin › AI** (`/admin/instance/ai`, the **Connections** page). The **Model in use** card shows the main model and the fallbacks, whether the server can describe images, where the setting comes from, and any problem with it. **Test** there calls every model in effect.
2. With no provider yet, choose one: **Anthropic**, **OpenAI**, **OpenRouter**, **Ollama**, **Ollama Cloud** or **Custom (OpenAI-compatible)**. A provider card opens with that kind's fields, and the main model is added below.
   - **Add provider** adds another one, for a fallback on another service.
   - The kind select on a card switches it to another kind.
   - **Advanced** on a card holds what few servers need: the base URL of a gateway, the effort (Anthropic), how your app shows on OpenRouter, and extra headers (Custom).
3. Enter the **API key**. Key and header inputs are write-only. They say whether a value is saved, and show its first and last four characters (only the last four for values of 16–19 characters, nothing below), never the value. **Check key** lists the provider's models for free, and proves that the key works.
4. Under **Models**, set the **main model**. Type its id, or pick it from the provider's list.
   - **Add fallback** adds models that are tried in order when the ones above fail. The arrows reorder them.
   - **Images and prices** on a model sets **Accepts images** and the **input and output price** per million tokens. Without a price, Separe cannot count the cost of a provider that does not report it, so a budget does not hold for it.
5. Click **Test connection**. It makes one tiny call per model with the form's values, without saving. Each model shows the time it took and its short answer, or the provider's error and the likely fix.
6. Optional: open **Use for** and give a purpose its own models. Each purpose (Assistant, Translation, Transcription) is on **Default model**, or on **Its own models**: a main model and fallbacks, edited like the list above. See [A model per purpose](ai/models.md#a-model-per-purpose).
7. Click **Save**. Saving tests every model first, also the models of each purpose, and applies at once.

**Turn off** (`DELETE /v1/instance/ai`) removes the saved setting and its keys. The server has no LLM again.

## Server instructions

Instructions at the level `instance` reach every project of the server: every AI call and every MCP agent ([Instructions](../guides/ai-instructions.md)). Use them for rules that hold everywhere, such as plain language or a legal line. Instance admins write them.

1. Check it with a dry run:

   ```bash
   curl -X POST "$SEPARE/v1/instance/ai/instructions" \
     -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
     -d '{
       "title": "No medical advice",
       "body": "Never give medical advice; point to a doctor instead.",
       "locked": true,
       "dryRun": true
     }'
   ```

2. Send it again without `dryRun`.

What to know:

- **`locked: true`** makes it binding policy: no organization or project can replace it or switch it off. Without it, a project may replace it with its own (`replaces`) or switch it off here.
- **The budget counts across projects.** The save measures the always-on instructions of every prompt of every project against the 24,000-character limit. It is never refused for a project's budget: it saves with the warning `ai_instructions_over_budget`, and `details.projects` names the projects now over. Those projects' prompts keep the server's instructions and leave out their own most specific always-on ones that no longer fit ([Budget and limits](../guides/ai-instructions.md#budget-and-limits)).
- **Organizations** have the same at `/v1/organizations/:oid/ai/instructions`, for their administrators.
- The routes are `GET|POST /v1/instance/ai/instructions`, `GET|PUT|DELETE …/:id`, `GET …/:id/versions` and `POST …/:id/restore`. Agents use the instruction tools with `level: "instance"` and an instance admin's personal agent token.
- The Studio's screen for them is **Server admin › AI › Instructions** ([The instructions screens](../guides/ai-instructions.md#the-instructions-screens)). An organization's are in **Organization settings › AI › Instructions**.

Organization administrators see the server's instructions their organization inherits, read-only, on their instructions page (`inherited` in `GET /v1/organizations/:oid/ai/instructions`). They cannot change them; they can replace an unlocked one in their organization by its slug.

## Custom agents

The `agents` [module](../self-hosting/modules.md#ai-agents-agents) (off by default) adds custom agents that work in the background: their own instructions, tools, role, autonomy, budget and limits ([Custom AI agents](../guides/custom-agents.md)). The assistant, AI actions and instructions are part of the `ai` module and need no other switch.

What an instance admin decides:

- **The module**: Server admin › Modules & plugins › AI agents.
- **Pause all agents**: Server admin › AI › Agents. Every custom agent run on the server stops before its next step, and none starts, until you resume. The assistant and AI actions keep working.

  ```http
  PUT /v1/instance/ai/agents/pause
  Content-Type: application/json

  { "paused": true }
  ```

- **An agent's own models**: only instance admins set `models` on an agent; others use the project's.
- **The money**: each run counts against the project's [budget](ai/projects.md#budgets), and each agent has its own budget inside it.

## Trace export

Send the AI log to your observability stack as OpenTelemetry traces (OTLP/HTTP JSON, the GenAI conventions). It is off by default, and no prompts or answers are sent. The card is at the end of **Server admin › AI** (the Connections page). How to turn it on, what is sent and the API: [Trace export](../guides/ai-evals.md#trace-export).

## What AI stores

Where each piece of AI data lives, and when it goes:

- **The AI log** (`ai_calls`, with request and response bodies): every model call. Admins read it. Deleted after `settings.ai.logRetentionDays` (default 90). Deleting a person keeps their calls for the usage and cost totals but anonymizes them: the bodies are deleted, the user id is cleared, and the caller shows as "Deleted user" (or "Deleted connection" for their personal agent tokens).
- **Assistant conversations and runs**: their person's (admins read them, recorded). Deleted after `logRetentionDays` without activity, and with the person.
- **Instructions**: the project's, the organization's and the server's, with up to 100 versions each. Deleted with their scope.
- **Your preferences** (instructions of level `user`): only their person reads them, and instance admins through a recorded read with a reason that the person sees ([When an instance admin reads them](ai-instructions.md#when-an-instance-admin-reads-them)). Deleted with the person; part of their AI export (`GET /v1/auth/ai/export`).
- **Proposed instructions**: deleted after 30 days without a decision, and a person's open proposals with that person.
- **Feedback**: ratings and notes on answers and runs. Deleted with the person or the project.
- **Eval cases and eval runs**: project data, deleted with the project. An eval run stores the slug and size of a compared instruction, never its text.
- **The trace export** sends no content: models, tokens, cost, status and ids only.

## See also

- [AI agents: LLM provider configuration](../guides/ai-agents.md#llm-provider-configuration).
- [Configuration reference](../reference/configuration.md#settings-that-are-not-variables): the LLM has no environment variables.
- [Server email](../self-hosting/email.md#server-email), which works the same way.
- [Plugins](../extending/plugins.md): plugins that need the LLM say so in Server admin › Modules & plugins, and link here.
