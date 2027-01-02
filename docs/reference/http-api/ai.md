---
updated: 2026-12-31
---

# HTTP API: agents and AI actions

AI agents and their tokens, AI actions, instructions, runs, the assistant, memory, evals and AI usage.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Agents and AI actions](#agents-and-ai-actions)
- [Chat app](#chat-app)

## Agents and AI actions

AI actions (`generate`, `transform`, `translate`, `summarize`, `seo`, `altText`, `points`, `describeImage`) run on the server through a configured LLM provider and write only drafts. Full details: [AI agents](../../guides/ai-agents.md#ai-actions).

AI is the `ai` [module](../../self-hosting/modules.md#ai-ai-on-by-default), on by default. While it is off, `/p/:projectId/v1/agent/action/…`, `/p/:projectId/v1/ai/assistant/…`, `/v1/projects/:projectId/ai…` and `/v1/instance/ai…` answer `404 module_disabled`. `GET /p/:projectId/v1/agent/status` still answers, with `enabled: false` and `reason: "module_disabled"`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/agent/status` | `content:read` | Whether **you** may use AI here now, with provider and model. |
| POST | `/p/:projectId/v1/agent/action/:dataset` | `content:write` + `ai:use` | Run an AI action. |
| GET | `/v1/projects/:projectId/agent/tools` | `admin` | Tool catalog (name, title, toolset, group, permission, read-only, destructive, confirm), the toolsets with their titles, tool groups and policy presets, for policy editors. |
| GET | `/v1/agent/tool-groups` | signed in | The toolsets (`name`, `title`, `description`, `plugin` for a plugin), tool groups and policy presets. |
| GET | `/v1/auth/agent-access` | S | Your agent tokens, OAuth apps and scopable projects. |
| POST | `/v1/auth/agent-tokens` | S | Create a personal agent token. |
| PATCH, DELETE | `/v1/auth/agent-tokens/:id` | S | Change or revoke one of your agent tokens (revoking an OAuth-backed one disconnects the app). |
| PATCH | `/v1/auth/agent-grants/:id` | S | Limit what one of your OAuth apps may change. |
| DELETE | `/v1/auth/agent-grants/:id?dryRun=&derived=` | S | Disconnect one of your OAuth apps, with the [project tokens it created](organizations.md#project-tokens-a-token-created) when asked. |

- **GET `/v1/auth/agent-access`**:
  - your personal agent tokens and the personal credentials behind multi-project OAuth apps (`tokens`), each with `scope` and `organizations`;
  - connected OAuth apps (`grants`, all projects);
  - the projects you can choose, each with `datasets` (the ones your role can use), `archived` and `organizationId`;
  - `organizations`: `[{ id, name, slug, role, personalAgentAccess }]`, the organizations a connection can reach;
  - `instanceScope`: true for instance admins (a token for all projects then has the instance scope);
  - `mcpUrl`: the address of the server's MCP endpoint.
  - Each token and grant has `lastUsedClient`: the client of its last use (`{ browser, os, device, country, ip, at }`) while [client details](../../guides/client-details.md) keeps it, else `null`.
- **A token's reach**:
  - `scope`: `all` (every organization of yours, now and later), `organizations` (only the listed ones) or `instance` (instance admins: every project and the instance tools).
  - `organizations`: `[{ id, name, slug, role, status, projects, projectNames, permissions, revokedAt, revokedBy }]`. `status` is `active`, `revoked` (an administrator of that organization revoked it there) or `disabled` (the organization turned off personal agent access). `projects: null` means all of your projects there.
- **POST `/v1/auth/agent-tokens`**: the `tsu_` secret is shown once, and only works on `/mcp` (and the HTTP API of its projects through `separe login` grants).

  ```text
  { label, organizations?, projects?, permissions?, datasets?, projectDatasets?, types?,
    writeScope?, policy?, rateLimit?, expiresInDays? }
  → 201 { token, secret, mcp }
  ```

  - `organizations`: `"*"` (the default) or `[{ id, projects?, permissions? }]`, one part per organization: its projects (default all of yours there) and a permission cap there. An organization you are not in is `404 organization_not_found`; a project of another organization is `400`.
  - `projects: [ids]` without `organizations` is a shortcut: one part per organization of those projects.
  - Without either, the token reaches every organization of yours; an instance admin's has the instance scope.
  - A token that can administer needs a [step-up confirmation](accounts.md#step-up-confirmation) (`currentPassword` or `code` in the body), and the administrators of what it reaches get a security notice ([Credentials that can administer](#credentials-that-can-administer)). That is:
    - a token with the instance scope (an instance admin's default);
    - a token whose permission cap keeps `admin` (or has none) where you have admin. As an instance admin that is every organization you list.
  - You get a security notice for every new token, and an OAuth approval sends one too. So do project, organization and instance tokens made from your session.
  - A password change, a reset and sign out everywhere revoke personal agent tokens and OAuth connections ([Account recovery](#account-recovery)).
  - `organizationId` is not a field: sending it answers `400 bad_request` with a hint.
  - `datasets` is a map `{ "<projectId>": [names], "*": [names] }`: `"*"` names the datasets of every other project. `null` is every dataset. `projectDatasets` is the map without `"*"`.
  - `types` is the [type scope](../permissions.md#type-scope), held within your own role in each project. The default `{ "read": ["*"] }` reads no private content; `{ "read": null }` reads everything you read (**Read private data** in the Studio).
  - Map keys must be your projects (`403`), and the names existing datasets there (`400`).
  - `writeScope` is the token's own [write scope](../permissions.md#write-scope), on top of your role's. It does not go with `admin`, `schema:write` or `automations:write` in `permissions` (`422 write_scope_not_available`). Without `permissions` (same as your role), these are left out while the limit is there: `granted` keeps what you chose, `permissions` is what holds now.
- **PATCH `/v1/auth/agent-grants/:id`**: `{ writeScope }` → `{ grant }`. The limit on what the app may change, on top of your own; `null` removes it. Connecting the app again keeps it. Removing the limit of an app that then administers needs a [step-up confirmation](accounts.md#step-up-confirmation) (`403 reauth_required`). Activity: `oauth.grant_updated`.
- **GET `/p/:projectId/v1/agent/status`**:

  ```text
  { enabled, available, canUse, reason, message, hint, provider, model, actions, limits,
    assistant: { enabled, name }, actionsAgent: { enabled, name } }
  ```

  - `enabled` (= `canUse`) is false without `ai:use`, while the project may not use the server's models, or over its budget.
  - `available` says whether the project has an LLM at all.
  - `reason` is `llm_not_configured`, `ai_disabled`, `ai_forbidden` or `ai_budget_exceeded`.
  - `actionsAgent.enabled` is false while the project's built-in `actions` agent is off: AI actions, saved AI actions, bulk `runAction` and `ai.saved_action` then answer `403 ai_agent_disabled`, and the Studio hides them.
- **POST `/p/:projectId/v1/agent/action/:dataset`**:
  - `dryRun` returns a proposal. `{ "apply": "<proposalId>" }` applies a previewed result, and `{ "discard": "<proposalId>" }` drops it. Proposals are stored, so a restart does not lose them.
  - `{ "apply": "<proposalId>", "paths": [...] }` writes only those fields of a suggestion that changes one existing document; the answer has `appliedPaths`. Paths that are not fields of the suggestion, or a suggestion that creates a document, answer `400 bad_request` (`details.fields` lists the fields).
  - Errors: `409 llm_not_configured`, `403 ai_disabled`, `403 ai_forbidden` and `402 ai_budget_exceeded`. Applying: `404 proposal_not_found` (someone else's or unknown), `409 proposal_decided` (applied or discarded already) and `410 proposal_expired` (after 30 minutes).
  - Every model call is in the [AI log](#project-ai-and-the-ai-log).
- **GET `/v1/projects/:projectId/agent/tools`**: Token limits and policies: [Tokens](projects.md#tokens).
- **PATCH, DELETE `/v1/auth/agent-tokens/:id`**: `PATCH` takes the fields of `POST`; `organizations` or `projects` replace the parts.
  - An organization that revoked the token stays revoked: connect again instead.
  - `DELETE` takes `dryRun` and `derived` for the [project tokens it created](organizations.md#project-tokens-a-token-created).
  - On a token that can administer afterwards, a `PATCH` that gives it more needs a [step-up confirmation](accounts.md#step-up-confirmation): the power to administer, a wider reach, a later or no expiry, more permissions or datasets, fewer approvals, another `types` or `projectDatasets`.
  - Narrowing it, a label or a rate limit needs none.

#### Credentials that can administer

A lasting credential that can administer something outlives the session that made it, a password change and "sign out everywhere".

- Creating one, or giving one more, is for a person who confirms it ([step-up confirmation](accounts.md#step-up-confirmation)). Agents and tokens get `403 studio_only`: tokens and agent connections are Studio only ([Agent boundaries](../permissions.md#agent-boundaries)).
- The administrators of what it reaches get a security notice: the instance admins for the instance and for any credential of an instance admin, an organization's administrators, a project's owners and admins.

These credentials can administer:
- A personal agent token (`POST`/`PATCH /v1/auth/agent-tokens`) with the instance scope, or whose permission cap keeps `admin` where you have admin (an owner, an admin, an organization administrator, an instance admin).
- An OAuth approval (`POST /v1/oauth/requests/:id/approve`) whose permissions include `admin` where you have it, or that gives an instance admin every project (`"*"`).
- An organization token with the `administrator` role (`POST /v1/organizations/:oid/tokens`), and fewer approvals for one (`PATCH`).
- A project API token with `admin` (`POST /v1/projects/:pid/tokens`), and fewer approvals for one (`PATCH`).

Credentials without admin (read, drafts, publishing, a developer role) need no step-up. A personal agent token or an OAuth connection of any kind sends its person a security notice.

#### Account recovery

These actions revoke every personal agent token and OAuth connection of the person (each grant with its access and refresh tokens, and authorization codes not yet exchanged), next to the sessions:

- `POST /v1/auth/reset-password`: always.
- `PATCH /v1/instance/users/:id` with `password`: always.
- `POST /v1/auth/sessions/revoke-others`: always. The current session stays.
- `POST /v1/instance/users/:id/sessions/revoke`: by default for a person; `{ "revokeAgentAccess": false }` keeps them. Agents get `403 studio_only`.
- `PATCH /v1/auth/me` with `password`: by default for a changed password; `{ "revokeAgentAccess": false }` keeps them. A first password keeps them unless `true`.

Each answer has the counts, and the tokens the person created that it kept:

```json
{
  "ok": true,
  "revoked": 3,
  "agentAccessRevoked": { "tokens": 1, "apps": 2 },
  "createdTokens": [{
    "kind": "project",
    "id": "tok_…",
    "label": "Website read",
    "prefix": "tsk_ab12…",
    "where": "Demo site",
    "createdAt": "2026-11-20T09:12:00.000Z",
    "url": "https://cms.example.com/admin/p/<projectId>/production/settings/api/tokens"
  }]
}
```

- `tokens` counts personal agent tokens, `apps` OAuth connections (MCP clients, `separe login`).
- `createdTokens` lists the active project, organization and instance tokens the person created (at most 50, newest first), with `url` where to revoke each. They are not revoked: they belong to the project, organization or server. The security notice lists them too.
- The same transaction ends the account's pending email change and its open sign-in links. A database error revokes nothing and answers `500 recovery_incomplete`.
- A request that creates a credential checks its session again right before it writes. When a recovery ended the session meanwhile (a slow upload, a step-up in between), it answers `401 session_revoked` and creates nothing.
- A revoked access token answers `401 invalid_token` on `/mcp`. A refresh token or a code issued before answers `invalid_grant` on `/oauth/token`.
- The person's security notice names the counts, and the action's activity record has `agentTokensRevoked` and `appsRevoked` in its details.
- Not revoked: two-factor setup and reset, disabling an account (its credentials stop while it is disabled; an OAuth client that refreshes meanwhile loses its grant), project, organization and instance tokens, custom AI agents. Why: [Security: Account recovery](../../self-hosting/security.md#account-recovery).
- `revokeAgentAccess` other than a boolean is `400 bad_request`.

**Roles that administer** follow the same rule, because their holder signs in and creates such credentials:

- owner or admin in a project: `POST`/`PATCH …/members`, `PATCH /v1/projects/:pid/members` in bulk, `POST …/invitations` and a new link of one;
- administrator of an organization: `POST`/`PATCH /v1/organizations/:oid/members`, bulk invitations with `projectRole` owner or admin, `PATCH /v1/organizations/:oid/members` in bulk, an invitation's new link;
- the administrator of a new organization: `POST /v1/organizations` with `administratorEmail`.

A person confirms it (members are Studio only: agents and tokens get `403 studio_only`; dry runs ask nothing), and the people in charge get a security notice. Other roles need no confirmation.

`POST /v1/oauth/requests/:id/approve` checks its body strictly. Anything else is `400 invalid_request`:

- `projectId` is a string;
- `projects` and `permissions` are lists of strings;
- `organizations` is `"*"` or a list of `{ id, projects?, permissions? }`.

The admin check reads the grant exactly as it is then issued.

### Server LLM

The server's LLM as set in **Server admin › AI**. Guide: [Server AI](../../guides/ai.md).

Agents read these routes and test models (`POST /v1/instance/ai/test`, `POST /v1/instance/ai/models`). Every change is Studio only: agents and tokens get `403 studio_only` ([Agent boundaries](../permissions.md#agent-boundaries)).

- Instance admins only.
- `401` for callers that are not a signed-in user (API, project and organization tokens).
- `403` for users who are not instance admins, organization administrators too.
- Responses are `Cache-Control: private, no-store`.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/ai` | S | instance admin | The server's LLM setting and what is in effect. |
| PATCH | `/v1/instance/ai` | S | instance admin | Change the setting. |
| DELETE | `/v1/instance/ai` | S | instance admin | Remove the saved setting and its keys: no LLM. → the `GET` view. Audited as `instance.ai_reset`. |
| POST | `/v1/instance/ai/test` | S | instance admin | One tiny call per model in effect. |
| POST | `/v1/instance/ai/models` | S | instance admin | A provider's model list, free, which also checks the key. |
| GET, PATCH, DELETE | `/v1/organizations/:oid/ai` | S | administrator | An organization's own connections. |
| POST | `/v1/organizations/:oid/ai/test` | S | administrator | Test them. |
| POST | `/v1/organizations/:oid/ai/models` | S | administrator | A provider's model list. |

- **`/v1/organizations/:oid/ai…`**: the same bodies and answers as the instance routes, for the [connections of an organization](../../guides/ai/projects.md#connections-of-an-organization).
  - `GET` adds `projects: [{ id, name, connection, source }]`: whose connection each project uses (`project`, `organization` or `instance`), and `privateAddresses`: whether a base URL may be a private address.
  - `budget` (`PATCH`): the [spending cap](../../guides/ai/projects.md#spending-cap) `{ limitUsd, period }` or `null`, in `settings.budget`. The instance route refuses it. `GET` adds `usage`, the cap's current period, shaped like the `usage` of `GET /v1/projects/:pid/ai`.
  - `POST …/test` answers `402 ai_budget_exceeded` once the cap is reached.
  - `DELETE` removes the connections, their keys and the cap. The projects use the server's connection again.
  - Organization administrators and instance admins; organization tokens read and test with that role. Members get `403`, people outside `404`.
  - A private base URL answers `422 invalid_llm_settings` unless the server allows private networks.
  - Audited as `organization.ai_updated` and `organization.ai_reset`. MCP: `get_settings { scope: "organization", section: "ai" }`, `test_ai { scope: "organization" }`.
- **GET `/v1/instance/ai`**: the setting and what is in effect. MCP: `get_settings { scope: "instance", section: "ai" }`.

  ```text
  { source: "stored" | "default", settings, secrets, effective, problem, providers, efforts,
    purposes, limits, updatedAt, updatedBy }
  ```

  - `settings`: `{ providers, models, purposes }`.
    - `providers` is `[{ id, kind, label, baseUrl, effort, headers: [name] }]`.
    - `models` is `[{ provider, model, vision, visionDetected, priceInput, priceOutput }]`, the main model first, then the fallbacks.
    - `purposes` is `{ assistant?: [models], translation?: [models] }`: a chain per purpose with the entries of `models`. A purpose left out uses `models` ([A model per purpose](../../guides/ai/models.md#a-model-per-purpose)).
  - `secrets`: `{ providers: { <id>: { apiKey: { set, hint, updatedAt }, headers: { <name>: { set, hint, updatedAt } } } } }`. Never a value.
  - `effective`: `{ available, provider, model, fallbacks, canSeeImages: true | false | null, chain, purposes }`.
    - Each `chain` entry:

      ```text
      { index, role: "main" | "fallback", providerId, provider, model, vision,
        visionSource: "manual" | "provider" | "unknown", cost: "provider" | "price" | null }
      ```

    - `purposes` is `{ <purpose>: { source: "purpose" | "default", chain } }`: what each purpose uses.
  - `purposes`: the purposes a chain can be set for, `[{ id: "assistant" | "translation", label, description }]`.
  - `providers`: the provider kinds, `[{ id, label, needsKey, needsBaseUrl, needsModel, defaultModel, defaultBaseUrl, description, vision, reportsCost, fields }]`.
  - `limits`: `{ providers: 8, models: 10, headers: 20 }`.
  - `source`: `stored` (saved in Server admin › AI) or `default` (no LLM).
  - `problem` (`{ code, message, hint }` or `null`): the saved setting cannot be used, for example a key sealed with another secret key.
- **PATCH `/v1/instance/ai`**: merges, and applies at once. Studio only for agents and tokens (`403 studio_only`). The body:
  - `providers` replaces the list, at most 8. Each is `{ id?, kind, label?, baseUrl?, effort?, headers? }`.
    - `id` is lowercase, with a default from the kind.
    - `kind` is `"anthropic"`, `"openai"`, `"openrouter"`, `"ollama"`, `"ollama-cloud"` or `"openai-compatible"`.
    - `baseUrl` is http(s), with no credentials and not link-local. It is required for `openai-compatible`.
    - `effort` is for Anthropic.
    - `headers: [name]` is for `openai-compatible`. Not `Host`, `Content-Length`, `Content-Type`, `Connection` and the like.
  - `models` replaces the list, at most 10, the main model first. Each is `{ provider: <id>, model, vision: true | false | null, priceInput, priceOutput }`. An empty `model` means Anthropic's default. Prices are USD per million tokens.
  - `secrets` is `{ <id>: { apiKey, headers: { <name>: <value> } } }`. `null` removes a secret. Left out, the saved value is kept while the provider's kind and base URL stay the same. Otherwise it is removed. A value with a line break or an environment reference (`env:NAME`) is `422 invalid_llm_settings`: paste the value itself.
  - `purposes` is `{ assistant?, translation? }`. A list (at most 10 entries of `models`) replaces that purpose's chain. `null` clears it, back to the default chain. A purpose left out keeps its chain. Each entry names an existing provider.

  `{ "providers": [] }` removes every provider and model. Any other key, such as a top-level `provider`, `model` or `apiKey`, is `422 invalid_llm_settings`, with the shape in the hint.

  Control fields:
  - `dryRun`, also `?dryRun=true`;
  - `verify: true`: one tiny structured call per model before saving.

  The answer is the `GET` view, plus `verify` (the test result below, or `null`). A dry run adds `dryRun: true` and `preview: { settings }`.

  Errors:
  - `422 invalid_llm_settings`, with `details.field` (such as `providers[1].baseUrl`, `models[0].model`, `purposes.seo` for an unknown purpose or `purposes.translation[0].provider`) and `details.missing`;
  - `422 llm_test_failed`, with `details.results` (and `details.purpose`, `details.purposes` when a purpose's model failed);
  - `400 secret_key_missing`.

  It is audited as `instance.ai_updated`, never with a value:

  ```text
  { provider, model, fields, apiKey: "set" | "removed" | "kept",
    secrets: ["<id>.apiKey:set", …], fallbacks, purposes, verified }
  ```
- **POST `/v1/instance/ai/test`**: MCP: `test_ai`.

  ```text
  {
    ok, provider, model, ms, usage, summary,
    results: [{
      index, role, providerId, provider, model, ok, ms, answer?, usage?,
      checks?: [{ id: "structured" | "tools" | "context", status: "ok" | "warn" | "unknown", message, fix? }],
      error?: { code, message, hint, response }
    }],
    purposes?: { <purpose>: { ok, provider, model, ms, usage, summary, results } }
  }
  ```

  - The first fields describe the main model. `ok` is false when a fallback failed.
  - `checks` is on the results of [Ollama](../../guides/ai/ollama.md#what-the-test-says) models. A `warn` does not make `ok` false.
  - `purposes` has the test of each purpose that has a chain of its own. `ok` covers them too.
  - Errors: `409 llm_not_configured`, and `422 llm_test_failed` when the main model of the default chain or of a purpose's chain failed (`details.results`, `details.purpose`).
- **POST `/v1/instance/ai/models`**: a provider's models. MCP: `list_ai_models`.
  - The body is `{ provider: "<saved id>" }`, or for a provider not saved yet:

    ```text
    { provider: { id?, kind, baseUrl?, headers? },
      secrets?: { apiKey, headers: { <name>: <value> } } }
    ```

  - Secrets left out come from the saved provider with the same id, kind and base URL.
  - `fresh: true` skips the cache (ten minutes).
  - The answer:

    ```text
    { provider, providerId, baseUrl, keyChecked, ms, count, note?,
      models: [{ id, name, vision, tools, priceInput, priceOutput, contextLength, structuredOutputs, efforts? }] }
    ```

  - `vision` and `tools` come from Anthropic, OpenRouter and Ollama, prices from OpenRouter. They are `null` when the provider does not say. `efforts` lists the reasoning efforts of an OpenRouter model that reasons by default.
  - Errors: `422 llm_models_unavailable` (`details.status`), `422 invalid_llm_settings` (no key), and `404 not_found` (no saved provider with that id).

A dry run that tests two OpenRouter models, from an instance admin's session:

```bash
curl -X PATCH "$SEPARE/v1/instance/ai?dryRun=true" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{
    "providers": [{
      "id": "openrouter",
      "kind": "openrouter"
    }],
    "models": [
      { "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5" },
      { "provider": "openrouter", "model": "google/gemini-3-pro" }
    ],
    "secrets": { "openrouter": { "apiKey": "sk-or-…" } },
    "verify": true
  }' | jq -c '.verify.results[] | {model, ok, ms, answer}'
```

Output:

```json
{"model":"anthropic/claude-sonnet-5-5","ok":true,"ms":930,"answer":"Hello! I am Claude Sonnet 5.5."}
{"model":"google/gemini-3-pro","ok":true,"ms":1210,"answer":"Hi, I am Gemini 3 Pro."}
```

### Project AI and the AI log

AI governance per project (`settings.ai`) and the log of every LLM call. Guide: [Server AI: Projects](../../guides/ai/projects.md#projects), [The AI log](../../guides/ai/projects.md#the-ai-log). Responses are `Cache-Control: private, no-store`.

`PATCH /v1/projects/:pid/ai` with `enabled`, `models`, `connection`, `budget` or `roles` is Studio only for agents and tokens (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)). Its other fields stay open to them.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/projects/:pid/ai` | S, T | `content:read` | `{ settings, effective, usage }`. |
| PATCH | `/v1/projects/:pid/ai` | S, T | `admin` or instance admin | Change any subset of the settings; `dryRun` (also `?dryRun=true`). |
| POST | `/v1/projects/:pid/ai/test` | S, T | instance admin | One tiny call per model of the project's saved set, or of a draft `{ models }` (validated like `PATCH`; `null` = the instance chain), without saving. |
| GET | `/v1/projects/:pid/ai/usage` | S, T | `admin`, `analytics:read` or instance admin | Totals for the period (default the last 30 days), under the [filters](#filters-of-the-ai-log). |
| GET | `/v1/projects/:pid/ai/calls` | S, T | `admin`, `activity:read` or instance admin | The AI log under the [filters](#filters-of-the-ai-log), newest first unless sorted. |
| GET | `/v1/projects/:pid/ai/calls/facets` | S, T | `admin`, `activity:read` or instance admin | The values of each dimension with their calls, under the other filters. |
| GET | `/v1/projects/:pid/ai/calls/:id` | S, T | `admin` or instance admin | One call with its body. |
| GET | `/v1/instance/ai/projects` | S | instance admin | Every project's AI state. |
| GET | `/v1/instance/ai/calls` | S | instance admin | The AI log of every project (the project route's filters, plus `project`). |
| GET | `/v1/instance/ai/calls/facets` | S | instance admin | The facets of every project's calls, `project` included. |
| GET | `/v1/instance/ai/calls/:id` | S | instance admin | One call of any project with its body. Activity: `ai.log_viewed`. |
| GET | `/v1/instance/ai/usage` | S | instance admin | Totals of every project (the project route's shape without `budget`, plus `byProject: [{ projectId, name, … }]`). |

#### Filters of the AI log

The calls, the facets and the usage take the same query parameters. Dimensions combine with AND; comma-separated values of one dimension are OR.

- **The period:** one of these, default the last 30 days.
  - `days`: the last N days (1–3650).
  - `range`: a preset, `24h`, `7d`, `30d`, `90d`, `1y`, `today`, `yesterday`, `thisMonth` or `lastMonth`. The calendar presets use `tz` (an IANA time zone, default UTC).
  - `from` and `to`: ISO dates or times. A date in `to` includes the whole day.
- **Dimensions:** `feature`, `model`, `provider`, `user`, `agent` and `status`, and `project` on the instance routes.
  - `feature`: `action`, `saved_action`, `assistant`, `translate`, `automation`, `digest` (a digest's AI summary), `plugin` (every plugin) or `plugin:<name>`.
  - `model` matches the model that answered or the one requested. `user` is a user id, a token id or part of the caller's name.
  - `status`: `ok`, `error`, `refused` or `budget`.
  - `project=(none)` is the server's own calls, outside any project.
  - `not.<dim>` leaves values out: `not.status=ok` is every failed call.
- **Ranges:** `cost` in US dollars and `latency` in milliseconds, as `a..b`, `a..` or `..b`. Calls without a known cost or latency are outside every range.

  ```text
  cost=0.05..        latency=10000..        cost=..0.001
  ```

- **Text:** `q` searches the call's metadata: id, feature, caller, model, provider, error, request, conversation and run ids. Never the prompt or the response.
- **One conversation or run:** `conversation=<conv id>` and `run=<run id or automation run id>`.
- **The list only:** `page`, `pageSize`, `sort` (`time`, `cost`, `latency` or `tokens`) and `order` (`desc` or `asc`). Calls without the sorted value come last.
- **The usage only:** `compare=previous` adds `previous`, the totals of the period of the same length before.
- **The facets only:** `dim` (comma-separated, default every dimension) and `limit` (values per dimension).

Errors: `400 bad_request` with a `hint`: an unknown `status`, `range`, `sort`, `order` or dimension, a malformed cost or latency range, `from` after `to`, and `project` on a project route.

- **GET `/v1/projects/:pid/ai`**: MCP: `get_settings { section: "ai" }`.
  - `settings`: `enabled`, `models`, `budget`, `roles`, `knowledge` (`sources`), `logRetentionDays` and `privateMedia`. The assistant's name and switch are its [agent](#instructions-agents-and-runs), how it answers is a [persona](#personas), and AI context is [instructions](../../guides/ai-instructions.md).
    - `models` is `null` (the instance chain), or model entries `[{ provider, model, vision, visionDetected, priceInput, priceOutput }]`.
    - `budget` is `{ limitUsd, period }` or `null`.
  - `effective`: `available`, `canUse`, `reason`, `message`, `hint`, `canConfigure`, `canConfigureInstance`, `isInstanceAdmin`, `source` (`project`, `organization` or `instance`: [whose connection answers](../../guides/ai/projects.md#which-connection-answers)) and `models`. Each model has `key`, `providerId`, `provider`, `model`, `vision`, `role` and `missing`.
  - `usage.paidBy` is `organization` while the organization's connection pays: the spend is then what the project spent on that connection. The organization's own [spending cap](../../guides/ai/projects.md#spending-cap) shows in `effective.reason` when it is reached.
  - For admins, `effective.organization` is `{ id, name, available, model, provider, working }`: whether the project's organization has a connection.
  - For admins, `effective` also has `instanceModels` and `connections` (`[{ id, kind, label, reportsCost, vision }]`).
  - `usage`: the budget's current period, `{ period, start, resetsAt, spentUsd, calls, limitUsd, remainingUsd, over }`. `limitUsd: null` means unlimited.
  - `instanceModels` and `connections` are only for project and instance admins.
- **PATCH `/v1/projects/:pid/ai`**: keys left out keep their value. MCP: `update_settings { section: "ai" }`; `enabled`, `models`, `connection` (`auto`, `organization` or `instance`), `budget` and `roles` are Studio only for agents and tokens (`403 studio_only`).
  - `enabled`, `models` and `budget` need an instance admin. Anyone else gets `403 forbidden`, with `details.fields` and a hint.
  - `logRetentionDays` is set on [Data retention](documents.md#data-retention). Here it may only repeat the value in effect: another value is `400 bad_request`, with a hint to `PATCH …/retention`.
  - `models` is `null`, or 1–10 entries `{ provider, model, vision?, priceInput?, priceOutput? }`. `provider` is a connection id of Server admin › AI, and `model` any model id it serves ([Project models](../../guides/ai/projects.md#project-models)).
  - `budget` is `null`, or `{ limitUsd, period }`. `period` is `day`, `week` or `month` (UTC). `limitUsd` runs from 0 (unlimited) to 1000000.
  - `roles` (built-in role names, and custom role ids or names), `knowledge` (existing datasets and document types) and `privateMedia` are the project admin's.
  - `assistant`, `contexts` and `suggestions` answer `400 invalid_ai_settings`, with a hint to what to use instead.
  - The answer is the `GET` view plus `changed`, the fields that changed. A dry run adds `dryRun: true` and `preview`, the settings.
  - Errors: `400 invalid_ai_settings` (`details.field`) and `403 forbidden`.
  - Activity: `ai.settings_updated`, with `details.fields`.
- **POST `/v1/projects/:pid/ai/test`**: MCP: `test_ai`.

  ```text
  { ok, provider, model, ms, usage, summary,
    results: [{ index, role, providerId, provider, model, ok, ms, answer?, usage?, error? }], source }
  ```

  - `422 llm_test_failed` when the main model fails, with every result in `details.results`.
  - `409 llm_not_configured` when no model has a connection.
  - `400 invalid_ai_settings`.
  - `403 forbidden` for anyone but an instance admin.
- **GET `/v1/projects/:pid/ai/usage`**: MCP: `get_ai_usage`.

  ```text
  {
    projectId, from, to, days,
    budget: { period, start, resetsAt, spentUsd, calls, limitUsd, remainingUsd, over },
    total, cacheHitRatio,
    previous: { from, to, label, total },
    byDay: [{ day, … }],
    byHour: [{ hour, … }],
    byModel, byFeature,
    byUser: [{ id, kind, label, … }],
    byConversation,
    byAgent: [{
      agentId, slug, name, kind, …totals, cacheHitRatio,
      prefixVersions: [{ prefixVersion, calls, tokensIn, tokensCached, first, last, cacheHitRatio }]
    }]
  }
  ```

  - `previous`: only with `compare=previous`. The totals of the period of the same length just before, under the same filters.
  - `byHour`: only for a period of 72 hours or less. `hour` is the UTC hour, `2026-12-10T09:00:00Z`.
  - `cacheHitRatio`: the provider's cached input tokens ÷ input tokens (`null` without input tokens). Providers that do not report cached tokens count as 0.
  - `byAgent`: the assistant, the AI actions agent and custom agents. `prefixVersions` are the hashes of the stable prompt and the tool definitions of their calls (`ai_calls.details.prefixVersion`), newest first. A new version with a lower ratio means an always-on instruction, the content model or a tool changed.

  Each group has `{ calls, tokensIn, tokensOut, tokensCached, costUsd, errors, refused, avgLatencyMs }`.
- **GET `/v1/projects/:pid/ai/calls`**: MCP: `list_ai_calls`.

  ```text
  {
    calls: [{
      id, ts, projectId, organizationId, dataset,
      principal: { kind, id, label, userId },
      feature, plugin, conversationId, messageId, automationRunId, agentId, runId, stepSeq, provider,
      connectionId, modelRequested, modelAnswered, fallback,
      tokens: { input, output, cached },
      costUsd, latencyMs, status: "ok" | "error" | "refused" | "budget", errorCode, errorMessage, requestId,
      details, hasBody
    }],
    total, page, pageSize, pages, sort, order
  }
  ```

- **GET `/v1/projects/:pid/ai/calls/facets`**: the values to filter by, with their calls under the other filters (a dimension's own filter is left out, so its other values stay visible).

  ```text
  {
    facets: {
      feature: [{ value, label, count }],
      user: [{ value, label, count, kind }],
      …
    },
    total
  }
  ```

  - `label`: the project's name, the agent's name or the caller's label. The server's own calls have `value: "(none)"` and `label: "Server"`.
  - `403 forbidden` without `admin` or `activity:read`; `401` without a session or token.
- **GET `/v1/projects/:pid/ai/calls/:id`**: MCP: `list_ai_calls { id }`. Activity: `ai.log_viewed`.

  ```text
  {
    call,
    body: {
      body: {
        request: { system, messages, tools, responseFormat, maxTokens },
        response: { output, toolCalls, stopReason, usage, model, provider } | { error }
      },
      bytes, truncated
    } | null
  }
  ```

  - The body is capped at 256 KB. Images appear as type and size. Keys are redacted.
  - `404 not_found` for a call of another project.
- **GET `/v1/instance/ai/projects`**: `models` is the server's chain, and `assistant` the assistant agent.

  ```text
  {
    models, connections,
    projects: [{
      id, name, organizationId, archived, enabled, models, budget, logRetentionDays, roles,
      assistant: { enabled, name },
      knowledge,
      spend: { period, start, resetsAt, spentUsd, calls, limitUsd, remainingUsd, over }
    }]
  }
  ```

The failed and refused calls of the last 7 days:

```bash
curl "$SEPARE/v1/projects/$PROJECT/ai/calls?range=7d&status=error,refused" \
  -H "Authorization: Bearer $TOKEN" \
  | jq -c '.calls[] | {ts, feature, principal: .principal.label, errorCode}'
```

Output:

```json
{"ts":"2026-11-14T09:12:03.120Z","feature":"action","principal":"Eva","errorCode":"ai_forbidden"}
```

The five most expensive calls of yesterday, without the assistant:

```bash
curl "$SEPARE/v1/projects/$PROJECT/ai/calls?range=yesterday&tz=Europe/Bratislava&not.feature=assistant&sort=cost&pageSize=5" \
  -H "Authorization: Bearer $TOKEN" \
  | jq -c '.calls[] | {feature, model: .modelAnswered, costUsd}'
```

### Instructions, agents and runs

[Instructions](../../guides/ai-instructions.md) at the levels instance, organization, project, dataset and agent. The routes also cover the prompt preview, the project's AI agents and the runs of the AI runtime. Part of the `ai` module: `404 module_disabled` while it is off. Every route answers `Cache-Control: private, no-store`. Writes take `dryRun` in the body or `?dryRun=true`: everything is checked, the budget included, and nothing is saved.

For agents and tokens, writing instructions and personas, and creating, changing and deleting AI agents, templates, recipes, goals and eval cases are Studio only (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)). Proposing an instruction, pausing agents, starting and managing runs, checking goals, running their fixes and running evals stay open to them.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET, POST | `/v1/instance/ai/instructions` | S | instance admin | The server's instructions. |
| GET, PUT, DELETE | `/v1/instance/ai/instructions/:id` | S | instance admin | One of them. |
| GET | `/v1/instance/ai/instructions/templates` | S | instance admin | Ready-made instructions. |
| PATCH | `/v1/instance/ai/instructions/built-in` | S | instance admin | Switch the built-in instruction. Activity: `ai.built_in_instructions_updated`. |
| GET, POST | `/v1/organizations/:oid/ai/instructions` | S, O | read: members; write: administrators | The organization's instructions. |
| GET, PUT, DELETE | `/v1/organizations/:oid/ai/instructions/:id` | S, O | read: members; write: administrators | One of them. |
| GET | `/v1/organizations/:oid/ai/instructions/templates` | S, O | members | Ready-made instructions. |
| PATCH | `/v1/organizations/:oid/ai/instructions/built-in` | S | administrators | Switch the built-in instruction. Activity: `ai.built_in_instructions_updated`. |
| GET, POST | `/v1/projects/:pid/ai/instructions` | S, T | read: `content:read`; write: `admin` | The project's own instructions and what it inherits. |
| GET, PUT, DELETE | `/v1/projects/:pid/ai/instructions/:id` | S, T | read: `content:read`; write: `admin` | One of the project's own. |
| GET | `/v1/projects/:pid/ai/instructions/templates` | S, T | `content:read` | Ready-made instructions. |
| PATCH | `/v1/projects/:pid/ai/instructions/built-in` | S | `admin` | Switch the built-in instruction. Activity: `ai.built_in_instructions_updated`. |
| GET | `…/ai/instructions/:id/versions` | as the prefix | the level's admins | The versions, newest first (at most 100). |
| POST | `…/ai/instructions/:id/restore` | as the prefix | the level's admins | `{ version, dryRun? }`: a new version with that version's content. |
| POST | `/v1/projects/:pid/ai/instructions/propose` | S, T | `content:write` (level `user`: a person's credential) | Propose an instruction; it waits as `pending` until a person accepts it. |
| POST | `/v1/projects/:pid/ai/instructions/:id/accept` | S | `admin`, a signed-in person | Accept a proposal, with edits. |
| POST | `/v1/projects/:pid/ai/instructions/:id/reject` | S, T | `admin` | Reject (delete) a proposal. |
| GET, POST | `/v1/auth/ai/instructions` | S | the person | Your preferences (level `user`) and the proposals for you. |
| PUT, DELETE | `/v1/auth/ai/instructions/:id` | S | the person | Change or delete one of your preferences. |
| POST | `/v1/auth/ai/instructions/:id/accept`, `/reject` | S | the person | Accept (a signed-in person only) or reject a proposal for you. |
| GET | `/v1/auth/ai/export` | S | the person | Your AI data as a JSON file. |
| GET | `/v1/instance/users/:id/ai/preferences` | S, T | instance admin | `?reason=`: a person's preferences and proposals. Recorded as `user.ai_preferences_read`; the person sees it. |
| POST | `/v1/projects/:pid/ai/prompt/preview` | S, T | `admin` | What a model receives on one surface, part by part. |
| GET | `/v1/projects/:pid/ai/agents` | S, T | `content:read` | The project's AI agents. |
| POST | `/v1/projects/:pid/ai/agents` | S, T | `admin` | Create a custom agent (`agents` module). |
| GET, PUT, DELETE | `/v1/projects/:pid/ai/agents/:id` | S, T | read: `content:read`; write: `admin` | One agent, by id or slug. |
| GET, PUT | `/v1/projects/:pid/ai/agents/pause` | S, T | read: `content:read`; write: `admin` | The project's kill switch. |
| GET, PUT | `/v1/organizations/:oid/ai/agents/pause` | S, O | read: members; write: administrators | The organization's kill switch. |
| GET, POST | `/v1/organizations/:oid/ai/agent-templates` | S, O | read: members; write: administrators | The organization's agent templates (`agents` module). |
| GET, PUT, DELETE | `/v1/organizations/:oid/ai/agent-templates/:id` | S, O | read: members; write: administrators | One template, by id or slug. |
| GET | `/v1/projects/:pid/ai/agent-templates` | S, T | `admin` | The templates this project can copy, and the ready agents. |
| POST | `/v1/projects/:pid/ai/agents/from-template` | S, T | `admin` | Create a custom agent from a template or a ready agent. |
| POST | `/v1/projects/:pid/ai/agents/:id/update-from-template` | S, T | `admin` | Take the template's current fields into a copy; the project's overrides stay. |
| GET | `/v1/projects/:pid/ai/recipes`, `/v1/projects/:pid/ai/recipes/:id` | S, T | `admin` | The workflow recipes, with what the project has already. |
| POST | `/v1/projects/:pid/ai/recipes/:id/install` | S, T | `admin` (and `automations:write`) | Install a recipe: its agents (off) and its automation (a draft). |
| GET, POST | `/v1/projects/:pid/ai/agents/:id/goals` | S, T | `admin` | The standing goals of a custom agent (`agents` module). |
| GET, PUT, DELETE | `/v1/projects/:pid/ai/agents/:id/goals/:goal` | S, T | `admin` | One goal with its newest reports. |
| POST | `/v1/projects/:pid/ai/agents/:id/goals/:goal/check` | S, T | `admin` | Check a goal now: a report, no writes. |
| GET | `/v1/projects/:pid/ai/agents/:id/goals/:goal/reports/:report` | S, T | `admin` | One report with all its documents. |
| POST | `/v1/projects/:pid/ai/agents/:id/goals/:goal/fix` | S, T | `admin` and `ai:use` | Run the fixes of a report as proposals. |
| GET, PUT | `/v1/instance/ai/agents/pause` | S | instance admin | The server's kill switch. |
| GET | `/v1/projects/:pid/ai/runs` | S, T | your runs; `admin`: every run | The project's AI runs, newest first. |
| POST | `/v1/projects/:pid/ai/runs` | S, T | `ai:use` | Start a background run (`agents` module). |
| GET | `/v1/projects/:pid/ai/runs/:id` | S, T | the starter, or `admin` | One run with its steps. |
| GET | `/v1/projects/:pid/ai/runs/:id/events` | S, T | the starter, or `admin` | The run's progress as Server-Sent Events. |
| POST | `/v1/projects/:pid/ai/runs/:id/cancel` | S, T | the starter, or `admin` | Cancel an active run. |
| POST | `/v1/projects/:pid/ai/runs/:id/pause` | S, T | `content:read`; the starter, or `admin` | Pause an active run. |
| POST | `/v1/projects/:pid/ai/runs/:id/resume` | S, T | `content:read`; the starter, or `admin` | Resume a paused run. |
| POST | `/v1/projects/:pid/ai/runs/:id/continue` | S, T | `ai:use`; the starter, or `admin` | Go on with a run that stopped at a limit. |
| POST | `/v1/projects/:pid/ai/runs/:id/take-over` | S, T | `content:write`; the starter, or `admin` | End a run and take over its work. |
| POST | `/v1/projects/:pid/ai/runs/:id/revert` | S, T | `content:write`; the starter, or `admin` | Undo what a finished run wrote, or one step of it. |
| GET, POST | `/v1/projects/:pid/ai/runs/:id/replay` | S, T | `content:read`; the starter, or `admin`; POST also `ai:use` | Replay a finished run as a new run. |

The `versions` and `restore` routes exist under all three prefixes (`/v1/instance/ai/instructions/:id/versions`, `/v1/organizations/:oid/ai/instructions/:id/restore`, `/v1/projects/:pid/ai/instructions/:id/versions`, and so on).

**An instruction:**

```text
{
  id, slug, title, description, body, level: "instance" | "organization" | "project" | "dataset" | "agent",
  scopeId, organizationId, projectId, dataset, agentId, agent?, activation: "always" | "auto" | "on_request",
  appliesTo: { surfaces?, types?, fields?, locales?, personas? },
  locked, replaces, enabled, status, origin: "person" | "code" | …, version, chars, tokensEst, createdBy,
  updatedBy, createdAt, updatedAt, state?, hiddenBy?, userId, lastUsedAt, expiresAt, expired,
  proposal: { by, byLabel, via, agent, runId, threadId, projectId, reason, at } | null
}
```

- **`level: "user"`**: a person's own preference (`scopeId` and `userId` are the person's, `projectId` is null). Always on, no `replaces`, at most 2,000 characters each, 20 per person and 4,000 always-on characters together (`422 ai_instructions_too_large`).
- **`expiresAt`**: an ISO date or date-time (a date means the end of that day, UTC), or null. After it the instruction is in no prompt (`expired: true`, state `expired`). Changing only `expiresAt` makes no new version.
- **`lastUsedAt`**: when it was last in a compiled prompt or read by slug (`list_ai_instructions { slug }`, the assistant's `read_instruction`; written at most every ten minutes per instruction; the preview does not count).
- **`status: "pending"`** with **`proposal`**: proposed by an agent or the assistant (`origin: "agent"`); in no prompt until accepted; deleted 30 days after it was proposed (its `expiresAt`).
- **`slug`**: 1 to 48 lowercase letters, digits and `-`, unique in its scope. From the title when left out. It cannot change.
- **`title`** 1 to 80 characters, **`description`** at most 500 (required for `on_request`), **`body`** Markdown, at most 8,000 characters (`on_request` 32,000).
- **`appliesTo.surfaces`**: `assistant`, `agent_run`, `action`, `automation`, `translation`, `plugin`, `mcp`. Left out: every one but `automation`. An `auto` instruction needs `types`, `fields` or `locales`.
- **`appliesTo.personas`**: persona ids ([Personas](#personas)): the instruction applies only while the assistant answers as one of them.
- **`locked`**: instance and organization only. **`replaces`**: the slug of an inherited instruction. With `enabled: false` it switches that one off here.
- **`origin`**: who saved it (`person`, `agent`, `platform`). The settings file's `ai.instructions` saves through these routes, so its instructions are edited like any other.
- **`state`** (in lists): `active`, `replaced`, `switched_off`, `disabled` or `pending`, with `hiddenBy`.

**The routes:**

- **GET `/v1/instance/ai/instructions`**, **GET `/v1/organizations/:oid/ai/instructions`**: `{ level, scopeId, instructions, builtIn }`.
- **GET `/v1/projects/:pid/ai/instructions?dataset=&agent=&level=`**: `{ projectId, dataset, agent, instructions, inherited, budget, builtIn }`. `instructions` are the project's own (levels `project`, `dataset` and `agent`), `inherited` the instance's and its organization's, each with its `state` as the given dataset and agent see it. `level` is `project`, `dataset` or `agent`.
  - `budget` measures the always-on instructions of every prompt of the project (each dataset, agent and surface): `{ limit, over: [{ projectId, dataset, agent, surface, chars }], worst, largest }`. `over` lists the prompts over the 24,000 characters (at most 20), `worst` is the largest of them, `largest` the largest prompt also when all are within the budget.
- **GET `/v1/organizations/:oid/ai/instructions`** adds `inherited`: the server's instructions the organization inherits, with their state, read-only there.
- **`builtIn`** in every list: the instructions Separe brings, `[{ slug, title, version, body, surfaces, enabled, switchSource, stored, chars, tokensEst }]`. The only one is `write-like-a-person`. `switchSource` is the level that decided: `default`, `instance`, `organization` or `project`. `stored` is this level's own decision, or null. Guide: [Write like a person](../../guides/ai-instructions.md#write-like-a-person).
- **PATCH `…/built-in`**: `{ "write-like-a-person": true | false | null, dryRun? }`; `null` removes the level's decision. Answers `{ builtIn, changed, dryRun? }`. Turning on what a level above keeps off answers `409 switched_off_above`.
- **GET `…/templates`**: `{ templates: [{ id, title, description, icon, body, activation, appliesTo }] }`. In a project that has a document type the text is for, `activation` is `auto` with that type. Send `title`, `body`, `activation` and `appliesTo` to `POST` to add one. MCP: `list_ai_instructions { templates: true }`.
- **POST** (any prefix): the fields above. The project route also takes `level` (`project`, the default; `dataset` with `dataset`; `agent` with `agent`, an id or slug). Answers `201 { instruction, created: true, warnings }`, or `200` with `dryRun: true`.
- **PUT `…/:id`**: the fields to change. The others keep their value, and fields of the `GET` shape are ignored. Answers `{ instruction, created: false, warnings }`. An unchanged save makes no new version.
- **DELETE `…/:id`**: `{ deleted: true, id, slug }`. `?dryRun=true` answers `{ dryRun: true, deleted: false, instruction }`.
- **GET `…/:id/versions`**:

  ```text
  {
    id, slug, version,
    versions: [{
      instructionId, version, title, description, body, activation, appliesTo, locked, enabled, replaces,
      savedBy, savedAt
    }]
  }
  ```
- **POST `…/:id/restore`**: `{ version, dryRun? }`. The same answer as `PUT`.
- `warnings` may hold:
  - `ai_instruction_replaces_nothing`: `replaces` names no inherited instruction yet.
  - `ai_instructions_over_budget`, on an instance or organization save (`details.projects`: `[{ id, name }]`, and the message names them). The save is never refused for a project's budget: those projects' prompts leave out their most specific always-on instructions that no longer fit.
- The project route lists dataset instructions only for the datasets the caller may read; `?dataset=` of another answers `403 forbidden`.
- Errors: `400 invalid_ai_instruction` (`details.field`), `404 ai_instruction_not_found`, `404 ai_instruction_version_not_found`, `409 ai_instruction_slug_taken`, `409 ai_instruction_locked`, `409 ai_instruction_limit` (100 per scope) and `422 ai_instructions_too_large` (`details.surfaces`).
- Activity: `ai.instruction_created`, `ai.instruction_updated`, `ai.instruction_deleted` and `ai.instruction_restored`, with the id, slug, level, version and length, never the text.

**Proposals and your preferences** ([guide](../../guides/ai-instructions.md#proposed-instructions)):

- **POST `/v1/projects/:pid/ai/instructions/propose`**: answers `201 { instruction, created, warnings, review }` with `status: "pending"`. MCP: `propose_instruction`. The body:

  ```text
  { level?: user | project | dataset | agent, dataset?, agent?, title, body, slug?,
    description?, activation?, appliesTo?, reason?, dryRun? }
  ```

  - `level` `project` (default), `dataset` and `agent` need `content:write`; `user` proposes for the person the caller acts for (a project token acts for nobody: `403 forbidden`).
  - Refused:
    - `422 ai_proposal_personal_data`: an email address, a phone number, a bank account number (`details.problems`);
    - `422 ai_proposal_unknown_host`: a link to a host the project does not know (`details.hosts`);
    - `400 invalid_ai_instruction`: `locked`, `replaces`, `enabled` or `expiresAt` in the body;
    - `422 invalid_ai_instruction`: a body over 2,000 characters;
    - `409 ai_proposal_limit`: 20 pending per scope.
- **POST `/v1/projects/:pid/ai/instructions/:id/accept`**: the edits, checked like a save (the budget included). Answers `{ instruction, created: false, warnings }` with `status: "active"`. The body:

  ```text
  { slug?, title?, description?, body?, activation?, appliesTo?, enabled?, expiresAt?, dryRun? }
  ```

  - Project admins, and only a person: an agent credential or a token answers `403 ai_proposal_needs_person`.
  - `409 ai_instruction_not_pending` for an active instruction.
- **POST `…/:id/reject`**: `{ reason? }` → `{ rejected: true, id, slug }`. Project admins (tokens too).
- **GET `/v1/auth/ai/instructions`**: `{ instructions, proposals, adminReads, limits: { perPerson, body, alwaysChars, proposalDays } }`. Also for a person's agent credential. `adminReads`: the last 20 reads by instance admins, newest first, each `{ at, by, via, reason }` (`via`: the agent's credential when an agent read them).
- **GET `/v1/instance/users/:id/ai/preferences?reason=`**: instance admins, in a Studio session (agents: `403 studio_only`). Not while seeing Separe as another user. `reason` is 3 to 300 characters (`400 bad_request` with `details.field: "reason"`); `404 not_found` for an unknown user.

  ```text
  { user: { id, email, name }, instructions, proposals, adminReads }
  ```

  Each read is recorded as `user.ai_preferences_read` on the person (`details.reason`, `preferences`, `proposals`). Project and organization admins, tokens and the person themself get `403`.
- **POST `/v1/auth/ai/instructions`**, **PUT `…/:id`**: the fields of an instruction (`title`, `body`, `appliesTo.surfaces`, `enabled`, `expiresAt`, `dryRun`). A signed-in person only (`403 forbidden` for an agent credential). `warnings` may hold `ai_preference_personal_data` and `ai_preference_unknown_host`: saved anyway. A PUT on a proposal answers `409 ai_instruction_pending` (accept it instead).
- **DELETE `/v1/auth/ai/instructions/:id`**, **POST `…/:id/reject`**: also a person's agent credential. **POST `…/:id/accept`**: a signed-in person only.
- **GET `/v1/auth/ai/export`**: a file (`Content-Disposition: attachment`). Recorded as `user.ai_data_exported`.

  ```text
  { exportedAt, userId, preferences, proposals, adminReads, proposed, feedback,
    threads: [{ id, projectId, dataset, title, messages: [{ role, content, createdAt }] }] }
  ```

  `proposed` holds the project instructions you proposed, through the Studio or an agent credential of yours. Deleting your account deletes the open ones.
- Activity: `ai.instruction_proposed`, `ai.instruction_accepted` (`details.edited`), `ai.instruction_rejected` (`details.reason`) and `ai.instruction_expired`.
- Another person's instructions of level `user` answer `404 ai_instruction_not_found`.
- Proposals are for project admins: for other callers `GET /v1/projects/:pid/ai/instructions` leaves pending instructions out (`GET …/:id` answers `404`), and `proposal` of an accepted one is only `{ via, at, agent }`. `byLabel` is the proposer's name or `A member`, never an email address.
- The host check also reads bare host names (`collector.example.net/in`), hidden dots (`evil[.]com`, `evil (dot) com`), `hxxps://` and full-width characters.

**POST `/v1/projects/:pid/ai/prompt/preview`**: `{ surface?, agent?, dataset?, documentId?, location?, asUser? }`. Calls no model. MCP: `preview_ai_prompt`.

```text
{
  surface,
  agent: { id, slug, name } | null,
  segments: [{
    id: "platform" | "style" | "locked" | "agent" | "inherited" | "catalog" | "model", title, text, cache, chars,
    tokensEst,
    sources: [{ level, id, slug, title, version, locked? }]
  }],
  context: [{ id: "auto" | "location" | "document" | "now", title, text, chars, tokensEst, sources }],
  tools: [{ name, title, group }],
  totals: { chars, tokensEst, alwaysChars, alwaysCharsBefore, limit },
  warnings, prefixVersion, system, chars,
  dropped: [{ level, id, slug, title, version }],
  hidden: [{ level, id, slug, title, version, reason, by? }],
  mcp?: { chars, initialize, skills }
}
```

- `dropped`: always-on instructions left out because the prompt was over the 24,000-character budget. `totals.alwaysChars` is the always-on size after dropping them, `totals.alwaysCharsBefore` the size before (equal when nothing was dropped).
- `hidden`: instructions the request reaches that are not in this prompt. `reason` is `replaced`, `switched_off` (`by` names the instruction that hides it), `disabled`, `pending`, `other_surface`, `other_persona` (limited to personas that are not picked) or `no_match` (an auto instruction whose conditions the task does not match).
- `surface`: `assistant` (the default), `agent_run`, `action`, `automation`, `translation`, `plugin` or `mcp`.
- `agent`: an agent's id or slug. `agent_run` needs a custom agent (the `agents` module): its run's prompt and tools, as the runner compiles them. Without one, with a built-in agent or with `asUser`, `400 bad_request`.
- `location` (assistant): where the person is, as a turn takes it ([The person's location](#the-persons-location)).
- `asUser`: a user id or email address: the prompt as that member gets it. `404 not_found` for an unknown account and for one that is no member alike.
- `warnings` may hold `ai_instructions_dropped`: always-on instructions left out over the budget.
- `prefixVersion` changes when the cached part (the stable segments and the tool names) changes.

**Agents.** Every project has the built-in agents `assistant` (the Studio assistant) and `actions` (AI actions and saved actions), and `digest` (the [AI summary of digests](../../guides/digests.md#ai-summary)) while the notifications module is on. With the `agents` [module](../../self-hosting/modules.md#ai-agents-agents), project admins add custom agents that work in the background. Guide: [Custom AI agents](../../guides/custom-agents.md). MCP: `list_ai_agents` and `set_ai_agents_paused` (pausing). Creating, changing, deleting and resuming agents is Studio only ([Agent boundaries](../permissions.md#agent-boundaries)).

```text
{
  agent: {
    id, slug, name, description, icon, kind: "assistant" | "actions" | "custom", builtin, enabled, identity,
    tools: { toolsets, allow?, deny? },
    scope: { datasets?, types?: { read?, write? } },
    models, autonomy: "suggest" | "approve" | "auto", requireApproval,
    trust: { "<tool or group>": "propose" | "notify" | "silent" },
    quietHours: { from, to, timezone } | null,
    budget: { limitUsd, period } | null,
    limits: {
      maxSteps, maxToolCalls, maxOutputTokens, maxRunMinutes, maxWritesPerRun, runsPerDay, maxRunUsd
    },
    role: "viewer" | "contributor" | "editor" | null,
    owner: { kind, id, label } | null,
    paused: { code, message, at } | null,
    credential: { id, label } | null,
    instructions?, version, createdAt, updatedAt
  }
}
```

- **GET `/v1/projects/:pid/ai/agents`** (`content:read`): `{ agents, module: { agents }, paused }`. Custom agents are listed only while the `agents` module is on. `paused` is the kill switch that stops every agent run here, or `null`.
- **GET `/v1/projects/:pid/ai/agents/:id`**: `{ agent }`. A custom agent also has `spend`:

  ```text
  { period, start, resetsAt, spentUsd, reservedUsd, runs, limitUsd, remainingUsd }
  ```

  and `toolList`: how many tools its runs are offered, the cap, and the tools its toolsets, `allow` and `deny` add beyond the cap (cut by name):

  ```text
  { offered, max: 80, leftOut: [names] }
  ```

  and `abilities`: what it does alone, what it asks a person first and what it cannot do, computed by the function that decides the calls of its runs ([How much may it do alone?](../../guides/custom-agents.md#how-much-may-it-do-alone)). A create, an update and their dry runs answer it too:

  ```text
  { list: [{ id, title, outcome: "can" | "asks" | "cannot", by, via?, notify?, after?: { outside?, team? }, except?: [{ tool, title, outcome }] }],
    unreadable: [{ type, title, form }] }
  ```

  and `activity`: what it did, from the runs you may read (project admins: every run of the agent; others: the runs they started). The last 7 days, and its latest five runs of any age with their report line ([What an agent did](../../guides/custom-agents.md#what-an-agent-did)):

  ```text
  { days: 7, runs, active, succeeded, failed, stopped, cancelled, successRate, costUsd,
    recent: [{ id, status, stopped, trigger, task, costUsd, createdAt, finishedAt, dryRun, report: { outcome, line } }] }
  ```

  `successRate` counts the finished runs only (`null` without one). `stopped`: the failed runs that stopped at a limit.

- **POST `/v1/projects/:pid/ai/agents`** (admin, `agents` module): create a custom agent. `?dryRun=true` checks it and saves nothing. Answers `201 { agent, created }`.

  ```json
  {
    "name": "SEO reviewer",
    "slug": "seo-reviewer",
    "role": "contributor",
    "instructions": "Check the meta title and description of each post.",
    "tools": { "toolsets": ["core"] },
    "autonomy": "approve",
    "budget": { "limitUsd": 2, "period": "day" },
    "enabled": true
  }
  ```

  - `tools` picks toolsets, with `allow` (tool names) and `deny` (tool names, policy groups or `writes`). `decide_task` and `call_tool` are never offered, and `call_api` is limited to the agent's toolsets ([The HTTP API for agents](../../guides/custom-agents.md#the-http-api-for-agents)).
  - New agents start off, with autonomy `approve`, `requireApproval` `["content.publish", "admin", "media", "automations"]`, a budget of 5 USD a day and the per-run limits `{ maxSteps: 40, maxToolCalls: 120, maxOutputTokens: 12000, maxRunMinutes: 20, maxWritesPerRun: 20, runsPerDay: 20, maxRunUsd: 0.5, maxDelegations: 3 }`.
  - The agent gets its own credential: a project token with the agent's `role`, datasets, type scope and [write scope](../permissions.md#write-scope) (`scope: { datasets?, types?, writeScope? }`). With a write scope, the agent's read has `writeLimit`, the limit in words, and `warnings`. It has no usable secret, is not listed under tokens and cannot be changed or deleted as a token (`409 agent_credential`).
  - Its role and scope must stay within your own access (`403 ai_agent_exceeds_owner`). You become its owner.
  - `autonomy: "auto"` needs `role: "editor"` (`422 ai_autonomy_not_allowed`). `models` is for instance admins only.
  - `instructions` is the agent's always-on text (an agent-level instruction, at most 8,000 characters).
- **PUT `/v1/projects/:pid/ai/agents/:id`** (admin): a built-in agent changes `description` and `enabled`, and `assistant` its `name` (the others' names are fixed); other fields answer `422 ai_agent_setting_unavailable`. A custom agent changes every field but `slug`. Answers `{ agent, changed }`.
  - Changing the role, scope or autonomy, or turning the agent on, makes you its owner.
  - Turning a custom agent off ends its queued and waiting runs at once; a working run stops before its next step.
- **DELETE `/v1/projects/:pid/ai/agents/:id`** (admin, `?dryRun=true`): `{ deleted, agent }`. The credential and the agent's instructions go with it, active runs are cancelled, finished runs stay readable. Built-in agents answer `409 ai_agent_builtin`.
- **PUT `/v1/projects/:pid/ai/agents/:id` `{ enabled }`** is the agent's kill switch → `{ agent, changed }`.
  - The actions agent off: AI actions, saved AI actions, bulk `runAction` and the `ai.saved_action` step answer `403 ai_agent_disabled` before any model call.
  - The assistant off: its routes answer `403 ai_assistant_disabled` (instance admins keep it).
- An unknown agent answers `404 ai_agent_not_found`. A credential that belongs to an agent never creates, changes or deletes agents (`403 self_modification`). Activity: `ai.agent_created`, `ai.agent_updated`, `ai.agent_deleted`, `ai.agent_paused`.
- The ask-first list (`requireApproval`, united with the starting credential's policy) holds calls at `approve` and `auto` alike. A held call is approved only by a person who could make it: every permission it needs (its tool's, its policy group's, `content:publish` for a delete) in its dataset and type ([Custom AI agents](../../guides/custom-agents.md#autonomy-and-approvals)).
- `autonomy` has a floor fixed in code, at every level. These always wait for a person:
  - deletes, also inside `run_document_actions`, `mutate` and bulk trash; release deletes; discarding a never-published draft;
  - members, tokens, agents and other admin changes;
  - snapshots and copies to another server;
  - organization and instance settings;
  - AI configuration: instructions, their restores and locks, AI settings, agent runs;
  - tools that send data out (`upload_asset` from a URL, `send_test_email`, `run_automation`, attachments by URL, …) after the run read private content or text from outside (form submissions, comments, fetched URLs, imports), and publishing after text from outside ([Untrusted content](../../guides/custom-agents.md#untrusted-content)).

  Inside a run the write pipeline refuses a delete of a document that no person approved (`403 ai_floor`).

**Organization agent templates** (`agents` module). An organization's administrators define custom agents once; project admins copy them. A copy is an agent of the project, not a link ([Organization templates](../../guides/custom-agents.md#organization-templates)).

- **GET|POST `/v1/organizations/:oid/ai/agent-templates`**: read by who sees the organization, written by its administrators (`dryRun`). `GET` answers `{ templates }`, with `copies` (projects' agents copied from it) for administrators.

  ```json
  {
    "slug": "brand-writer",
    "name": "Brand writer",
    "role": "contributor",
    "tools": { "toolsets": ["core"] },
    "instructions": "Write in the house style.",
    "instructionsLocked": true
  }
  ```

  - The fields are an agent's (`slug`, `name`, `description`, `icon`, `role`, `tools`, `autonomy`, `requireApproval`, `budget`, `limits`, `instructions`) plus `instructionsLocked`. `scope`, `models` and `enabled` are set per project, on the copy (`400 invalid_ai_agent_template`).
  - At most 50 templates per organization (`409 ai_agent_template_limit`). A taken slug answers `409 ai_agent_template_slug_taken`.
- **GET|PUT|DELETE `/v1/organizations/:oid/ai/agent-templates/:id`**: one template, by id or slug. A change is a new `version`; copies keep what they copied until a project admin updates them. `PUT` merges `limits` with the stored ones (one limit changes, the others stay). `DELETE` (`?dryRun=true`) answers `{ deleted, copies }`: the copies stay as agents of their projects. Unknown: `404 ai_agent_template_not_found`.
- **GET `/v1/projects/:pid/ai/agent-templates`** (admin): `{ templates, builtIn }`. `templates` are those of the project's organization. `builtIn` are the ready agents: `{ id, title, description, icon, category, steps, params, issues, agent? }`.
  - Each param has its `options` and `value` (this project's default). A type param defaults to a type with the fields the template prefers, else its preferred type, else the type with the most documents.
  - `issues` lists a param that has no default in this project. `agent` (`role`, `autonomy`, `toolsets`, `writes`) is what the defaults create.
- **POST `/v1/projects/:pid/ai/agents/from-template`** (admin): `{ template, slug?, name?, enabled?, dryRun? }` → `201 { agent, created, template }`.
  - A ready agent (`template` is a `builtIn` id that no organization template has as id or slug) takes `params` too, and only these fields (`400 bad_request` names another).
  - Its params are checked against this project: `422 invalid_template_params` with `details: { template, issues: [{ param, message, hint? }] }`.
  - Its slug is the template's or the next free one (`seo-reviewer-2`). The answer has `template: { id, source: "built-in", title }` and the `params` used. Activity: `ai.agent_template_copied` with `details.builtIn: true`.
  - The copy starts off unless `enabled: true`. Its role must stay within your access (`403 ai_agent_exceeds_owner`); its `template` names `templateId`, `organizationId`, `slug`, `version` and `locked`.
  - Change the rest (scope, limits, budget) on the agent afterwards.
- **POST `/v1/projects/:pid/ai/agents/:id/update-from-template`** (admin, `{ take?, dryRun? }`): takes the template's current description, icon, role, tools, autonomy, ask-first list, budget, limits and instructions into the copy. A field the project changed since its copy (or last update) is kept unless `take` names it (`["budget", …]` or `"all"`); locked instructions are always taken → `{ from, to, locked, changes: [{ field, project, template, action: "take" | "keep", why }], taken, kept, instructionsChanged, changed, agent }` (the dry run's `agent` is the agent as it would be). The agent's own checks apply (`403 ai_agent_exceeds_owner`, `422 ai_autonomy_not_allowed`). A custom agent made in the project answers `409 ai_agent_not_from_template` ([the rule](../../guides/custom-agents.md#organization-templates)).
- **Lock.** While a copy's template exists and has `instructionsLocked: true`, the copy's instructions change only with update from template. `PUT …/ai/agents/:id` with `instructions` and the instruction routes (change, delete, restore or `replaces` its `agent-instructions`) answer `409 ai_instruction_locked`. The project adds instructions of its own to the agent next to them.
- Activity: `ai.agent_template_created`, `ai.agent_template_updated`, `ai.agent_template_deleted`, `ai.agent_template_copied`. MCP: `call_api` with these routes.

**Workflow recipes** (`agents` module). A recipe is a ready team of custom agents, and for some an automation that runs them in turn ([Workflow recipes](../../guides/custom-agents.md#workflow-recipes)).

- **GET `/v1/projects/:pid/ai/recipes`** (admin): `{ recipes }`. Each has `id`, `title`, `description`, `steps`, `agents` (`slug`, `name`, `role`, `exists`) and `automation` (`id`, `exists`, or null). `GET …/recipes/:id` adds `definition`: the agents and the automation it creates.
- **POST `/v1/projects/:pid/ai/recipes/:id/install`** (admin, `{ dryRun? }`) → `201 { recipe, installed, agents, automation, next }`.
  - Agents the project lacks are created off, with autonomy `approve`. Each stays within your access, like any agent you create.
  - An agent or automation with the same slug or id is kept as it is (`status: "exists"`).
  - A recipe with an automation needs the `automations` module and `automations:write`; the automation is saved as a draft, not enabled.
  - Every part is checked before anything is written. An agent's own credential is refused (`403 self_modification`). Unknown recipe: `404 ai_recipe_not_found`.
- Recipes: `research-write-review` (researcher, writer and reviewer agents; an automation with a topic input, three `ai.agent` steps and an editor's approval) and `editor-in-chief` (the same three agents and an agent that delegates to them).
- Activity: `ai.recipe_installed`, plus the usual `ai.agent_created` and `automation.saved`. MCP: `call_api` with these routes.

**Standing goals** (`agents` module). A goal of a custom agent is a plain statement with a check that finds the documents missing it. Checks are dry runs: a report, no writes, no model call. The fixes run as proposals ([Standing goals](../../guides/custom-agents.md#standing-goals)). Project admins only; `:id` is the agent's id or slug, a built-in agent answers `422 ai_agent_not_runnable`, and an agent's own credential `403 self_modification`.

**A goal:**

```text
{
  id, agent: { id, slug, name }, title, check, fix, dataset, schedule, events, enabled, mode: "dry_run",
  nextCheckAt, lastCheckedAt, pending, createdAt, updatedAt, lastReport
}
```

- `check`: `{ kind: "query", filter, types?, rules?, match? }`, or `{ kind: "validation" | "references" | "translations", types? }`. `translations` needs types with document-level translation.
- `rules`: `[{ field, op, value? }]` (at most 10, with `types`), and `match`: `any` (default) or `all`. Send `rules` or `filter`; rules are compiled to `filter` ([Rules](../../guides/custom-agents.md#rules)). A filter may use `$daysAgo_<n>`, the time n days before the check.
- `schedule`: `{ everyMinutes }` (at least 60) or `{ cron, timezone? }`, or null. `events`: `document.published`, `asset.uploaded`.
- `enabled` (default `false`): checked on its schedule and events while the agent is on. `pending`: an event marked it for the next check.
- `lastReport`: the newest report in short, with `sample` (its first 5 documents).

**A report:**

```text
{
  id, goalId, trigger: "schedule" | "event" | "manual", status: "ok" | "error", examined, missing, dataset, ms,
  documents: [{ id, type, title, why? }], truncated, error, plan, estimate, fixRunId, fix, createdAt
}
```

- `documents`: the documents that miss the goal, at most 200 (`truncated` when there were more).
- `plan`: `{ autonomy: "suggest", batch, documents, runs, task, summary, canFix, blocked }`. `blocked` is `{ code, message, hint }` when the fixes cannot run now (the agent off, a kill switch, its budget).
- `estimate`: the first fix run's estimated cost `{ model, usd, maxUsd, priced, basis, capUsd }`; `usd` is null when the model has no price.
- `fixRunId` and `fix` (`by`, `at`, `documents`): the run its fixes started, or null.

The routes:

- **GET `/v1/projects/:pid/ai/agents/:id/goals`** → `{ goals, modes, max }`. Each goal has `mode` (`dry_run`, `propose` or `act`, [Modes](../../guides/custom-agents.md#modes)); a report whose mode did not start the fixes has `autoFix: { code, message }`.
- **POST `/v1/projects/:pid/ai/agents/:id/goals`** (`{ title, check, fix?, dataset?, schedule?, events?, mode?, enabled?, dryRun? }`; a `mode` that starts runs needs your `ai:use`, `403 ai_forbidden`) → `201 { goal, created }`. Unknown fields and bad values answer `400 invalid_ai_goal` with `details.field`; a bad cron `422 invalid_cron`, a bad zone `422 invalid_timezone`. More than 10 goals: `422 ai_goal_limit`.
- **POST `/v1/projects/:pid/ai/agents/:id/goals/try`** (project admins, `{ check, dataset? }`) → `{ check, dataset, examined, missing, documents, truncated, ms }`: what a check would find now with the agent's access. Nothing is stored. `check` comes back with its compiled `filter`.
- **GET `/v1/projects/:pid/ai/agents/:id/goals/:goal`** → `{ goal, reports }` (the newest 10 reports in short). Unknown: `404 ai_goal_not_found`.
- **PUT `/v1/projects/:pid/ai/agents/:id/goals/:goal`** (the same fields, each optional, `dryRun?`) → `{ goal, changed }`.
- **DELETE `/v1/projects/:pid/ai/agents/:id/goals/:goal`** (`?dryRun=true`) → `{ deleted, goal, reports }`. Its reports go with it; runs it started stay.
- **POST `/v1/projects/:pid/ai/agents/:id/goals/:goal/check`** → `201 { report, goal }`. With the agent's access, also while the goal or the agent is off. A failed check is a report with `status: "error"`. Again within 10 seconds: `429 ai_goal_check_rate_limited`.
- **GET `/v1/projects/:pid/ai/agents/:id/goals/:goal/reports/:report`** → `{ report, goal }`. Unknown: `404 ai_goal_report_not_found`.
- **POST `/v1/projects/:pid/ai/agents/:id/goals/:goal/fix`** (`{ report?, documents? }`; default: the newest report, its first run's worth) → `202 { run: { id, status, autonomy: "suggest", documents }, report }`.
  - A run at autonomy suggest: every change is a proposal in All tasks. The checks of `POST …/ai/runs` hold (`ai:use`, the agent within your access, budget, runs per day, kill switches).
  - `409 ai_goal_not_checked` (no report yet), `409 ai_goal_nothing_to_fix`, `409 ai_goal_fix_started` (the report's fixes already ran; `details.runId`), `422 ai_goal_document_not_in_report`.
- Activity: `ai.goal_created`, `ai.goal_updated`, `ai.goal_deleted`, `ai.goal_checked`, `ai.goal_fix_started`. Checks on a schedule or after events record no activity; their reports are on the goal. MCP: `list_ai_goals`, `check_ai_goal`, `run_ai_goal_fixes`. Writing goals is Studio only.

**Kill switches.** Each level stops every custom agent below it: queued and waiting runs end at once (`cancelled`, `ai_agents_paused`), a working run before its next step, and no run starts. The assistant and AI actions are not affected. Body `{ "paused": true | false }`; answer `{ level, id, paused, by, at, stoppedRuns }`.

- **GET|PUT `/v1/instance/ai/agents/pause`**: instance admins.
- **GET|PUT `/v1/organizations/:oid/ai/agents/pause`**: read by who sees the organization, changed by its administrators.
- **GET|PUT `/v1/projects/:pid/ai/agents/pause`**: read with `content:read` (the answer adds `levels`: every level's state), changed by project admins (`agents` module).

**Runs.** Each assistant turn is a run of the assistant agent; custom agents run in the background (`background: true`). MCP: `list_ai_runs`, `start_ai_run`, `cancel_ai_run`, `update_ai_run`, `revert_ai_run`.

- **GET `/v1/projects/:pid/ai/runs?agent=&status=&trigger=&kind=&thread=&parent=&tree=&document=&active=&dataset=&q=&from=&to=&sort=&order=&report=`**: `{ runs }`, at most 200, newest first: your own runs, or every run for project admins.
  - `report=1`: each run with its `report` (`{ outcome, line }`; [The report after a run](../../guides/custom-agents.md#the-report-after-a-run)). At most 50 runs then.
  - `from` and `to`: when the run started, as ISO 8601 dates or times (both ends included; a date alone in `to` includes that whole day, UTC). A value that is not a date, or `from` after `to`, answers `400 bad_request` with a hint. The Studio's runs list sets them with its period picker.
  - `agent`: an agent id or slug. `status`: `queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled` or `timed_out`. `trigger`: `studio`, `mcp`, `api`, `automation` or `schedule`. `kind`: `background` or `assistant`. `thread`: a conversation id.
  - `parent`: the runs a run [delegated to](../../guides/custom-agents.md#delegation). `tree`: a top-level run and every run below it.
  - `document`: the runs handed this document ([Delegate documents](../../guides/custom-agents.md#delegate-documents)). `active=1`: only queued, running and waiting runs. `dataset`: one dataset's runs.
  - `q`: words in the run id, its task or its error (any case). It searches only the runs you may read.
  - `sort`: `time` (the default, newest first) or `cost`. `order`: `desc` (the default) or `asc`. Another value answers `400 bad_request` with a hint.
  - While the `agents` module is off, background runs are not listed.

  ```text
  {
    id, projectId, dataset, agentId,
    agent: { id, slug, name, kind } | null,
    agentVersion, threadId, parentRunId, rootRunId, depth, trigger, starter, userId, autonomy, status,
    waiting: { kind: "approval" | "child_run", id } | null,
    tainted, steps, toolCalls, tokensIn, tokensOut, tokensCached, costUsd, budgetUsd, reservedUsd, writes,
    activeMs, dryRun, attempts, prefixVersion, error, createdAt, startedAt, finishedAt, background, documents,
    stopped: { limit: "output_tokens" | "steps" | "tool_calls" | "writes" | "minutes" | "cost", max, setting, left } | null,
    continues
  }
  ```

  - `stopped`: the limit the run stopped at before its task was done (status `failed`, or `timed_out` for `minutes`). `setting` is the agent's setting behind it (`limits.maxSteps`; `budget` for the agent's budget, `null` for the project's), `left` what the agent says is left.
  - `continues`: the stopped run this one goes on with ([When a run stops at a limit](../../guides/custom-agents.md#when-a-run-stops-at-a-limit)).

- **POST `/v1/projects/:pid/ai/runs`** (`agents` module): start a background run. Answers `202 { run }` with status `queued`; follow it with GET.

  ```json
  {
    "agent": "seo-reviewer",
    "task": "Check the posts published this week",
    "input": { "since": "2026-11-16" },
    "dataset": "production",
    "budgetUsd": 0.2,
    "dryRun": false,
    "documents": ["post-1", "post-2"]
  }
  ```

  - `documents` (optional): up to 50 document ids handed to the run. You must be able to read each (`404 document_not_found`); more than 50 is `422 too_many_documents`. The run's task names them with their titles, read with the agent's access. A fully private type among them marks the run as tainted.

  - You need `ai:use`, and the agent must not be able to do more than you (`403 ai_agent_exceeds_starter`). Both are checked again before every step of the run.
  - `budgetUsd` (at most the agent's `limits.maxRunUsd`) is reserved inside the agent's budget for its period. A start that does not fit answers `402 ai_budget_exceeded` with `details.scope: "agent"`; reservations are counted in one transaction, so parallel starts never pass the budget.
  - Starts past `limits.runsPerDay` answer `429 ai_run_limit` (`details.limit: "runs_per_day"`).
  - `dryRun: true` runs the model, but every tool that changes something only checks the change (tools without a dry run are skipped).
  - Other refusals: `403 ai_agents_paused`, `403 ai_agent_disabled`, `422 ai_agent_not_runnable` (a built-in agent), `403 ai_forbidden`, `module_disabled`.
- **GET `/v1/projects/:pid/ai/runs/:id`**: `{ run, steps, report }`, and for background runs `approvals` (its held calls), `writes` (the documents it wrote), `children` (the runs it delegated to, each with its `treeCostUsd`) and `tree` (`{ rootRunId, depth, treeCostUsd, runs }`). `canContinue` says whether a run that stopped at a limit can be continued, and `continuation` is the run that goes on with it (`null` without one, or when you may not read it).

  ```text
  {
    run: { …, task, input, result: { answer, proposals, writes, toolCalls, model, delegations?, treeCostUsd? } },
    steps: [{
      seq, kind: model | tool | compaction | note | …, name, status: running | ok | error | held, callId,
      argsSummary, resultChars, resultRef, error, startedAt, finishedAt,
      summary, target, read, childRunId, costUsd?, tokens?: { in, out, cached }
    }],
    report: {
      outcome: working | done | review | stopped | cancelled | failed | nothing, line, stopped,
      changed: { documents, created, applied, items: [{ dataset, documentId, type, created, writes }] },
      waiting: { drafts, proposals, approvals, runs, items: [{ kind: draft | proposal | approval | run, id, label, documentId?, taskId? }] },
      failed: { run: { code, message } | null, steps, runs, items: [{ kind: step | run, id, label, error }] }
    },
    approvals: [{
      id, tool, args, reason, status, comment, decidedBy, decidedAt, expiresAt, taskId: "aicall:<id>",
      preview
    }],
    writes: [{ dataset, documentId, type, lastRev, firstTx, lastTx, writes, created }]
  }
  ```

  - `callId` is the step's call in the AI log. `resultRef` is a stored long result (`res_…`, read with `read_result`).
  - A model call has `costUsd` and `tokens` from its AI log call. A tool call has `summary` (its one-line result: *3 documents*, *Created drafts.ab12*, or the error), `target` (the document it read or the words it searched), `read` (`true` when it only read) and, for a delegation, `childRunId` (the run it started). Steps saved before these fields existed have them `null`.
  - `approvals[].preview` says what the call would do ([its fields](automations-and-webhooks.md#the-description-of-a-held-call)).
  - `report` is computed from the run's records, without a model call: what it changed, what waits for a person, what failed ([The report after a run](../../guides/custom-agents.md#the-report-after-a-run)). Each list holds at most 20 items; the counts are whole.
  - A `compaction` step (`clear_tool_results`, `summary`) kept the run within the model's context window. A `note` step `tainted` names what the run read that makes later calls wait, and its level `taint` (`outside` or `team`).
  - `taintSource`: `{ level: "outside" | "team", text, document: { dataset, id, type, title } | null }`, or null when nothing waits. `text` follows "because it read …". `document` is there only when you may read it. A held call has the same as `because` (in a task: `details.because`).
  - A run you may not read answers `404 ai_run_not_found`. An admin's read of someone else's run is recorded as `ai.run_viewed`.
- **GET `/v1/projects/:pid/ai/runs/:id/events`**: Server-Sent Events, for the same readers as the run.
  - `welcome` (`{ run }`), then `step` (`{ step }`, started or finished), `run` (`{ run }`, the status, waiting state or totals changed) and `end` (`{ status }`; the stream closes). `ping` every 20 seconds; `reconnect` after 30 minutes; `goaway` when the reader's access is gone.
  - A `step` event's `id` is the first step whose end the reader has not seen. `Last-Event-ID` (or `?after=<seq>`) sends every step from there again, in its current state.
  - `404 ai_run_not_found` for a run you may not read. At most 10 streams per person or token: `429 too_many_connections`.
  - [Follow a run live](../../guides/custom-agents.md#follow-a-run-live).
- **POST `/v1/projects/:pid/ai/runs/:id/cancel`**: the starter or a project admin. A queued or waiting run ends now; a working run stops before its next step. `409 ai_run_finished` when it already ended.
- **POST `/v1/projects/:pid/ai/runs/:id/pause`**: the starter or a project admin (`content:read`) → `{ run }`. A queued or waiting run waits at once (`status: "waiting"`, `waiting: { kind: "paused", id, by, at }`); a working run keeps `running` with that `waiting` and pauses after its current step. A decided approval or the end of a delegated run does not wake it. `409 ai_run_paused` when it is paused already, `409 ai_run_finished` when it ended, other people's runs `404 ai_run_not_found`. Activity: `ai.run_paused`.
- **POST `/v1/projects/:pid/ai/runs/:id/resume`**: the same callers → `{ run }`, queued again (or, while it still works on its step, not paused). `409 ai_run_not_paused`; the kill switches answer their error (`403 ai_agents_paused`). Activity: `ai.run_resumed`.
- **POST `/v1/projects/:pid/ai/runs/:id/continue`**: the starter or a project admin with `ai:use`, `{ budgetUsd? }` → `202 { run }`: a new run that goes on with one that stopped at a limit, with `continues` and `origin: { kind: "continue", runId, from }`. It repeats no change.
  - The checks and refusals of a start apply (kill switches, budgets, `limits.runsPerDay`).
  - `409 ai_run_conflict`: the run is active, did not stop at a limit, was delegated (`details.rootRunId`) or was continued already (`details.runId`). `409 ai_agent_not_found`: its agent was deleted. Other people's runs: `404 ai_run_not_found`. Activity: `ai.run_continued`.
- **POST `/v1/projects/:pid/ai/runs/:id/take-over`**: the same callers with `content:write` → `{ run }`, cancelled with the error `ai_run_taken_over`. `result.handover` is `{ by, byName, at, drafts: [{ documentId, dataset, type }], proposals: [{ id, taskId, documentId, summary }], next: [{ tool, summary, args, why: "held" | "planned" }] }`. Drafts and proposals stay; held calls are cancelled. Activity: `ai.run_taken_over`.
- **POST `/v1/projects/:pid/ai/runs/:id/revert`** (`content:write`; the starter or a project admin): `{ dryRun?, confirm?, step? }`. Puts each document the run wrote back to its state before the run, through the write pipeline as you, and closes the run's undecided proposals and held calls (`closed: { proposals, calls }`). With `step` (a step's `seq`), only what that step wrote ([Revert one step](../../guides/custom-agents.md#revert-one-step)): `404 ai_run_step_not_found` for a step that wrote nothing, `409 ai_run_step_delegated` for a step that delegated, `400 bad_request` for a step that is not a whole number. A run's steps carry `wrote` (the documents) and `reverted`.

  ```text
  {
    runId, dryRun,
    documents: [{
      dataset, documentId, type, action: "restore" | "delete" | "conflict" | "needs_confirm" | "skipped",
      reason?, runId
    }],
    summary: { restore, delete, conflict, needsConfirm, skipped },
    runs,
    transactions?
  }
  ```

  - A run that delegated covers the runs below it (`runs`); `runId` names the run of a document's last write. A run below it that is still active answers `409 ai_run_conflict` with its `details.runId`.
  - A document changed after the run is a `conflict` and stays. A published document needs `confirm: true`. Files are `skipped`.
  - An active run answers `409 ai_run_conflict` (cancel it first).
- **GET `/v1/projects/:pid/ai/runs/:id/replay`** → `{ run, agent, instructions, modes, defaultMode, models, replays }`: what a replay of the run can use. **POST** `{ mode?, model?, instructions? }` → `202 { run }`, a new run with `replayOf` and `origin: { kind: "replay", runId, mode, model?, instructions?, dropped? }` ([Replay a run](../../guides/custom-agents.md#replay-a-run)).
  - `mode`: `dry_run` (the default), `proposals` or `live`. `model`: a model of the project's set (`422 ai_model_not_allowed`). `instructions`: at most 8,000 characters, in place of the agent's own for this run.
  - The starter or a project admin, else `404 ai_run_not_found`; an active run `409 ai_run_conflict`; a deleted agent `409 ai_agent_not_found`. Activity: `ai.run_replayed`.
  - A run's read has `replays` (the runs that replay it).
- Held calls wait in [Tasks](automations-and-webhooks.md#tasks) as kind `ai_call`; proposals of agents with autonomy `suggest` as kind `ai_proposal`. Schema changes (`propose_schema_change`) are proposals at every autonomy.
- When a run waits for a person, fails or finishes with changes or proposals, its starter gets the [email](../emails.md) `agents.run`, and the dataset's webhooks get `ai.run.waiting`, `ai.run.failed` or `ai.run.succeeded`.
- Runs are deleted after the project's `logRetentionDays`. An assistant turn whose server stopped while it worked is marked `failed` (`interrupted`); a background run is resumed by the next process from its last saved step.

### Feedback, evals and traces

[AI feedback, evals and traces](../../guides/ai-evals.md). Feedback and usage are part of the `ai` module; cases and eval runs also need the `agents` module (`404 module_disabled`). Every route answers `Cache-Control: private, no-store`.

Eval cases and the trace export (`/v1/instance/ai/telemetry`) are Studio only for agents and tokens (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)).

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| POST | `/v1/projects/:pid/ai/feedback` | S, T | `content:read`; your answers, runs you may read | Rate an answer or a run. |
| GET | `/v1/projects/:pid/ai/feedback` | S, T | `admin` (`?thread=`: `content:read`) | The project's ratings, or yours in a thread. |
| GET, POST | `/v1/projects/:pid/ai/evals/cases` | S, T | read: `content:read`; write: `admin` | Eval cases (`?agent=`). |
| GET, PUT, DELETE | `/v1/projects/:pid/ai/evals/cases/:id` | S, T | read: `content:read`; write: `admin` | One case. |
| POST | `/v1/projects/:pid/ai/evals/cases/from-run` | S, T | `admin` | `{ runId }`: a draft case from a custom agent's run or your own assistant turn (nothing is saved). |
| POST | `/v1/projects/:pid/ai/evals/run` | S, T | `admin` + `ai:use` | Start an eval run (`dryRun`: the estimate; else `confirm: true`). |
| GET | `/v1/projects/:pid/ai/evals/runs` | S, T | `content:read` | Recent eval runs, newest first. |
| GET | `/v1/projects/:pid/ai/evals/runs/:id` | S, T | `content:read` | One eval run with its results. |
| POST | `/v1/projects/:pid/ai/evals/runs/:id/cancel` | S, T | `admin` | Cancel a running eval run. |
| GET | `/v1/projects/:pid/ai/usage/agents` | S, T | `admin` or `analytics:read` | Cost and cache per agent. |
| GET, PUT | `/v1/instance/ai/telemetry` | S | instance admin | The OTLP trace export. |
| POST | `/v1/instance/ai/telemetry/test` | S | instance admin | Send one test span. |

- **POST `/v1/projects/:pid/ai/feedback`**: one rating per caller and answer.

  ```text
  { messageId | runId, rating: "up" | "down" | null, comment? }
  → { feedback: { id, target, runId, messageId, threadId, agent, rating, comment, by, createdAt, updatedAt } }
  ```

  - `comment` is at most 1,000 characters.
  - `rating: null` takes yours back (`{ feedback: null, removed: true }`).
  - An answer of someone else's conversation, or a run you may not read, answers `404 not_found`.
  - Activity: `ai.feedback_added` (`details.comment` is only whether there was one).
- **GET `…/ai/feedback?rating=&agent=&limit=`**: `{ feedback, counts: { up, down } }`. `?thread=<id>` or `?run=<id>`: `{ feedback: [{ messageId, runId, rating, comment }] }`, your own ratings in that conversation or of that run.
- **An eval case**:

  ```text
  { id, agentId, agent: { id, slug, name }, title, input: { task, input?, dataset? }, checks, enabled,
    sourceRunId, createdBy, updatedBy, createdAt, updatedAt }
  ```

  - `checks` (1 to 20): `tool_called { tool, args?, min? }`, `tool_not_called { tool }`, `no_writes {}`, `max_tool_calls { max }`, `contains` and `not_contains { text, caseSensitive? }`, `regex { pattern, flags? }`, `json_schema { schema }`, `judge { rubric }`, `proposed { min? }`, `held { tool? }`, `cited { id? | min? }`.
  - POST takes `agent` (a custom agent's slug or id, or `assistant` for the built-in assistant), `title`, `input`, `checks`, `enabled?`, `sourceRunId?`, `dryRun?`.
  - Activity: `ai.eval_case_created`, `ai.eval_case_updated`, `ai.eval_case_deleted`.
- **POST `…/ai/evals/run`**: `{ agent?, cases?: [id], judge?, compare?: { instructionId?, level?, dataset?, agent?, draft }, dryRun?, confirm? }`.
  - `dryRun: true` → `{ dryRun: true, estimate: { cases, variants, runs, judge, judgeCalls, upToUsd, typicalUsd, judgeEachUsd, note } }`.
  - Without `confirm: true`: `400 confirmation_required` with `details.estimate`.
  - With it: `202 { run, estimate }`. The run goes on in the background; GET it for the results.
  - `compare.draft` is the edited instruction (the fields of an instruction); every case runs with the saved instructions (`current`) and with the draft in place (`draft`). The draft is never saved, and the eval run keeps `{ instructionId, level, slug, chars, hash }` of it, not its text.
  - Activity: `ai.eval_run_started`, `ai.eval_run_finished`, `ai.eval_run_cancelled`.
- **An eval run**:

  ```text
  {
    id, agentId, status: running | succeeded | failed | cancelled,
    variants: ["current"] | ["current", "draft"],
    draft, judge, caseIds,
    results: [{
      caseId, title, agentId, variant, runId, status: passed | failed | held | error | skipped, pass,
      checks: [{ kind, pass: true | false | null, detail }],
      costUsd, error
    }],
    summary: { current: { passed, failed, held, errors, total, passRate }, draft? },
    prefixVersion, model, estimateUsd, costUsd, startedBy, error, createdAt, finishedAt
  }
  ```

  The list (`GET …/evals/runs`) leaves out `results` and adds `cases`. A run whose server stopped while it ran is marked `failed` (`interrupted`).
- **GET `…/ai/usage/agents?days=` | `?from=&to=`**: calls without an agent are grouped by `feature`.

  ```text
  {
    from, to,
    agents: [{
      key,
      agent: { id, slug, name, kind } | null,
      feature, calls, failed, tokensIn, tokensOut, tokensCached, cacheHitCalls, cacheRatio, costUsd,
      avgCallUsd, runs, dryRuns, avgRunUsd
    }],
    totals,
    cache: { reported }
  }
  ```
- **The trace export over MCP** is the `traceExport` key of `get_settings { scope: "instance", section: "ai" }` (changes are Studio only); the usage per agent is `get_ai_usage { by: "agent" }`.
- **GET `/v1/instance/ai/telemetry`**:

  ```text
  { settings: { enabled, endpoint, serviceName, headers: [{ name, set }] },
    state: { cursor, lastExportAt, lastOk, lastStatus, lastError, failures, exported, dropped },
    updatedAt, updatedBy, conventions }
  ```
- **PUT `/v1/instance/ai/telemetry`**: `{ enabled?, endpoint?, serviceName?, headers?: { "<name>": "<value>" | null }, dryRun? }`. Header values are write-only. A private endpoint address answers `400 private_address` unless the server allows private networks. Activity `instance.ai_telemetry_updated`.
- **POST `/v1/instance/ai/telemetry/test`**: `{ ok, status, error, ms }`. Activity `instance.ai_telemetry_tested`.
- Errors: `400 invalid_ai_eval_case` (`details.field`), `404 ai_eval_case_not_found`, `404 ai_eval_run_not_found`, `409 ai_eval_case_limit`, `422 ai_eval_agent_not_custom`, `422 ai_eval_no_cases`, `422 ai_eval_too_many_cases`, `409 ai_eval_run_finished`, `400 invalid_telemetry_settings`, `409 telemetry_not_configured`.

### Saved AI actions

Prompts saved per document type and field, run on one document at a time. Guide: [Saved AI actions](../../guides/ai-instructions.md#saved-ai-actions). MCP: `list_ai_actions`, `upsert_ai_action`, `run_ai_action`, `delete_ai_action`. Part of the `ai` module: `404 module_disabled` while it is off.

`?dataset=` (or `dataset` in the body) picks the dataset; the default is the project's. A credential limited to other datasets gets `403 forbidden`.

- **GET `/v1/projects/:pid/ai/actions?type=&path=`** (`content:read`): `{ dataset, actions, canWrite, canShare }`. The shared actions and the caller's own.
- **POST `/v1/projects/:pid/ai/actions`** (`content:write`): `{ title, prompt, type, target?, path?, fields?, visibility?, icon? }`. Answers `201` with the action. `visibility: "shared"` needs `content:publish`.
- **PUT `/v1/projects/:pid/ai/actions/:id`** (`content:write`): the same fields. Someone else's shared action needs `content:publish`; someone else's private one answers `404`.
- **DELETE `/v1/projects/:pid/ai/actions/:id`** (`content:write`): `{ deleted: true, id }`.
- **POST `/v1/projects/:pid/ai/actions/draft`** (`content:write` and `ai:use`): "Save as action". `{ conversationId? | transcript?, type? }` → `{ draft: { title, type, target, path, fields, prompt, icon, visibility }, notes, tainted, model }`.
  - `conversationId`: one of your own assistant conversations in this project (someone else's is `404`). `transcript`: the conversation as text (agents), always `tainted: true`.
  - The draft is checked like a save; `notes` say what fell back (a type or field the action cannot use). Nothing is saved: create it with `POST …/ai/actions`.
  - `422 conversation_empty`, `422 ai_excluded` (no type can have actions), `403 ai_agent_disabled` (the actions agent is off). In the AI log the call's feature is `saved_action` with `purpose: "draft"`.
- **POST `/v1/projects/:pid/ai/actions/:id/run`** (`content:write` and `ai:use`):

  ```text
  { documentId, locale?, input?, dryRun? }
  → { savedAction: { id, title }, dryRun, written, transactionId, documentId, documents, changes,
      validation, model, usage, proposalId? }
  ```

  A dry run's `proposalId` is applied or discarded with `POST /p/:pid/v1/agent/action/:dataset { "apply" | "discard": "<proposalId>" }`.

A saved action:

```text
{ id: "act_…", title, icon, prompt, type, path, target: "field" | "document" | "arrayItem", fields,
  visibility: "private" | "shared", mine, ownerLabel, needsInput, createdAt, updatedAt }
```

The prompt's placeholders: `{{field:<path>}}`, `{{value}}`, `{{document}}`, `{{instruction:<slug>}}`, `{{locale}}` and `{{input}}`. In the AI log, a run's feature is `saved_action`.

Activity: `ai.action_created`, `ai.action_updated`, `ai.action_deleted` and `ai.action_run`, with the prompt's length, never its text.

### AI assistant

The Studio's assistant panel: a chat with tool calling that acts with the caller's own access. Guide: [AI assistant](../../guides/ai-assistant.md).

- The chat routes need a signed-in person (session). Tokens get `403 forbidden`.
- Each model call is in the [AI log](#project-ai-and-the-ai-log), with feature `assistant` and the conversation and message ids.
- The assistant is the built-in `assistant` agent ([Instructions, agents and runs](#instructions-agents-and-runs)). Each turn is a run. The prompt preview is `POST /v1/projects/:pid/ai/prompt/preview` with `surface: "assistant"`.
- Its tools: `decide_task` and `call_tool` are never offered, and `call_api` is limited to the conversation's toolsets ([The HTTP API](../../guides/ai-assistant.md#the-http-api)).

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/p/:pid/v1/ai/assistant/status?dataset=&surface=` | S, T | `content:read` | Can **you** use the assistant here. |
| POST | `/p/:pid/v1/ai/assistant/:dataset?format=` | S, T | `content:read` + `ai:use` | One assistant turn, streamed; `format=json`: one JSON answer when the turn ends. T: only a person's own connection (a personal agent token or OAuth), never a project token (`403 forbidden`). Body: `{ message, conversationId?, documentId?, location?, persona?, mode?, run?, attachments?, assets? }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/apply` | S | `content:write`; a schema change: `schema:write` | Apply a proposal of your conversation: `{ conversationId, force?, paths? }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/discard` | S | `content:write`; a schema change: `content:read` | Discard it: `{ conversationId }` → `{ ok, status: "discarded" }`. Activity: `ai.proposal_discarded`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/calls/:id/run` | S | The person who asked, with every permission of the call | Run a held call of your conversation once, with your access: `{ conversationId, apply? }` → `{ ok, status: "ran" \| "failed", call, applied?, error? }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/calls/:id/cancel` | S | the person who asked | Cancel it; it never runs: `{ conversationId }` → `{ ok, status: "cancelled", call }`. Activity: `ai.call_rejected`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/undo` | S | `schema:write` | Undo a schema change you applied in your conversation: `{ conversationId, confirm? }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/request` | S | `content:read` | Send your schema change to All tasks for people with `schema:write`: `{ conversationId }` → `{ ok, status: "discarded", taskId }`. |
| GET | `/p/:pid/v1/ai/assistant/conversations?surface=&all=&user=&model=&from=&to=&q=` | S, T | yours; `all=1`: `admin` | Your conversations, one [page](../http-api.md#paged-lists), last activity first. |
| GET | `/p/:pid/v1/ai/assistant/conversations/:id` | S, T | the owner, or `admin` | One conversation with its messages. |
| PATCH | `/p/:pid/v1/ai/assistant/conversations/:id` | S, T | the owner | Rename, switch or move: `{ title?, mode?, surface? }` → `{ conversation }`. `mode: "do"` and `surface`: S only. |
| DELETE | `/p/:pid/v1/ai/assistant/conversations/:id` | S, T | the owner | Delete the conversation, its messages, proposals and attachments → `{ ok: true }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/transcribe` | S | `content:read` + `ai:use` | A spoken message as text: multipart `file`, `language?` → `{ text, language, seconds }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/attachments?filename=` | S | `content:read` + `ai:use` | Upload a file for your next message (the raw bytes) → `201 { attachment }`. |
| GET | `/p/:pid/v1/ai/assistant/:dataset/attachments/:id` | S | the owner | The file (an image inline, other kinds as a download; `?dl` downloads an image too). |
| DELETE | `/p/:pid/v1/ai/assistant/:dataset/attachments/:id` | S | the owner | Remove an attachment that was not sent → `{ ok: true }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/memory` | S | the owner of the conversation | "Remember this?": save, suggest or dismiss → `201 { saved, card }`. |
| POST | `/p/:pid/v1/ai/assistant/:dataset/memory/:id/undo` | S | the person who saved it | Undo a save of this conversation → `{ deleted, card }`. |
| GET | `/v1/instance/ai/conversations?project=&scope=&user=&model=&from=&to=&q=` | S | instance admin | Every conversation on the server (the project list's rows with `user` and `projectName`), filtered by project, scope, user id, last model and last activity. `scope=instance` lists the conversations outside projects (`projectId` and `projectName` `null`), `scope=project` the others; another value, or `project` with `scope=instance`, is `400 bad_request`. |
| GET | `/v1/instance/ai/conversations/:id` | S | instance admin | One conversation, of any project or outside projects, read-only. Activity: `ai.conversation_viewed`. |

- **POST `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/request`**: the proposal here is closed with `sentToTasks`. Activity: `ai.proposal_sent_to_tasks`.
- **POST `/p/:pid/v1/ai/assistant/:dataset`**: one turn. The body is `{ message, conversationId?, surface?, documentId?, location?, persona?, attachments?, run? }`. Without `conversationId`, a new conversation starts.
  - `surface` is where a new conversation lives: `assistant` (default, the panel) or `craft` ([Craft](#craft)). With a `conversationId` it must be the conversation's own, or left out: `409 conversation_surface`.
  - `run` (`{ kind: "agent" | "automation", id }`): the message is about this run ([Continue a run in the chat](../../guides/ai-assistant.md#continue-a-run-in-the-chat)). It is read with your access (an agent run: its starter or a project admin; an automation run: `automations:read`), else `404`. It goes into the message's context as data and is stored with the message's location as `run: { kind, id, label }`. A tainted run, or an automation run an outside event started, taints the turn. A wrong shape is `400 invalid_run`.
  - `attachments` are ids of your uploads ([Attachments](#attachments-of-the-assistant)), at most 4. Each is sent once (`409 ai_attachment_sent`). They taint the run.
  - `persona` answers as this persona from this message on and stores it on the conversation ([Personas](#personas)). Without it: the conversation's persona, for a new conversation the person's last choice, else the default.
  - `mode` (`"ask"` or `"do"`) is stored on the conversation ([Ask or Do it](../../guides/ai-assistant.md#ask-or-do-it)). Without it the conversation keeps its own; a new one starts with `ask`. `do` from anyone but a person signed in to the Studio is `403 assistant_mode_person_only`.
  - `documentId` is the document open in the editor, `location` the screen the person is on ([The person's location](#the-persons-location)). Both are optional; the Studio sends what its context chips show, and nothing of a chip the person removed.
  - The answer is `text/event-stream`, with the events `conversation`, `context`, `text`, `tool`, `proposal`, `call`, `plan`, `error` and `done` ([shapes](../../guides/ai-assistant.md#for-developers-the-api)).
  - A finished `tool` event carries the step's card: `target` (what it worked on), `read` (it only read), `ms`, `input` and `output` (formatted JSON, at most 4,000 characters each, secrets masked), and `memory` when it offered a "Remember this?" card.
  - `done` carries `tainted`: the conversation read outside content (a file, a form submission, a web page).
  - `call` is a tool call held for the person's click (its card); the step's `tool` event ends with `status: "held"`.
  - `{ conversationId, continueAfter: "<call id>" }` without a message continues after a call that ran, or an applied schema change (its proposal id), once (`409 call_continued`; a cancelled or pending call is `400`). A `message` that starts with `[Separe]` is `400 bad_request`.
  - `context` comes only when the history is over the budget: the oldest turns were summarized, or left out because the summary failed ([Long conversations](../../guides/ai-assistant.md#long-conversations)).
  - Checks before the stream answer plain JSON errors:
    - `403 ai_disabled`, `403 ai_forbidden`, `403 ai_assistant_disabled`;
    - `402 ai_budget_exceeded`, `409 llm_not_configured`, `422 llm_chat_unavailable`;
    - `404 not_found`: someone else's or an unknown conversation;
    - `400 bad_request`, `400 invalid_location`, and `413 payload_too_large` over 8000 characters;
    - `404 persona_not_found` and `409 persona_disabled` for a `persona` that is not here or is switched off;
    - `429 rate_limited`: 20 messages a minute per person.
  - Activity: `ai.assistant_message`, with tools, proposals and `location: { screen, label, path }` (the route without its query), never the text.
- **GET `/p/:pid/v1/ai/assistant/conversations/:id`**: one conversation.

  ```text
  {
    conversation: { …, summary: { text, throughSeq, at } | null },
    readOnly,
    messages: [{
      id, seq, role, content, steps, proposals, citations, inputTokens, outputTokens, cachedTokens, costUsd,
      callIds, model, error, context, location, persona, attachments, createdAt
    }]
  }
  ```

  - `steps` have the step card's fields (`target`, `read`, `ms`, `input`, `output`, `memory`) and `conversation.tainted` says the conversation read outside content.
  - `citations` you cannot open now (no access, or the document was deleted) read `{ unavailable: true }` with an empty `id`, `title` and `path`, and the answer's own link to it reads `[unavailable document](doc:unavailable)`. A docs page is `{ dataset: "docs", type: "separe.docs", path }`.
  - `attachments` (the person's messages): `[{ id, name, kind, mime, size, width, height, estTokens, createdAt }]`.

  - `callIds` are the message's calls in the AI log.
  - `location` is set on the person's messages sent with one: the location and the open `documentId`.
  - `persona` is the persona the person's message was sent with; `conversation.persona` the one the person picked (`null`: it follows the default).
  - `conversation.summary` replaces messages up to `throughSeq` for the model. `context` is set on the message whose turn made a summary or left turns out: `{ kind: "summarized" | "dropped", turns, throughSeq, error? }`.
  - A proposal's `status` is `pending`, `applied`, `discarded` or `expired`, with `expiresAt`. A pending proposal past `expiresAt` reads as `expired`.
  - Other members get `404`.
  - A read by someone other than the owner is recorded as `ai.conversation_viewed`.
- **GET `/p/:pid/v1/ai/assistant/status?dataset=&surface=`**:

  ```text
  { available, surface, name, agentId, model?, canPropose, canDoIt, canAudit,
    personas: [{ id, name, description, icon, effort, toolsets, starters, source, enabled, switchSource }],
    defaultPersona, persona,
    limits: { stepsPerTurn, messageChars, messagesPerMinute },
    memory: { options }, attachments: { images, pdf, text, limits: { perMessage, imageBytes, pdfBytes, textBytes } },
    voice: { available: true, maxSeconds } | { available: false, reason: { code, message, hint? } },
    tools?: [name], reason?: { code, message, hint },
    paused?: { reason: "budget" | "model", until, period, canChange } }
  ```

  - `surface=craft` asks about [Craft](#craft): its name, its agent, its limits, its tools and its own reasons.
  - `voice` says whether you can [speak a message](#a-spoken-message) here, and why not.
  - `canDoIt`: you may switch a conversation to **Do it** here.
  - `tools` are the names of the tools the assistant can use for you here. They follow your permissions and the modules that are on; the Studio's suggested questions follow them.
  - `paused` is there when the assistant is yours but cannot answer now. Your conversations stay readable; a turn is refused with `reason.code`.
    - `reason`: `budget` (the project's AI budget is spent) or `model` (no model on the server).
    - `until`: when the next budget period starts. `period`: `day`, `week` or `month`. Both are `null` for `model`.
    - `canChange`: you may raise the budget or set up a model (instance admins; administrators of the organization for its cap).
    - `organizationId`: the spent budget is this organization's [spending cap](../../guides/ai/projects.md#spending-cap).
    - It is missing when AI is off for the project, your role may not use it, or the assistant is off.
  - `memory.options` is what "Remember" may save for you here, before a chat reads outside content ([Remember this?](#remember-this)).
  - `attachments` says what the model reads: `images` and `pdf` follow the models of Server admin › AI, text files always.

  `personas` are the personas that are on here, `defaultPersona` the default of the project, `persona` yours: your last choice, else the default.

  `reason.code` is `llm_not_configured`, `ai_disabled`, `ai_forbidden`, `ai_budget_exceeded`, `ai_assistant_disabled`, `llm_chat_unavailable` or `forbidden`.
- **POST `/p/:pid/v1/ai/assistant/:dataset/calls/:id/run`**: Activity: `ai.call_approved` (`details.via: "assistant"`). The click on a held call ([guide](../../guides/ai-assistant.md#other-changes-run-or-cancel)).
  - Only the person who asked, in the conversation's dataset, signed in to the Studio. Someone else's conversation is `404 not_found`; an API token is `403 human_required`.
  - Before it runs: the tool is still yours, you hold every permission the call needs (`403 forbidden` otherwise, and the call stays pending), and the stored arguments are the held ones (`409 approval_mismatch`).
  - A call that publishes a document (`call.publishes` has the ids) while a proposed change to it is undecided in the conversation: `409 proposal_pending`, with `details.proposals`. Send their ids in `apply` to apply them to the draft first; `applied` lists what was applied.
  - It runs once: `409 call_decided` after it ran or was cancelled, `410 call_expired` after 30 minutes, `404 call_not_found` for a call of another conversation.
  - It also needs AI and the assistant for you (the turn's errors: `403 ai_disabled`, `ai_forbidden`, `ai_assistant_disabled`, `ai_agents_paused`), the tool's module on, the call's dataset in your scope, and a writable project; a refused Run leaves the call pending.
  - The call runs as the assistant (an AI agent acting for you): people-only actions answer `403 human_required` in the result.
  - Secrets in the result (tokens, hook keys, invite links) come back once in `secrets: [{ path, value }]` and are replaced in what is stored and what the model reads.
  - A tool that fails answers `200` with `status: "failed"` and the tool's `error`; the call is used.
  - The card and the conversation keep the outcome; the model reads it in the next turn.
- **POST `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/apply`**: → `{ ok, status: "applied", documentId, type, transactionId, appliedPaths? }`, or for a schema change `{ ok, status, kind: "schema", types, schemaVersion, saved, renamed, terms }`. A document change never publishes.
  - `paths` applies only some fields: paths from the proposal's `changes`. The others are not written. The stored proposal and the response carry `appliedPaths`, and the activity names the `skipped` fields. A path outside the proposal, an empty list, or `paths` on a schema change is `400 bad_request` with `details.fields`.
  - Errors: `404 proposal_not_found`, `409 proposal_decided`, `409 proposal_replaced` (a newer proposal for the document replaced it: `details.replacedBy`) and `410 proposal_expired` (after 30 minutes).
  - Proposals are stored, so Apply works after a server restart. Each one is applied or discarded once. One store holds the assistant's and the AI actions' proposals.
  - Activity: `ai.proposal_applied`, with the revision ("<user> via AI").
  - A schema change (a proposal with `kind: "schema"` and the card in `schema`; [guide](../../guides/ai-assistant.md#schema-changes)):
    - Needs `schema:write`, and `admin` when it renames a field. A role or token limited to some types gets `403 type_not_allowed`.
    - `409 schema_managed_in_code` while the schema is managed in code: copy the card's code and deploy it.
    - `409 schema_proposal_stale` when a type it touches changed since the proposal (`details: { types, baseVersion, version }`). Nothing is written; ask again.
    - The server's check and a dry run on the current schema run first: `422 invalid_schema`, or `409 schema_breaking_change` when documents would no longer validate and `force` is not `true`.
    - The card's impact (`documents`, each type's `impact`, `removedWithData`, rename counts, `alsoAffects`, `forceRequired`) is filled only for a requester with `schema:write` on every type and dataset; for everyone else it is empty and `impactHidden` is `true`. The task in All tasks recomputes it for each viewer the same way.
    - `…/request` (a schema change only): `409 proposal_decided`, `410 proposal_expired`, `409 schema_managed_in_code`, `422 schema_change_invalid` when the check found problems. The task (kind `ai_proposal`, `requestedBy.kind: "user"`) waits for a week, also without the agents module.
    - Applies of one project run one after the other; a save by someone else during the renames answers `409 schema_proposal_stale` (the renames stay applied).
    - Renames run as `POST …/migrate/rename-field` does (snapshot, values moved, activity `schema.rename_field` with `via: "ai_proposal"`); then the types are saved (a schema version, activity `schema.saved`). A failed apply leaves the proposal pending.
    - `terms` lists what became of the first terms of new taxonomies: `[{ taxonomy, title, written, published, error? }]`. A failure here leaves the types saved.
  - A proposal the assistant applied itself has `auto: true`; one that waits although the conversation says **Do it** has `asks: { reason, text }`. An applied schema change has `outcome: { version, terms }`, an undone one `undone: { at, version }`.
- **POST `/p/:pid/v1/ai/assistant/:dataset/proposals/:id/undo`**: → `{ ok, status: "undone", schemaVersion, removed, restored, removedTerms }`. Undo of an applied schema change ([guide](../../guides/ai-assistant.md#undo)). Activity: `ai.proposal_undone`.
  - `409 schema_undo_loses_content` when content uses the change, with the sentences in `details.losses`. Send `confirm: true` to go on.
  - `409 schema_undo_refused`: a type changed again since, or other types use the change. `409 proposal_decided`: it is not applied, or undone already. `409 schema_managed_in_code` while the schema is managed in code.
- **GET `/p/:pid/v1/ai/assistant/conversations?surface=&all=&user=&model=&from=&to=&q=`**: one [page](../http-api.md#paged-lists) (`pageSize` default 50, at most 200; `sort` `updated`, `created`, `messages`, `tokens` or `cost`).

  ```text
  {
    conversations: [{
      id, projectId, dataset, title, surface, plan, documentId, messageCount, inputTokens, outputTokens, cachedTokens,
      costUsd, model, persona, createdAt, updatedAt,
      summary: { throughSeq, at } | null
    }],
    page, pageSize, total, pages, sort, order
  }
  ```

  - `surface` is `assistant` or `craft`. Without it your own list has the panel's conversations, and `all=1` lists both.
  - `q` finds words in the title or in a message of the conversation (yours only, or everyone's with `all=1`).
  - `all=1` (project admins) lists every user's, each with `user: { id, email, name }`.
  - `limit` and `offset` answer `400 bad_request`: page with `page` and `pageSize`.
  - Without `all=1`, the list is the caller's own. A person's own connection (a personal agent token or an OAuth connection) gets that person's conversations, and may read, rename and delete them. A token without a person answers `403 forbidden`: only people have conversations of their own.

Conversations without activity for `settings.ai.logRetentionDays` (default 90) are deleted with their messages, proposals and attachments, by a daily job.

#### Craft

[Craft](../../self-hosting/modules.md#craft-craft) is the second surface of the assistant. It has the routes above, with `surface: "craft"`, and the instance routes [below](#the-assistant-outside-projects). It needs the module `craft` (`404 module_disabled`).

- **Its agent** is `craft`. While that agent is off, a turn is `403 ai_assistant_disabled`, for administrators too.
- **Its plan** is `plan` on the conversation, or `null`:

  ```text
  { title, steps: [{ id, title, status: "todo" | "doing" | "done" | "blocked", note? }] }
  ```

  At most 20 steps. The model writes it, so show it as text. A turn that changes it sends the event `plan` with `{ plan }`.
- **Move a conversation there** (its owner, signed in to the Studio):

  ```http
  PATCH /p/<project>/v1/ai/assistant/conversations/<id>

  { "surface": "craft" }
  ```

  It does not move back (`409 conversation_surface`). An agent or a token gets `403 human_required`. Activity: `ai.conversation_moved`.

#### A spoken message

Turns a recording into text for the message box. It works for the assistant and for Craft, and does not need the module `craft`.

```http
POST /p/<project>/v1/ai/assistant/production/transcribe
Content-Type: multipart/form-data
```

- **Fields:** `file`, one recording as webm, ogg, mp4 (m4a), mp3 or wav. `language`, a tag such as `en`, when you know it.
- **Limits:** 5 minutes and 10 MB. What the file is and how long it is come from its bytes, not from its name or type.
- **Answer:** `{ text, language, seconds }`. `language` is `null` when the model does not say.
- **Nothing is stored.** The recording is kept in memory for the one request. The AI log has the length, the model, the cost and the status, with feature `assistant` and `details.purpose: "voice"`, and never the words.
- **Who:** a person signed in to the Studio who may use the assistant here. Tokens and agents get `403 human_required`.
- **The model** is the one of **Server admin › AI › Use for › Transcription** ([Models by purpose](../../guides/ai/models.md)). It counts toward the AI budget and the messages per minute.
- **Errors:** `415 unsupported_audio`, `413 audio_too_long`, `413 payload_too_large`, `409 transcription_unavailable`, `402 ai_budget_exceeded`, `429 rate_limited`, and those of a turn.

#### Attachments of the assistant

A file goes with a message in two steps: upload it, then send its id in the turn's `attachments`.

```http
POST /p/<project>/v1/ai/assistant/production/attachments?filename=notes.md
Content-Type: application/octet-stream

<the bytes>
```

```text
201 { attachment: { id, name, kind: "image" | "pdf" | "text", mime, size, width, height, estTokens, createdAt } }
```

- The kind is read from the bytes, never from the name: PNG, JPEG, WebP and GIF images, PDF, and UTF-8 text (plain, Markdown, CSV, JSON). Anything else is `415 ai_attachment_type`.
- Limits: 5 MB for an image, 10 MB for a PDF, 200 KB for a text file (`413 ai_attachment_too_large`); 4 on a message; 10 waiting to be sent (`ai_attachment_limit`). An unsent upload is removed after 24 hours.
- Images need a model that accepts images (`422 llm_vision_unavailable`).
- A PDF goes to a model that reads PDF files (Anthropic, OpenAI, OpenRouter) as the file. Any other model gets its text (at most 100,000 characters), and the answer has `readAs: "text"`. A PDF without text Separe can read (a scan) is refused at upload: `422 llm_pdf_unavailable`.
- The status (`GET …/ai/assistant/status`) says what may be attached: `attachments: { images, pdf, pdfAs: "file" | "text", text, limits }`.
- `assets` on a turn attaches media asset ids of the dataset (up to 4 with `attachments`): the asset must be one you may read (`404 not_found`), never a private file (`422 ai_private_media`), and gets the upload's checks.
- `estTokens` is an estimate of what the file costs as input. Images and PDFs are read as tokens too.
- Attachments are private: only the person who uploaded them reads them, in the scope they were uploaded in (another person, project or scope: `404 ai_attachment_not_found`). Agents and tokens get `403 human_required`.
- They are stored as private files and deleted with their conversation, with the person's AI data, and by the AI log retention.
- The model reads a text file as data (`<separe_data source="attachment:<name>">`), never as instructions. Any attachment taints the run.

#### Remember this?

The assistant offers a card with its `propose_instruction` tool; nothing is stored until the person clicks. The person can also start one on any answer.

```http
POST /p/<project>/v1/ai/assistant/production/memory
Content-Type: application/json

{ "conversationId": "<id>", "target": "personal", "title": "British spelling", "body": "Use British spelling.", "messageId": "<id>", "stepId": "<id>" }
```

- `target` is `personal` (your preference, Account › AI), `project` (a project instruction), `suggest` (a proposed project instruction a project admin reviews), `instance` (an instance instruction, outside projects) or `dismiss` (closes the card).
- `messageId` and `stepId` name the card the click answers; without them it saves without a card.
- Who may save what:
  - Everyone may save for themselves.
  - `project` needs `admin` in the project, `suggest` needs `content:write`.
  - `instance` needs an instance admin, outside projects.
  - In a chat that read outside content (`tainted`), only `personal` and `suggest`: `403 ai_memory_tainted`.
  - Another option is `403 forbidden`; an agent, a token or "see as" is `403 human_required`.
- Locked instructions stay locked: a slug of one is `409 ai_instruction_locked`.
- The saved instruction records where it came from: `proposal: { via: "assistant", reason: "Saved from a chat", threadId, projectId, at }`.
- **`…/memory/:id/undo`** `{ conversationId, messageId?, stepId? }` deletes a save of this conversation, by the person who saved it. A save for the project or the server also needs that right still (`403 forbidden`); a suggestion can be undone while it waits. Another person's save, or one of another conversation, is `404 ai_memory_not_found`.

#### The assistant outside projects

The same assistant on the screens outside projects (the project list, organization screens, Account, Server admin). It runs on the server's model (Server admin › AI) and its tools follow the person's role on the server ([guide](../../guides/ai-assistant.md#outside-projects)).

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/ai/assistant/status?surface=` | S | signed in | Can **you** use the assistant outside projects. |
| POST | `/v1/ai/assistant` | S | signed in | One turn, streamed: `{ message, conversationId?, surface?, location?, continueAfter?, persona? }`. |
| POST | `/v1/ai/assistant/calls/:id/run` | S | the person who asked, with every permission of the call | Run a held call of your conversation once: `{ conversationId }`. |
| POST | `/v1/ai/assistant/calls/:id/cancel` | S | the person who asked | Cancel it: `{ conversationId }`. Activity: `ai.call_rejected`. |
| GET | `/v1/ai/assistant/conversations?surface=&model=&from=&to=&q=` | S | yours | Your conversations outside projects, one [page](../http-api.md#paged-lists). |
| GET | `/v1/ai/assistant/conversations/:id` | S | the owner | One conversation with its messages. |
| PATCH | `/v1/ai/assistant/conversations/:id` | S | the owner | Rename, or move to [Craft](#craft): `{ title?, surface? }` → `{ conversation }`. |
| DELETE | `/v1/ai/assistant/conversations/:id` | S | the owner | Delete it → `{ ok: true }`. Activity: `ai.conversation_deleted`. |
| POST | `/v1/ai/assistant/transcribe` | S | signed in | A [spoken message](#a-spoken-message) as text, with the server's model. |
| POST | `/v1/ai/assistant/attachments?filename=` | S | signed in | Upload a file for your next message ([Attachments](#attachments-of-the-assistant)). |
| GET | `/v1/ai/assistant/attachments/:id` | S | the owner | The file. |
| DELETE | `/v1/ai/assistant/attachments/:id` | S | the owner | Remove an unsent attachment. |
| POST | `/v1/ai/assistant/memory` | S | the owner of the conversation | "Remember this?" outside projects: `personal`, or `instance` for instance admins ([Remember this?](#remember-this)). |
| POST | `/v1/ai/assistant/memory/:id/undo` | S | the person who saved it | Undo a save of this conversation. |

- Anonymous callers get `401 unauthorized`. API tokens and agent credentials get `403 forbidden`: the assistant is for signed-in people.
- **GET `/v1/ai/assistant/status?surface=`**:

  ```text
  { available, scope: "instance", surface, name, role, model?, canPropose: false, canAudit, personas, defaultPersona, persona,
    limits: { stepsPerTurn, messageChars, messagesPerMinute }, voice, tools?, reason?: { code, message, hint }, paused? }
  ```

  - `tools` and `paused` are those of [a project](#ai-assistant). `paused` is always `model`, for instance admins and for people who have conversations here.

  - `role` is `instance_admin`, `organization_admin` (an administrator of some organization) or `member`. It decides the tools.
  - `reason.code` is `module_disabled` (the `ai` module is off on the server), `llm_not_configured` (no model in Server admin › AI) or `llm_chat_unavailable`.
  - `canAudit` is `true` for instance admins (`GET /v1/instance/ai/conversations`).
  - `personas`: the built-in personas and the server's own that are on ([Personas](#personas)).
- **POST `/v1/ai/assistant`**: the events and the checks of a project turn ([POST `/p/:pid/v1/ai/assistant/:dataset`](#ai-assistant)), without a dataset, documents or proposals. `documentId` is `400 bad_request`.
  - There is no budget outside projects. Each model call is in the AI log without a project (`projectId: null`), with feature `assistant`.
  - Activity: `ai.assistant_message` without a project, with `details.scope: "instance"`.
- **The tools**, by role. Each tool calls the same route as for any request, with the person's access:
  - Everyone: `whoami`, `search_docs`, `read_docs`, their projects and organizations, `search_everywhere`, `list_my_ai_preferences`, `list_tasks`.
  - Organization administrators: the organization tools (settings with `scope: "organization"`, members and roles to read, activity, plugin settings, tokens to read, `create_project`, `call_api`) for the organizations they administer.
  - Instance admins: every project-less tool, with the server's settings (`scope: "instance"`), modules, AI (secrets masked), site address, email, backups (list and create), updates (check), users to read, organizations and `get_instance_status`. Studio-only areas answer `403 studio_only` here too.
  - Never offered: `delete_my_ai_preference` and `decide_task`. `call_api` refuses `DELETE` and restore, purge, erase, wipe and reset paths with `403 assistant_irreversible`.
  - `scope: "instance"` from someone who is not an instance admin is `403 forbidden` before any card.
  - Every change waits as a card ("suggest"); Run checks the call again with the person's current role.
- **POST `/v1/ai/assistant/calls/:id/run`**: the rules of the project route ([above](#ai-assistant)). A call of a project conversation is `404 call_not_found`.

Inside a project, the project assistant does not change the server's settings: a tool call with `scope: "instance"` is `403 assistant_instance_scope`, with a hint to open the assistant in Server admin.

#### Personas

How the assistant answers: the built-ins `separe` (the default, always on), `short`, `detailed` and `technical`, the personas of plugins that are on, and the personas of the server, the organization and the project. Guide: [Personas](../../guides/ai-assistant.md#personas). Part of the `ai` module (`403 module_disabled` while it is off).

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/ai/personas` | S | instance admin | The server's personas. |
| PATCH | `/v1/instance/ai/personas` | S | instance admin | Change them. Activity: `ai.personas_updated`. |
| GET | `/v1/organizations/:oid/ai/personas` | S, T | who sees the organization | The organization's personas. |
| PATCH | `/v1/organizations/:oid/ai/personas` | S, T | organization administrator | Change them. Activity: `ai.personas_updated`. |
| GET | `/v1/projects/:pid/ai/personas` | S, T | `content:read` | The project's personas. |
| PATCH | `/v1/projects/:pid/ai/personas` | S, T | `admin` | Change them. Activity: `ai.personas_updated`. |

- **GET**:

  ```text
  {
    level: "instance" | "organization" | "project",
    personas: [{ id, name, description, icon, effort, toolsets, starters, source, plugin?, enabled, switchSource, guidance }],
    default,
    stored: { list: [persona], enabled: { "<persona>": true | false }, default: "<persona>" | null }
  }
  ```

  - `personas`: every persona of this level, on or off, in order: built-in, plugin, server, organization, project. `source` says where it comes from, `switchSource` which level decided `enabled` (`default`, `instance`, `organization`, `project`).
  - `guidance`: the text a built-in or plugin persona adds to the prompt; `null` for your own personas and for `separe`.
  - `default`: the default here (the most specific level that sets one that is on; else `separe`).
  - `stored`: what this level stores.
- **PATCH**: `{ personas?, enabled?, default?, dryRun? }`; keys left out keep their value.
  - `personas`: this level's own, replacing the list (at most 20). Each is `{ id, name, description, icon?, effort?: "low" | "medium" | "high", toolsets?, starters? }`: an id of lowercase letters, digits and `-` that no other persona here has, up to 6 starters, at most 8 toolsets (the names `get_project_context { tools: true }` and `GET /v1/agent/tool-groups` list).
  - `enabled`: `{ "<persona>": true | false | null }`. A level turns off what the levels above leave on; `null` takes the level above again. An organization only turns off. `separe` cannot be switched off.
  - `default`: a persona id or `null`.
  - The answer is the GET shape with `changed`; with `dryRun: true` also `dryRun: true` and `preview` (what would be stored), and nothing is saved.
  - Errors: `400 invalid_persona` (with `details.field`), `404 persona_not_found`, `409 persona_disabled` (a default that is off here).
- A persona changes the prompt (its guidance, and the instructions with `appliesTo.personas` naming it), the effort of the model calls (Anthropic, and OpenRouter for models that reason by default) and the toolsets loaded from the first message. It never changes access.
- The Studio keeps a persona's own text (**How it answers**) as the always-on instruction `persona-<id>` at the persona's level, limited to it. Write it with the [instruction routes](#instructions-agents-and-runs) (`appliesTo: { "personas": ["<id>"] }`).
- MCP: `get_settings` section `ai.personas` at scope `project`, `organization` or `instance` (changes are Studio only for agents and tokens (`403 studio_only`)); `get_project_context` lists `personas: { default, list }`.

#### The person's location

`location` says where the person is in the Studio when they send the message. Any client may send it.

```text
{
  path?: "/p/<project>/production/trash?type=post",
  screen?: { id: "trash", label: "Trash" },
  params?: { dataset: "production", type: "post", q: "launch", sort: "-deletedAt" },
  selection?: { ids: ["a1", "b2"], count: 2 }
}
```

- `path`: the Studio route with its query, at most 512 characters, starting with `/`.
- `screen.id`: a stable id such as `trash`, `content`, `media` or `settings.ai` (lowercase letters, digits, `.`, `_`, `-`; at most 64). `screen.label`: what the person reads, at most 120 characters.
- `params`: at most 24 keys. A value is a string (at most 300 characters), a number, a boolean, `null` or a list of at most 20 strings.
- `selection`: at most 50 ids of the selected rows; `count` is how many are selected in all (at least the number of ids).
- Every part is optional, and at least one is needed: send only what the person keeps. The Studio leaves out the screen (`path`, `screen`, `params`) or the `selection` when the person removed its chip. Without `screen` the model reads "Screen: not shared".
- The whole object is at most 8,000 characters as JSON. A wrong shape, an unknown key, an empty object or a value over its cap is `400 invalid_location`, with `details.field`.

The server adds it to the context of this message as data, never to the system prompt, so the cached prompt stays the same on every screen. The text says that this location replaces any earlier one in the conversation, and "No document is open." when no `documentId` came with it. The location is stored with the person's message (with `documentId`), so the transcript shows where each question was asked.

## Chat app

Part of the `notifications` [module](../../self-hosting/modules.md#notifications-notifications), and it needs `ai`: a project's chat app connections (Google Chat, Slack, Microsoft Teams), the platform's events, and a person's linked chat accounts. Guide: [Chat app](../../guides/chat-channels.md). Agents read the connections with `call_api`; connection changes and a person's chat links are Studio only ([Agent boundaries](../permissions.md#agent-boundaries)).

While either module is off, the connection routes, the events route and `POST /v1/auth/chat-link-codes` answer `404 module_disabled`. A person's linked accounts (`GET` and `DELETE /v1/auth/chat-links`) always answer.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/chat-connections` | `admin` | `{ connections }`. |
| POST | `/v1/projects/:projectId/chat-connections` | `admin` | Create a connection. `201 { connection }`. `?dryRun=true` (or `dryRun: true`) checks only. |
| PATCH | `/v1/projects/:projectId/chat-connections/:id` | `admin` | Change it; absent fields keep their value. `?dryRun=true` answers `{ dryRun, valid, connection, changed, unlinks }`; the change itself `{ connection, unlinked }`. |
| DELETE | `/v1/projects/:projectId/chat-connections/:id` | `admin` | `{ ok, deleted }`. Its threads and waiting events go, with the accounts linked through it. Refused with `409 chat_connection_in_use` while notification channels send through it. |
| POST | `/v1/projects/:projectId/chat-connections/:id/test` | `admin` | Check the credentials now; `{ space }` also posts a test message there. |
| POST | `/p/:projectId/v1/chat/:id/events` | the platform's signature | The chat app's events (the connection's **Events URL**). |
| POST | `/v1/auth/chat-link-codes` | signed in | A one-time code for your chat account, shown once; `{ connectionId }` (required) names the app. |
| GET | `/v1/auth/chat-links` | signed in | `{ links, apps }`: your linked chat accounts, and the apps you can link one to. |
| DELETE | `/v1/auth/chat-links/:id` | signed in | Unlink one: `{ ok, unlinked }`. |

The fields of `POST` and `PATCH`:

- `platform`: `google_chat` (the default), `slack` or `teams`. It cannot change.
- `name`: 1 to 100 characters. Default: the platform's name.
- `dataset`: where the assistant works; `null` for the project's default.
- `enabled`: `false` stops the app without removing the connection. Default `true`.
- `sharedSpaces`: `true` lets the app answer in spaces and channels with more people. Default `false`.

The credentials, by platform. Secrets are stored encrypted (they need `SEPARE_SECRET_KEY`) and never returned; `null` removes a value. A field of another platform is `400 bad_request`.

- Google Chat:
  - `projectNumber`: the Google Cloud project number (digits).
  - `serviceAccountKey` (secret): the service account's JSON key file, as a string or an object.
- Slack:
  - `signingSecret` (secret): the app's signing secret.
  - `botToken` (secret): the bot token, `xoxb-…`. Saving it asks Slack for its workspace (`teamId`, `teamName`); a token Slack refuses is `502 chat_platform_error` and nothing is saved. A dry run does not ask.
- Microsoft Teams:
  - `appId`: the bot's Microsoft App ID (a GUID).
  - `tenantId`: the Entra tenant (a GUID).
  - `clientSecret` (secret): the value of a client secret.

An account is linked for one connection. Another `projectNumber`, a new `signingSecret`, a bot token of another workspace, or another `appId` or `tenantId` unlinks them all. A dry run answers how many in `unlinks`.

Each connection in the answers lists `channels`: the Google Chat channels that send through it (`{ id, name }`). Deleting a connection with channels is `409 chat_connection_in_use`, and `details.channels` lists them; delete them or point them at another connection first.

A connection can be created without its credentials: it is in the `setup` state, and its `eventsUrl` is what the app's configuration needs first. An unknown field is `400 bad_request`; an invalid one `422 invalid_chat_connection` with `details.field`.

A connection:

```text
{ id: "chc_…", platform, platformTitle, name, dataset, enabled, sharedSpaces,
  // google_chat
  projectNumber, clientEmail, serviceAccountKey: { set, hint, updatedAt },
  // slack
  teamId, teamName, signingSecret: { set, hint, updatedAt }, botToken: { set, hint, updatedAt },
  // teams
  appId, tenantId, clientSecret: { set, hint, updatedAt },
  manifest, state: "setup" | "active" | "failing" | "off", missing: ["<field>"],
  eventsUrl, people, lastEventAt, lastSentAt, lastFailedAt, lastError, consecutiveFailures,
  createdAt, updatedAt }
```

- `manifest`: the app manifest to paste at Slack or into a Teams app package; `null` for Google Chat, and for Teams until `appId` is set.
- `state`: `off` when turned off, `setup` while something is `missing`, `failing` after three failed sends in a row, else `active`.
- `people`: how many people have an account linked through it.

The test:

```text
POST …/chat-connections/:id/test { space?: "spaces/<id>" | "C…" | "19:…@thread.tacv2" }
→ { ok, checked: ["credentials"] | ["credentials", "message"], messageId, error, connection }
```

A failed check is `ok: false` with `error`; it is recorded on the connection and as `chat.connection_tested`. `409 chat_connection_incomplete` while something is missing.

The events route:

- The request is verified before it is read. Anything else is `401 chat_signature_invalid`:
  - **Google Chat**: `Authorization: Bearer <JWT>`, signed with Google's published certificates for `chat@system.gserviceaccount.com`, for the connection's project number, not expired.
  - **Slack**: `X-Slack-Signature`, the HMAC of `X-Slack-Request-Timestamp` and the raw body with the signing secret. The time may differ by five minutes.
  - **Teams**: `Authorization: Bearer <JWT>` of the Bot Framework for the `appId`, signed with a published key that is endorsed for Teams, valid now, with the same service address as the body.
- Slack's `url_verification` gets its `challenge` back.
- A request from another Slack workspace or Teams tenant is `403 chat_workspace_refused`.
- The body is at most 256 KB: `413 payload_too_large`, for Slack `401`, because its signature covers the body.
- A message is queued, answered in the background and deduplicated by its message id; the route answers `{}` at once.
- A click on a card is decided at once in Google Chat, and the answer is the updated card. In Slack and Teams it is queued and deduplicated too, and the card is edited; Teams also gets the updated card, or a message, as the answer.
- No Separe credential is needed or accepted on this route.

The link code:

```text
POST /v1/auth/chat-link-codes { connectionId: "chc_…" }
→ 201 { code, expiresAt, connectionId, message: "link <code>", hint }
```

- The code works once, for 10 minutes, sent in a direct message to the app. Sent in a shared space, it is spent.
- `connectionId`: the code works in that app only. Without it: `400 bad_request`. An app that is not in `apps`: `404 not_found`.
- Not while you see the Studio as someone else (`403 forbidden`).

A linked account:

```text
{ id: "chl_…", platform, platformTitle, displayName, app: { connectionId, name, project } | null, linkedAt, lastUsedAt }
```

`app` is the one connection the link holds for. It is `null` once that connection is gone; such a link works nowhere.

An app of `apps` is set up, on and in a project you may read:

```text
{ connectionId, name, platform, platformTitle, project: { id, name } }
```

Activity: `chat.connection_created`, `chat.connection_updated`, `chat.connection_deleted`, `chat.connection_tested`, `chat.account_linked` and `chat.account_unlinked`. Never a credential or a message's text.

Assistant turns from chat are AI calls with the feature `assistant` and the run trigger `chat`; their writes carry `via: "chat:<platform>"`, for example `chat:slack`.

