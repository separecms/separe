---
updated: 2026-12-22
---

# Server AI: projects, budgets and the AI log

Govern AI per project: turn it on, give a project its own models, choose who may use it, set a budget, read the AI log, and use the AI pages of the Studio.

Where the setting comes from, setting it up in the Studio and what AI stores are on [Server AI](../ai.md).

**On this page**

- [Projects](#projects)
- [Connections of an organization](#connections-of-an-organization)
- [Who may use AI (`ai:use`)](#who-may-use-ai-aiuse)
- [Budgets](#budgets)
- [The AI log](#the-ai-log)
- [In the Studio](#in-the-studio)

## Projects

Server admin › AI sets up the providers (connections and their keys) and the models for the whole server. Each project then has its own AI settings in `settings.ai`. Change them:

- on the project's page in [Server admin › AI › Projects](#in-the-studio);
- with `PATCH /v1/projects/<project>/ai`;
- with the MCP tool `update_settings` and `section: "ai"`, for the assistant's name and the knowledge sources. Who may use AI, the models and the budget are Studio only for agents ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).

The generic `PATCH /v1/projects/<project>` refuses `settings.ai`.

**Set by instance admins** (the server's money and its providers):

- **`enabled`** (default `false`), **Allowed to use the server's models** in the Studio: whether the project may use the server's models. While it is off, only instance admins use AI there, and AI automation steps never run. The AI module is the on/off switch of AI itself; this is the server's permission per project.
- **`models`** (default `null`): the project's model set ([Project models](#project-models)). `null` follows the server's chain.
- **`budget`** (default `null`): a spend limit per day, week or month ([Budgets](#budgets)). `null`, or a limit of `0`, is unlimited.
- **`logRetentionDays`** (default `90`): how long the [AI log](#the-ai-log) keeps calls and their bodies, 7 to 3650 days. [Assistant conversations](../ai-assistant.md#privacy-audit-and-retention) without activity for as long are deleted too. It is changed only on [Data retention](../../reference/http-api/documents.md#data-retention): `PATCH /v1/projects/:pid/retention { "ai": 30 }` (instance admins), or **Settings › Data retention** in the Studio. Settings › AI shows it with a link there.

**Set by project admins** (and instance admins):

- **`connection`** (default `auto`, **Connection** in the Studio): whose AI connection the project uses: `auto`, `organization` or `instance` ([Connections of an organization](#connections-of-an-organization)). Studio only for agents.
- **`roles`** (default `["owner", "admin"]`): built-in role names and custom role ids whose members may use AI. A custom role's name is accepted, and stored as its id.
- **`knowledge`** (default `{ sources: [] }`): datasets (and optionally document types) that the assistant may read as knowledge besides the open dataset, as `[{ dataset, types? }]`. It always reads with the user's own access. Datasets and types must exist.
- **`privateMedia`** (default `false`, **AI may send files of private datasets**): whether AI features may send the files of the project's private datasets to a provider: [alt text, tags and focal points](../images-and-media/library.md#ai-for-images), [AI image edits](../../extending/ai-assets.md#edit-an-image) and [transcripts](../images-and-media/video-and-audio.md#transcripts). While it is off, they answer `403 ai_private_media` there, and `GET /p/<project>/v1/agent/status` lists those datasets in `mediaBlockedDatasets` (the Studio does not offer them there). Private files (form uploads) are never sent. See [Private datasets and AI](../images-and-media/other-files-and-privacy.md#private-datasets-and-ai).
- **`suggestions`** (default `[]`, **Agent suggestions**): what happens to an agent's suggested edit, per document type and field: `[{ type, field, mode: "show" | "hide" | "apply" }]`. See [Agent suggestions](../custom-agents.md#agent-suggestions).

Two things are not AI settings:

- **The assistant**: on or off and its name are the built-in `assistant` agent (`PUT /v1/projects/<project>/ai/agents/assistant`, [The assistant agent](../ai-assistant.md#the-assistant-agent)). Its persona is an instruction of that agent.
- **Brand voice, glossary and house rules**: [instructions](../ai-instructions.md) of the project.

A `PATCH` with `assistant` or `contexts` answers `400 invalid_ai_settings`, with a hint to where they live.

Instance admin: allowed to use the server's models, its own two models, 25 USD a week, with a dry run first:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
    "enabled": true,
    "models": [
      { "provider": "openrouter", "model": "google/gemini-3-flash" },
      { "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5" }
    ],
    "budget": { "limitUsd": 25, "period": "week" },
    "dryRun": true
  }'
```

Project admin: editors may use AI too, and the assistant is on:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/ai" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "roles": ["owner", "admin", "editor"] }'

curl -X PUT "$SEPARE/v1/projects/$PROJECT/ai/agents/assistant" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "enabled": true, "name": "Helper" }'
```

How changes are checked:

- A field counts as changed only when its value differs. So a project admin may send the whole object back.
- A project admin who changes an instance admin's field gets `403 forbidden`, with `details.fields` and a hint that names the field.
- Invalid values answer `400 invalid_ai_settings`, with a hint and `details.field`, such as `models[0].provider`, `budget.period`, `roles[1]` or `knowledge.sources[0].types`.
- Every change is an activity event `ai.settings_updated` that lists the changed fields.

### Reading a project's AI settings

`GET /v1/projects/<project>/ai` (anyone who reads content) answers `{ settings, effective, usage }`.

`effective` says:

- whether the project has an LLM (`available`);
- whether you may use it now (`canUse`), and why not (`reason`: `llm_not_configured`, `ai_disabled`, `ai_forbidden` or `ai_budget_exceeded`, with `message` and `hint`);
- the models in effect: `source` (`instance` or `project`), and `models[]` with each model's connection, whether it accepts images, and `missing` when its connection is gone;
- for admins, the server's chain (`instanceModels`) and its connections (`connections`).

`usage` is the budget's current period: `period`, `start`, `resetsAt`, `spentUsd`, `calls`, `limitUsd`, `remainingUsd` and `over`. `limitUsd` is `null` when unlimited. Without a budget, it shows the month's spend.

`GET /v1/instance/ai/projects` (instance admins) lists every project's `enabled`, `models`, `budget`, `logRetentionDays`, roles and assistant (the `assistant` agent's `enabled` and `name`), and its budget period's spend (`spend`, the same shape as `usage`). It also has the server's chain (`models`) and connections (`connections`).

The demo project (`npm run demo`) may use the server's models, for owners, admins and editors, with the assistant on and [layered instructions](../../getting-started/demo/what-the-demo-shows.md#agents-and-ai). It shows once an instance admin sets up a provider here. The demo never contains a key.

### Project models

A project uses the server's chain (**The server’s models**, `models: null`), or its own set.

With **The server’s models**, the assistant and translation use the chain of their [purpose](models.md#a-model-per-purpose), when Server admin › AI sets one. A project's own set is used for everything in that project.

- Its own set is an ordered list of up to 10 models. The first answers, and the rest are fallbacks tried in order when a provider fails.
- Each model names a **connection** of Server admin › AI, and **any model that connection serves**, not only the models of the server's chain.

```json
{ "provider": "openrouter", "model": "google/gemini-3-flash", "vision": null, "priceInput": null, "priceOutput": null }
```

- **`provider`**: the id of a connection of Server admin › AI. The key, base URL and headers stay with the connection (sealed). The project only names it. An unknown id answers `400 invalid_ai_settings`, with a hint that lists the connections.
- **`model`**: a model id of 1 to 200 characters (letters, digits and `. : / @ + - _`). Type it, or pick it from the connection's catalog: `POST /v1/instance/ai/models { "provider": "<id>" }`, or MCP `list_ai_models`. For OpenRouter, the catalog has every model, with names, context, image input and prices. **Test models** checks it.
- **`vision`** (optional): accepts images. `true` or `false` set by hand. `null` means as the provider says: every Claude model on Anthropic, the catalog on OpenRouter (detected when the set is saved, kept in `visionDetected`), and unknown elsewhere.
- **`priceInput`**, **`priceOutput`** (optional): USD per million tokens, for the cost of each call where the provider does not report it. OpenRouter does report it.

What to know:

- The chain is built from these entries with the connections' secrets. It is cached until the project's set or Server admin › AI changes.
- Entries whose connection was removed from Server admin › AI are skipped. With none left, AI calls answer `409 llm_not_configured`.

**Test a project's models** (instance admins, MCP `test_ai`). `POST /v1/projects/<project>/ai/test` makes one tiny call per model of the saved set, without saving. Or send a draft as `{ "models": [...] }`, validated like `PATCH`. `null` tests the instance chain.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/test" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "models": [{ "provider": "openrouter", "model": "google/gemini-3-flash" }] }'
```

It answers like [Test connection](models.md#test-connection):

- `results[]` has each model's time and answer;
- a failing main model is `422 llm_test_failed`, with every result in `details.results`;
- a failing fallback shows `ok: false`.

Anyone else gets `403 forbidden`.

## Connections of an organization

An organization can have AI connections of its own: a provider, its key and its models. Its projects then use them before the server's, and the provider bills the organization.

An administrator of the organization sets them up:

1. Open **Organization settings › AI › Connections**.
2. Choose a provider, enter its key and pick the main model, as in [Server admin › AI](../ai.md#set-it-up-in-the-studio). Fallbacks and models per purpose work the same way.
3. Click **Save**. It tests every model first, and applies at once.

The page lists the organization's projects and whose connection each one uses.

### Which connection answers

The nearest one that is set up:

1. The project's own models (`models`, set by an instance admin; they use the server's connections).
2. The organization's connection.
3. The server's connection.

A project admin changes this for the project in **Settings › AI › Connection**:

- **Automatic** (`auto`): the order above.
- **The organization's connection** (`organization`): also when the project has models of its own. Until the organization has a connection, it works as `auto`.
- **The server's connection** (`instance`): never the organization's.

The card shows whose connection is in use now and its main model. `GET /v1/projects/<project>/ai` reports it as `effective.source`: `project`, `organization` or `instance`. A project admin never sees the organization's key or its address.

### What changes on the organization's connection

- **The permission** to use the server's models (`enabled`) is not needed. The project's roles still decide who may use AI.
- **The budget** of the project still holds, over what the project spent on the organization's connection. Next to it holds the organization's [spending cap](#spending-cap); the stricter one stops the call. The budgets of custom agents apply as well.
- **Plugins** that call a service with their own key, such as an image provider, spend the server's money there. It counts toward the project's budget, not toward the organization's cap.
- **Custom agents** with models of their own use the organization's models, because their own ones run on the server's connections.
- **Organization digests** write their summaries with it. The assistant outside projects and the server's digests stay on the server's connection.

### Spending cap

An administrator of the organization can limit what the connection spends:

1. Open **Organization settings › AI › Connections**.
2. Under **Spending cap**, enter a limit in US dollars and choose *day*, *week* or *month*. Periods reset at the same moments as [budgets](#budgets); `0`, or an empty field, is no cap.
3. Click **Save**. A changed cap alone is saved without calling the models.

A bar next to the fields shows the spend of the current period. It is amber from 80 %, and red when the cap is reached.

- **What counts:** every call the organization's key paid for, in all of its projects and in its digests. The server's calls never count.
- **At the cap**, new calls on the connection answer `402 ai_budget_exceeded` with `details.scope: "organization"` until the period resets or the cap is raised. The server's connection does not take over. **Test** is refused as well.
- **What the error tells:** the period and when it resets, never the amounts. Only the organization's administrators and instance admins see the spend.
- **Prices:** only calls with a known cost count, as for budgets. The page names the models without a price.
- **The AI log is the source.** Calls it no longer keeps do not count, so keep the logs of the projects at least as long as the period (`logRetentionDays`, [AI log](#the-ai-log)).
- A call that has started always finishes, so the spend can go a little over. **Test** and the check of a changed connection on **Save** make one tiny call per model, which is not logged and does not count.
- Removing the connections removes the cap.

Over HTTP it is `budget` in `PATCH /v1/organizations/<id>/ai`. Agents read it with `get_settings { scope: "organization", section: "ai" }` (`settings.budget`, `usage`) and never change it.

### When the connection goes away

- **Removed**: its projects use the server's connection from their next call, if they may use the server's models. Otherwise AI answers `403 ai_disabled`.
- **Broken** (a refused key, no credit, a key that cannot be decrypted): the call fails, and the error sends people to the organization's administrators. The server's connection never takes over, so nobody pays without knowing.
- **The project moves** to another organization: it uses that organization's connection, or the server's, from its next call. Work under way follows too. The dry run of the transfer says what changes.
- **The organization is suspended**: AI in the projects on its connection answers `423 organization_suspended`.

### Security

- Only administrators of the organization and instance admins read and change the connections. Everyone else is refused, project admins included.
- Keys are encrypted and write-only, as the server's ([Security](operations.md#security)).
- A base URL must be a public address. Private addresses need `SEPARE_ALLOW_PRIVATE_NETWORK=1`; link-local ones are always refused. It is checked at every call.
- Agents read the connections without their keys, and test them with `test_ai { scope: "organization" }`. A person changes them ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).

## Who may use AI (`ai:use`)

Using AI needs the `ai:use` permission in the project. It is never part of a role's list. The server grants it per project:

- **Instance admins:** always, when the server has an LLM, even in projects that are not allowed to use the server's models.
- **Members:** when the project is allowed and their role is in `roles` (a built-in role name, or a custom role's id), or their custom role grants `ai:use` itself. Administrators of the project's organization count as `admin`.
- **API tokens and agents:** when the project is allowed, and the token was given `ai:use` explicitly or its role is in `roles`. A personal agent credential carries its user's `ai:use`. Project admins may grant `ai:use` to tokens.
- **Automations:** AI steps run when the project is allowed. Roles do not apply, because who builds automations is decided by `automations:write`.

Every AI entry point checks it:

- AI actions: `POST …/agent/action`, MCP `run_agent_action`, and the Studio's ✨ menus;
- AI translation (the `llm` provider);
- AI automation steps;
- the assistant;
- [saved actions](../ai-instructions.md#saved-ai-actions);
- plugins that call `ctx.llm`, and AI Assets' image edits.

Writes still need `content:write`. Without `ai:use`, a call answers with a hint:

- `403 ai_disabled` when the project is not allowed to use the server's models;
- `403 ai_forbidden` when the role or token is not allowed.

`GET /p/<project>/v1/agent/status` says whether **this caller** may use AI (`enabled`, `canUse`, `reason`). So the Studio shows ✨ only to those who may, and the MCP tool `run_agent_action` and plugin tools that need the LLM are listed only for them. See [Access control](../access-control.md#ai-use).

## Budgets

A project's budget works like a key limit on OpenRouter: a limit in US dollars per **period**, `budget: { limitUsd, period }`. Periods reset on UTC boundaries:

- **`day`**: every day at 00:00 UTC.
- **`week`**: every Monday at 00:00 UTC.
- **`month`**: the 1st of every month at 00:00 UTC. The default when `period` is left out.

A limit of **`0`**, or no budget (`null`), is **unlimited**. Negative limits are refused (`400 invalid_ai_settings`, `details.field: "budget.limitUsd"`). The most is 1,000,000.

Every model call first checks the current period's spend. Once it has reached the limit, the call fails with `402 ai_budget_exceeded`, and is logged with status `budget`. The error says the period, and when it resets:

```json
{
  "error": {
    "code": "ai_budget_exceeded",
    "message": "This project spent its AI budget for this week (25.40 of 25.00 USD per week); it resets at 2026-11-23 00:00 UTC",
    "details": {
      "period": "week",
      "spentUsd": 25.4,
      "limitUsd": 25,
      "periodStart": "2026-11-16T00:00:00.000Z",
      "resetsAt": "2026-11-23T00:00:00.000Z"
    },
    "hint": "AI resumes at 2026-11-23 00:00 UTC (the next Monday), or an instance admin raises the limit in Server admin › AI › Projects …"
  }
}
```

What to know:

- Instance admins are within the budget too.
- On the [organization's connection](#connections-of-an-organization) the limit holds too. The server's money and the organization's are counted separately: what the project spent on one never uses up its limit on the other. `usage.paidBy` says which one is shown.
- The assistant checks it before every model call of a turn.
- The spend is the sum of the cost of the project's calls in the AI log since the period started. So it counts only calls whose cost is known. Set prices on the models, or use OpenRouter, which reports the cost ([Costs](models.md#costs)).
- A call that has started always finishes, so the spend can go a little over.
- Custom agents add two more budgets inside the project's: the agent's own for its period, and each run's. A run reserves its budget when it starts, so parallel runs never pass the agent's budget ([Budgets and limits](../custom-agents.md#budgets-and-limits)). Their calls are in the AI log with the feature `agent`.

These show the period's spend against the limit, with `resetsAt`:

- `GET /v1/projects/<project>/ai` (`usage`);
- `GET /v1/projects/<project>/ai/usage` (`budget`);
- `GET /v1/instance/ai/projects` (`spend`);
- the MCP tools.

The Studio shows a bar with *Resets in 5 h* (or *in 3 days*) and the reset time, or *Unlimited* with the spend alone.

## The AI log

Every LLM call of a project is recorded:

- AI actions (feature `action`);
- [saved actions](../ai-instructions.md#saved-ai-actions) (`saved_action`);
- the assistant (`assistant`);
- AI translation (`translate`);
- [transcripts](../images-and-media/video-and-audio.md#transcripts) (`transcribe`: the file's type and size and the transcript; never the audio);
- automation steps (`automation`);
- custom agents' background runs (`agent`);
- plugins (`plugin:<name>`).

Calls refused by the project's settings (status `refused`, error `ai_disabled` or `ai_forbidden`) and by its budget (status `budget`) are recorded too. Calls on a server without an LLM are not.

- **`id`, `ts`**: The call id (`aic_…`) and when it was recorded
- **`principal`**: Who: `kind` (`user`, `token`, `agent`, `automation`, `plugin`), `id`, `label`, and `userId`: the person, also the one a personal agent token acts for
- **`feature`, `plugin`, `dataset`**: What called the model
- **`conversationId`, `messageId`**: The assistant conversation and message
- **`automationRunId`**: The automation run of an AI step
- **`agentId`, `runId`, `stepSeq`**: The agent, its [run](../ai-assistant.md#runs-and-steps) and the step of the call (each assistant turn is a run)
- **`provider`, `connectionId`**: The provider kind, and the provider id of the connection that answered
- **`paidBy`**: Whose connection it was: `instance` (the server's) or `organization`
- **`modelRequested`, `modelAnswered`, `fallback`**: The main model and the one that answered (`fallback: true` when a fallback did)
- **`tokens`**: `{ input, output, cached }`
- **`costUsd`**: Reported by the provider, or priced (null when unknown)
- **`latencyMs`**: How long the call took
- **`status`, `errorCode`, `errorMessage`**: `ok`, `error`, `refused` or `budget`, and the error
- **`requestId`**: The `X-Request-Id` of the request that made the call
- **`details`**: Small facts: the action, the document, the automation step (never prompt text)

**Bodies.** Each call also keeps its request and its response.

- The request: the system prompt, messages, tool definitions, and the JSON schema of the answer.
- The response: the output, tool calls, stop reason and raw usage, or the error.
- Bodies are capped at 256 KB per call. Longer texts are cut with a `…[truncated]` marker, and `truncated: true`.
- Images are kept as their type and size only. Keys, bearer tokens and auth headers are redacted.
- Only project admins and instance admins read bodies. Each read is an activity event `ai.log_viewed`.

**Who reads it.**

- The call list: project admins, members with `activity:read`, and instance admins.
- Totals (`…/ai/usage`): project admins, members with `analytics:read`, and instance admins.
- The instance views (`/v1/instance/ai/calls`, `/v1/instance/ai/usage`) cover every project.

**Retention.** A daily job deletes calls and bodies after the project's `logRetentionDays` (default 90). The same job deletes assistant conversations without activity for as long, with their messages and proposals, and AI runs older than that with their steps. It also marks runs whose server stopped while they worked as `failed` (`interrupted`), and deletes decided or expired action proposals after a day. It runs 90 seconds after the server starts, then every 24 hours.

Read the log:

```bash
# The last week's failed and refused calls
curl "$SEPARE/v1/projects/$PROJECT/ai/calls?range=7d&status=error,refused" \
  -H "authorization: Bearer $TOKEN"

# One call with its prompt and response (admins)
curl "$SEPARE/v1/projects/$PROJECT/ai/calls/aic_01J…" \
  -H "authorization: Bearer $TOKEN"

# Totals by day, model, feature, user and conversation, against the month before
curl "$SEPARE/v1/projects/$PROJECT/ai/usage?range=lastMonth&compare=previous" \
  -H "authorization: Bearer $TOKEN"

# The slow calls of the last 24 hours, slowest first
curl "$SEPARE/v1/projects/$PROJECT/ai/calls?range=24h&latency=10000..&sort=latency" \
  -H "authorization: Bearer $TOKEN"
```

Filters, for calls and usage (all of them: [Filters of the AI log](../../reference/http-api/ai.md#filters-of-the-ai-log)):

- **The period:** `days` (default 30), a preset in `range` (`24h`, `7d`, `30d`, `90d`, `1y`, `today`, `yesterday`, `thisMonth`, `lastMonth`), or `from` and `to`.
- **`feature`**: `action`, `saved_action`, `assistant`, `translate`, `transcribe`, `automation`, `agent`, `digest` (a digest's AI summary), `plugin` for every plugin, or `plugin:<name>`.
- **`model`**, **`provider`**, **`agent`** and **`status`**.
- **`user`**: a user or token id, or part of the name.
- **`cost`** and **`latency`**: ranges, such as `cost=0.05..` or `latency=..500`.
- **`q`**: text in the call's metadata (ids, caller, model, error), never in prompts.
- **`conversation`** and **`run`**.
- **`project`**: on the instance routes only. `project=(none)` is the server's own calls.

Comma-separated values are OR; `not.<dim>` leaves values out (`not.status=ok`). Calls are paged with `page` and `pageSize`, and sorted with `sort` (`time`, `cost`, `latency`, `tokens`) and `order`. `GET …/ai/calls/facets` lists the values of each filter with their number of calls.

## In the Studio

The Studio has a screen for each part of AI governance. The assistant itself, the chat panel that members use in the editor, is described in [AI assistant](../ai-assistant.md).

Instance admins work in **Server admin › AI**. It has seven pages in the Server admin sidebar. On phones, they are a row of links under the title. Each page is also in ⌘K as *Server admin › AI › …*.

- **Connections** (`/admin/instance/ai`): the providers, keys, main model and fallbacks of the [set-up steps](../ai.md#set-it-up-in-the-studio), and **Use for**: the models of each [purpose](models.md#a-model-per-purpose).
- **Projects** (`/admin/instance/ai/projects`): every project, with:
  - **Allowed to use the server's models**, a switch that saves at once;
  - its models: *The server’s models*, or its own set;
  - its budget, with the current period's spend as a bar. The bar is amber from 80 %, and red when spent. *Unlimited* shows the spend alone;
  - how many days its AI log is kept.

  Search by name or id, and show only projects that are allowed, not allowed or over budget. A row opens [the project's AI page](#a-projects-ai-page). Below 1024 px, the rows stack.
- **Instructions** (`/admin/instance/ai/instructions`): the server's [instructions](../ai-instructions.md#the-instructions-screens), with their state, versions and the **Locked** switch.
- **Personas** (`/admin/instance/ai/personas`): how the assistant answers ([Personas](../ai-assistant.md#personas)).
- **Agents** (`/admin/instance/ai/agents`): **Pause all agents**, the server's [kill switch](../custom-agents.md#kill-switches) of custom agents.
- **Usage** (`/admin/instance/ai/usage`): what AI cost and did on the whole server.
  - **Tiles:** cost, calls, tokens in and out, and the average latency, each with its change against the period of the same length before (hover the change for the period).
  - **Charts:** cost and tokens per hour for 72 hours or less, per day up to four months, and per week beyond. A long period starts at its first call, so empty weeks do not fill the chart.
  - **Breakdowns** by model, feature, person or agent, and project: the top six, and **Show all** for the rest. Click a row to filter the page by it.
  - **Prompt cache by agent:** each agent's share of input tokens served from the provider's cache, and its prompt prefix versions.
  - **Calls** opens the Calls page with the same filters.
- **Calls** (`/admin/instance/ai/calls`): the calls and the assistant conversations of every project. **Calls** and **Conversations** switch the list (`?show=calls` or `?show=conversations`).
  - **Calls** lists every call ([The AI log](#the-ai-log)): the time, project (*Server* for the server's own calls), who and which feature, the model requested → answered (with a *fallback* badge), tokens in / out (cached), cost, latency and status. Sort by time, tokens, cost or latency, and page through.
  - A row opens the call's page, `/admin/instance/ai/calls/<call-id>` (in a project, `settings/ai/calls/<call-id>`). It has the facts (the project, the agent run, the tokens with the share served from the prompt cache, cost and latency), the request (system prompt, each message, tools, options) and the response (the text or JSON output, tool calls, stop reason, and usage as the provider reported it).
    - **AI calls** at the top of the page goes back to the list with the same filters.
    - Each part has **Copy**, a **Truncated** note when the body was cut to 256 KB, and the raw body.
    - Opening a call is recorded (`ai.log_viewed`).
  - **Conversations** lists every person's conversations with the assistant in every project, read-only. The period, a search in titles, and the project, person and model filter the list.
    - A row opens the conversation's page, `/admin/instance/ai/calls/<id>`: the transcript with each message, the assistant's tool steps, its proposals (with their changes, and whether they were applied), and each turn's model, tokens and cost.
    - Opening one is recorded (`ai.conversation_viewed`).
    - A server without the assistant says so here.

Usage and Calls share the filter bar, and the filters are in the URL, so a filtered view can be shared:

- **The period:** the last 24 hours, 7, 30 or 90 days, a year, today, yesterday, this month, last month, or a custom range.
- **Filter +** adds a filter: project, feature, model, provider, person or agent, status, cost or latency. The values come with their number of calls. Each filter is a chip; open it to change the values, or pick **Is not** to leave them out.
- **Search** (Calls) looks in each call's model, caller, error and ids, never in prompts.
- **Failed**, **Slow** (10 seconds or more) and **Expensive** (5 cents or more) are one-click filters on Calls.

### A project's AI page

**Server admin › AI › Projects › a project** (`/admin/instance/ai/projects/<project>`) shows everything configurable about one project's AI in one place, for instance admins.

The header has the project's name, id and organization, and its state: *Allowed*, *Not allowed*, *Over budget* or *No model*. It links to **Open project** and to the project's **Settings › AI**.

Each card says who sets it: *Set by instance admins* or *Set by project admins*. Instance admins change everything.

- **Access:** **Allowed to use the server's models**, and **Who may use AI**, with a checkbox per built-in role and per custom role. Instance admins always may. API tokens need `ai:use`: in **Settings › API › Tokens**, tick it under *Advanced › Custom permissions*, or give the token a role listed here.
- **Models:** **The server’s models** lists the server's chain, read-only. **Its own models** is the project's own ordered list.
  - **Add the main model** (then **Add fallback**) opens the connection's catalog. Search by id or name. It shows each model's name, context length, image input and prices where the provider publishes them (OpenRouter). Or type a model id that is not listed (*Use …*).
  - Reorder by dragging the handle, by keyboard on the handle (Space, the arrow keys, Space), or with the up and down buttons. Remove a model with the bin.
  - The sliders button sets **Accepts images** (as the provider says, yes or no), and a price per million input and output tokens.
  - **Test models** makes one tiny call per model of the draft, without saving, and shows each model's time and answer.
- **Budget and usage:** the limit in US dollars and the period (day, week or month), with *0 = unlimited* and when the period resets (*Resets every Monday at 00:00 UTC*). Beside it:
  - the current period's spend against the limit, with *Resets in …*;
  - the number of calls;
  - the last 30 days' cost, calls and tokens, with a cost-per-day chart;
  - a link to the project's Usage.
- **Agents and instructions:** whether the built-in `assistant` and `actions` agents are on, how many instructions the project has and inherits, and links to **Settings › AI › Instructions**, **Agents** and **Instructions › Prompt preview**, where they are changed ([The assistant agent](../ai-assistant.md#the-assistant-agent)).
- **Knowledge sources:** the datasets (private ones are marked) and, per dataset, the document types the assistant may read besides the open dataset.
- **Advanced:** settings few projects need. It is open when one of them is in use.
  - **Agent suggestions**: what happens when a custom agent suggests an edit ([Agent suggestions](../custom-agents.md#agent-suggestions)).
  - **AI may send files of private datasets** ([Private datasets and AI](../images-and-media/other-files-and-privacy.md#private-datasets-and-ai)).
  - **Connection**, while the organization has no connection of its own. Once it has one, **Connection** is a card of its own above **Models**.
- **AI log:** how many days the log is kept, the five latest calls (who, feature, model, cost, when, status), and links to the project's calls and its assistant conversations in **Settings › AI › Calls**.

One save bar at the bottom names the unsaved changes, and saves them together. **Undo** goes back to the saved settings.

### Settings › AI in a project

In a project, **Settings › AI** (`/admin/p/<project>/<dataset>/settings/ai`) has these tabs:

- **Settings**;
- **Instructions**: the project's [instructions](../ai-instructions.md#the-instructions-screens), its datasets' and its agents', and what it inherits. Project admins open the **Prompt preview** from it ([Preview the prompt](../ai-instructions.md#preview-the-prompt));
- **Agents**: the built-in `assistant` and `actions` agents ([The assistant agent](../ai-assistant.md#the-assistant-agent)), and with the `agents` module the custom agents and the project's **Pause all agents** switch ([Custom AI agents](../custom-agents.md)). A custom agent's page has its **Evals**, for project admins ([AI feedback, evals and traces](../ai-evals.md));
- **Usage**, for project admins and `analytics:read`: the server's Usage page for this project (tiles, charts and breakdowns), with the budget and **By agent**: each agent's calls, cost and prompt-cache use ([Cost and cache per agent](../ai-evals.md#cost-and-cache-per-agent));
- **Calls**: the server's Calls page for this project. It switches between **Calls** (the AI log, for project admins and `activity:read`; prompts and responses are for admins only), **Conversations** (for project admins) and **Runs** (the project's AI runs, your own or, for project admins, every run; [Runs page, cancel and revert](../custom-agents.md#runs-page-cancel-and-revert)). Each opens on its own page, `settings/ai/calls/<id>`.

The Settings tab first shows **the state**: whether the project may use the server's models, the models and budget, and whether *you* may use AI here. If not, it says why, and for an exhausted budget, when it resumes.

Below it is the same form as [the project's AI page](#a-projects-ai-page), without the summaries that have a tab of their own here: agents and instructions, the usage chart and the latest calls. **Advanced** says how long the log is kept.

- Project admins change the roles and the knowledge sources. Instructions, the agents, the usage and the calls have their own tabs.
- The cards set by instance admins (allowed to use the server's models, models, budget, log retention) are read-only for project admins. Members are told to ask an instance admin.
- Instance admins edit everything here too, and get a link to the project's page in Server admin › AI › Projects.
- Others see the page read-only.

**Settings › Members › Roles** shows *Use AI* per role, as ticked in Settings › AI. It is greyed, with *off*, while the project may not use the server's models.

**Who sees ✨.** The editor's AI menus (✨ on fields and in the header) show only to people who may use AI now (`GET …/agent/status` → `enabled`).

- Without it, there is no ✨.
- Where the header menu stays for plugin panels (such as AI readiness), it says why in one quiet line: *Your role cannot use AI assist in this project*, *AI assist is off for this project*, or that the budget is spent.
- The AI provider of **Translations › Translate** is greyed out, with the same reason.
