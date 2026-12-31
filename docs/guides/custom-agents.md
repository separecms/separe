---
updated: 2026-12-31
---

# Custom AI agents and background runs

A **custom agent** is an AI worker of your project. It has a job (its instructions), a set of tools, a role, an autonomy level, a budget and limits. It works in the **background**: you give it a task, it calls tools on its own, and it reports when it is done. Calls that need a person wait in **All tasks**. A run can be cancelled and undone.

Custom agents are part of the `agents` [module](../self-hosting/modules.md#ai-agents-agents), which is off by default. They need the [AI module](../self-hosting/modules.md#ai-ai-on-by-default) and a model in Server admin › AI. The Studio assistant and the ✨ AI actions are the built-in agents of the AI module and work without it ([AI assistant](ai-assistant.md), [Instructions and saved AI actions](ai-instructions.md)).

**On this page**

- [Before you start](#before-you-start)
- [Create an agent](#create-an-agent)
- [Fields](#fields)
- [Start a run](#start-a-run)
- [What an agent may do](#what-an-agent-may-do)
- [The HTTP API for agents](#the-http-api-for-agents)
- [How much may it do alone?](#how-much-may-it-do-alone)
- [Autonomy and approvals](#autonomy-and-approvals)
- [Budgets and limits](#budgets-and-limits)
- [Kill switches](#kill-switches)
- [Runs page, cancel and revert](#runs-page-cancel-and-revert)
- [Follow a run live](#follow-a-run-live)
- [Long runs and long results](#long-runs-and-long-results)
- [Test an agent: feedback and evals](#test-an-agent-feedback-and-evals)
- [Delegation](#delegation)
- [Organization templates](#organization-templates)
- [Workflow recipes](#workflow-recipes)
- [Automations and schedules](#automations-and-schedules)
- [Standing goals](#standing-goals)
- [Notifications and webhooks](#notifications-and-webhooks)
- [Agents over MCP](#agents-over-mcp)
- [Tokens that act as an agent](#tokens-that-act-as-an-agent)
- [Durability](#durability)
- [Security model](#security-model)

## Before you start

1. An instance admin turns the module on: **Server admin › Modules & plugins › AI agents**, or:

   ```http
   PATCH /v1/instance/modules
   Content-Type: application/json

   { "agents": true }
   ```

2. The project is allowed to use the server's models, with a budget (**Server admin › AI › Projects**).
3. Your role may use AI (**Settings › AI › Access**). Starting a run needs `ai:use`.

## Create an agent

Project admins create agents. In the Studio: **Settings › AI › Agents › New agent**.

1. **About**: its name and what it is for.
2. **Instructions**: its job.
3. **How much may it do alone?**: pick a level and read the list under it ([the levels](#how-much-may-it-do-alone)).
4. **Create agent**. The page then shows the new agent, with **Run** at the top.

Everything else has a default and is under **Advanced**: access, tools, single actions, quiet hours, budget and limits.

Over HTTP:

```http
POST /v1/projects/<project>/ai/agents
Content-Type: application/json

{
  "name": "SEO reviewer",
  "slug": "seo-reviewer",
  "role": "contributor",
  "instructions": "Check the meta title (at most 60 characters) and the meta description (120 to 158) of each post. Fix what is missing in the draft.",
  "tools": { "toolsets": ["core"] },
  "budget": { "limitUsd": 2, "period": "day" },
  "enabled": true
}
```

- Add `?dryRun=true` to check it without saving.
- A new agent starts **off**, with the role `contributor`, the `core` toolset, autonomy `approve`, a budget of 5 USD a day and the default limits, unless you send other values.
- You become its **owner**. The agent never does more than you may do (`403 ai_agent_exceeds_owner`).
- Creating, changing and deleting agents is Studio only. The HTTP routes take a Studio session; agents and API tokens get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

To see what its runs send to the model, open **Preview prompt** on the agent's page (project admins). It shows the **Prompt preview** (Settings › AI › Instructions) for the agent: its instructions, the tools of its toolsets and the content model its role sees. Over MCP, call `preview_ai_prompt` with:

```json
{ "surface": "agent_run", "agent": "seo-reviewer" }
```

[Preview the prompt](ai-instructions.md#preview-the-prompt) describes the answer.

### Start from a template

**New agent › From a template…** opens the template gallery: cards you compare, each with what the agent does, its role, its autonomy and what it may write.

- **Ready agents** come with Separe: SEO reviewer, Copy editor, Translator, Freshness reviewer, Link checker and Alt text writer. Each is filled in for this project: the document type it writes (a type with the fields it needs first, else the type with the most documents), and the languages of a translator.
- **Your organization's templates** come first when your organization has any ([Organization templates](#organization-templates)).

Pick a card, check its settings and the dry run of the agent it adds, then **Add agent**. The agent starts **off**, and its page opens.

Over HTTP, list the templates with their parameters, then create one:

```http
GET /v1/projects/<project>/ai/agent-templates
```

```http
POST /v1/projects/<project>/ai/agents/from-template
Content-Type: application/json

{ "template": "seo-reviewer", "params": { "type": "post" }, "dryRun": true }
```

- `builtIn` in the list has the ready agents, each with its `params` (options and this project's default) and the `agent` it creates.
- Leave out `params` to take the defaults. A value that does not fit answers `422 invalid_template_params` with `details.issues`, one per parameter.
- `slug`, `name` and `enabled` are optional. The slug is the template's, or the next free one (`seo-reviewer-2`). Change the rest on the agent afterwards.
- An organization template with the same id or slug wins over a ready agent.

Over MCP, `list_ai_agents { "templates": true }` lists them. Creating an agent is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## Fields

- **`name`**, **`slug`**, **`description`**: how people and automations name it. The slug is 2 to 40 lowercase letters, digits and dashes, and cannot change. Without one, it is made from the name.
- **`role`**: `viewer` (reads), `contributor` (writes drafts, uploads media) or `editor` (also publishes). An agent is never an admin.
- **`instructions`**: its job, always in its prompt (at most 8,000 characters). Longer reference material goes into on-request instructions of level `agent` ([Instructions](ai-instructions.md)).
- **`tools`**: `{ toolsets, allow?, deny? }`.
  - `toolsets` are the MCP [toolsets](../reference/mcp-tools.md#toolsets): `core`, `all`, a toolset such as `content`, `releases`, `media`, `i18n` or `collaboration`, or a plugin name. Each tool is in exactly one toolset.
  - A name that is not a toolset (a policy group such as `content.write`, a module such as `translation`, a typo) is refused with `422 unknown_toolset`; the hint names the closest toolset. The Studio marks such a name on the agent's page.
  - `allow` adds single tools. `deny` (**Never allow**) removes tools: a tool name, a [policy group](../reference/mcp-tools.md) such as `content.publish`, or `writes`. A group also refuses the calls of other tools that do the same, such as a publish through `run_document_actions`.
  - `decide_task` and `call_tool` are never offered.
  - At most 80 tools are offered, sorted by name. Each toolset fits on its own; several together can go over. The agent's read (`GET …/ai/agents/:id`, MCP `list_ai_agents { agent }`) names the tools left out in `toolList.leftOut`, and its page in the Studio warns about them.
  - `call_api` is offered limited. See [The HTTP API for agents](#the-http-api-for-agents).
- **`scope`**: `{ datasets?, types?, writeScope? }`. The datasets and document types its credential reaches, and [what it may change](#what-it-may-change).
- **`autonomy`**: `suggest` (**Suggest changes** in the Studio), `approve` (**Write drafts**, the default) or `auto` (**Publish too**). See [How much may it do alone?](#how-much-may-it-do-alone).
- **`requireApproval`**: the ask-first list: tools or policy groups that wait for a person, at `approve` and `auto`. Default: `["content.publish", "admin", "media", "automations"]`.
- **`trust`**: how it handles each kind of change, as `{ "<tool or policy group>": "propose" | "notify" | "silent" }` (at most 50 entries). See [Trust per action](#trust-per-action).
- **`quietHours`**: `{ from, to, timezone }` (`"20:00"`, `"07:00"`, an IANA zone) or `null`. See [Quiet hours](#quiet-hours).
- **`budget`**: `{ limitUsd, period }` (`day`, `week`, `month`), its share inside the project's budget, or `null`.
- **`limits`**: per run, on by default.
  - `maxSteps` (40, at most 50): model calls that ask for tools; then one last answer without tools.
  - `maxToolCalls` (120, at most 200) and `maxWritesPerRun` (20, at most 500): further calls are refused to the model.
  - `maxOutputTokens` (12,000, at most 32,000) per model call. The model's reasoning counts toward it.
  - `maxRunMinutes` (20, at most 120): working time; waiting for a person does not count.
  - `runsPerDay` (20, at most 1,000) and `maxRunUsd` (0.50, at most 100): see [Budgets and limits](#budgets-and-limits).
- **`models`**: its own models. Instance admins only; `null` uses the project's.
- **`enabled`**: its own kill switch.

## Start a run

In the Studio: the agent's **Run** button. Over HTTP:

```http
POST /v1/projects/<project>/ai/runs
Content-Type: application/json

{
  "agent": "seo-reviewer",
  "task": "Review the posts published this week",
  "budgetUsd": 0.2
}
```

- The answer is `202` with the run (status `queued`). The run starts within seconds.
- `task` is 1 to 8,000 characters.
- `input` passes data (JSON, at most 64 KB). The model reads it as data, never as instructions.
- `dryRun: true` runs the model, but tools that change something only check the change.
- `documents` hands the run up to 50 documents ([Delegate documents](#delegate-documents)).

Follow it on the run page, or read it:

```http
GET /v1/projects/<project>/ai/runs/<run>
```

### Delegate documents

Hand documents to an agent from where you work:

- **A list:** select documents, then **Actions › Delegate to an agent…**. It is also in the ⌘K palette while documents are selected.
- **A document:** **Delegate to <agent>…** in the ⌘K palette.
- **A task:** **Delegate…** on a task about a document (All tasks › Automations), and on a failed schedule.

Pick the agent, write the instruction and choose **Start run**. The run's page opens.

- The run gets the documents' ids and titles in its task. It reads them with its own access; a document it cannot read is named by id, with a note that it cannot read it.
- You must be able to read each document (`404 document_not_found` otherwise), and a run takes at most 50 (`422 too_many_documents`).
- Nothing else changes: the agent's role, budget, limits, the fixed floor and its own credential apply as for any run. A document of a fully private type marks the run as one that read private content.
- While the run is active, a chip in the document's header links to it. It lists the runs you may see.

Over HTTP:

```http
POST /v1/projects/<project>/ai/runs
Content-Type: application/json

{ "agent": "polisher", "task": "Tighten the titles", "documents": ["post-1", "post-2"] }
```

The active runs on a document:

```http
GET /v1/projects/<project>/ai/runs?document=post-1&active=1
```

## What an agent may do

An agent acts with **its own credential**: a project token with its role, datasets, types and limit on changes. Every write of a run is tagged with the agent and the run, in the history and the activity log.

Three rules keep it in bounds. They are checked when a run starts and again **before every step**:

1. **Its owner covers it.** The owner is whoever last set its role, scope or autonomy, or turned it on. If the owner loses that access (removed, demoted, token revoked), the agent is turned off and `paused` says why. A project admin turns it on again and becomes its owner.
2. **Its starter covers it.** Whoever starts a run (a person, a token, an automation's credential) must be able to do everything the agent can (`403 ai_agent_exceeds_starter`). A starter who loses access ends the run. While the discussions module is on, an agent with a built-in role holds `discussions:read` and `discussions:write`, so its starter needs them too. The same holds for `preview:share` of the editor, developer and admin roles.
3. **It cannot change agents.** An agent's credential never creates, changes or deletes agents, never pauses them and never starts, cancels or reverts runs.

### What it may change

An agent can be limited to some documents, fields or languages. It still reads everything its role can read.

In the Studio, open the agent, then **Advanced › Limit on changes**, and tick what applies:

- **Only these languages**, for a translator;
- **Only these fields**, for example the SEO fields;
- **More › Only documents that match**, for example one website.

Over HTTP it is `scope.writeScope`, a [write scope](../reference/permissions.md#write-scope):

```http
PUT /v1/projects/<project>/ai/agents/seo-reviewer
Content-Type: application/json

{ "scope": { "writeScope": { "fields": ["excerpt", "seo"] } } }
```

`scope` is replaced as a whole: send its `datasets` and `types` too when it has them.

- The agent knows its limit. Its instructions say what it may change, so it does not try the rest. The [prompt preview](ai-instructions.md#preview-the-prompt) shows this part as **What it may change**.
- A run is held to the limit of whoever started it too. A German translator who starts an agent gets a run that changes only German.
- An agent that hands work to another passes its limit on.
- The agent's owner needs at least the same access. Somebody with a limit cannot give an agent a wider one (`403 ai_agent_exceeds_owner`).
- **Only own documents** is not offered, because nobody is behind an agent.
- `writeLimit` in the agent's read says the limit in words. `warnings` names fields and languages the project does not have.

## The HTTP API for agents

Some features have an HTTP route but no tool of their own, such as the glossary, a type's database header or deleting an automation. An agent reaches them with `call_api`, limited to its toolsets:

- **Reads**: every route its credential may read.
- **Writes**: only routes in the policy groups of its toolsets: the groups of the write tools it is offered (after `allow` and `deny`).

Only tools the agent's role may call count. For example, a contributor agent with `toolsets: ["core"]` writes content and media routes, and an editor agent also the routes that publish. It needs the `automations` toolset to delete an automation or acknowledge its alerts.

`describe_api` lists only the routes the agent can call. Any other write is refused before anything holds it (`403 route_not_in_toolsets`). The model reads:

```json
{
  "error": "route_not_in_toolsets",
  "message": "DELETE /v1/projects/<project>/automations/<id> writes in the policy group \"automations.manage\", and no tool of the toolsets of this agent writes there",
  "hint": "A project admin adds the toolset \"automations\" to this agent in the Studio: Settings › AI › Agents. Reads need no toolset."
}
```

Each `call_api` call is judged by its route, like a tool:

- **The ask-first list** matches the route's policy group (`content.write`, `automations.manage`, …), or `call_api` by name.
- **The fixed floor** holds a `DELETE` and the writes that need `confirm: true` (replacing the schema, for example), and the floor's groups (members, tokens, agents, AI settings, …).
- **Untrusted content**: an answer that is not the team's own configuration or content is text from outside. This covers comments, discussions, notes, tasks, the activity log, analytics, email, form submissions, AI runs, automation runs and plugin routes.
- **Sending data out**: a write counts as sending data out unless its route is known to stay inside Separe. This covers webhooks, CORS, email, translation jobs, invitations, imports and uploads by URL, running or saving an automation, backups, project settings and plugin routes. In a tainted run such a call waits for a person (`egress_after_untrusted`).
- **Its role** still decides. An agent's role never has `schema:write` or `automations:write`, so those routes answer `403 forbidden` even with their toolset.

## How much may it do alone?

The agent's page asks this question, with three levels:

- **Suggest changes** (`autonomy: "suggest"`): it proposes changes, and a person applies them.
- **Write drafts** (`"approve"`, the default): it writes drafts. Publishing waits for a person.
- **Publish too** (`"auto"`): it also publishes. Picking it sets the role `editor` and takes publishing off the ask-first list.

Under the level is a list of what this agent does, in three parts:

- **Can**: it does it alone.
- **Asks first**: each call waits for a person.
- **Cannot**: its role, its tools, **Never allow** or its level rule it out.

Each line says why when the level alone does not. The list changes with the form, before you save.

The list is not a description of the settings. The server asks the function that decides every call of a run, so the list and the run cannot disagree. Two things can still make a run do less: the ask-first policy of whoever starts it, and a start at a lower level (a delegation, a replay, a goal's proposals).

Read it over HTTP or MCP as `abilities`, on one custom agent and on the answer of a create, an update or a dry run:

```json
{
  "list": [
    { "id": "content.write", "title": "Write and change drafts", "outcome": "can", "by": "level" },
    { "id": "content.publish", "title": "Publish and unpublish", "outcome": "asks", "by": "ask_first" },
    { "id": "delete", "title": "Delete content", "outcome": "asks", "by": "always" }
  ],
  "unreadable": [{ "type": "contact", "title": "Contact requests", "form": true }]
}
```

- `by` is the setting that decides: `level`, `role`, `tools`, `never_allow`, `ask_first`, `trust` or `always` (a rule for every agent).
- `via` names a wider entry that decides, such as `writes`.
- `after` says what a read changes later in the run: `outside` after text from outside, `team` after private content ([Untrusted content](#untrusted-content)).
- `except` lists tools of the action that end differently.

### Types it cannot read

An agent reads a private type only when **Reads types** names it. The form lists the private types it gets nothing from, and warns when its instructions name one. **Run** warns too when the task names one. **Let it read …** adds the type. An agent made over the API or MCP gets no such warning: name the private types it needs in `scope.types.read`. During a run, an empty search names the private types the agent may not read, and the agent finishes without them and says so in its report.

Reading a form's submissions also needs the role `contributor` or `editor`.

## Autonomy and approvals

- **`suggest`**: it proposes changes and writes nothing. Each proposal waits in **All tasks › AI proposals** (kind `ai_proposal`): approve applies it to the draft, all of it or some fields, with your edits ([AI proposals](ai-agents.md#ai-proposals)). A rejection's reason reaches the run.
- **`approve`** (the default): it writes drafts. Calls its ask-first list covers wait in All tasks.
- **`auto`**: it acts within its role, budget and limits. Only for the `editor` role. The fixed floor and the ask-first list still hold calls: to let an auto agent publish alone, take `content.publish` off its list.

**The ask-first list** of a run is the agent's `requireApproval` together with the policy of whoever started the run (a token's or an agent credential's `requireApproval`). It holds at `approve` and at `auto` alike. Only an admin shortens the agent's own list; the starter's policy always applies. New agents ask before publishing, admin changes, media and automations (running, building or enabling one: an automation acts as its own credential).

**The fixed floor** holds at every level. These calls always wait for a person:

- deleting anything: documents (also inside `run_document_actions`, `mutate` or a bulk trash), assets, releases and their versions, datasets, comments, discussions and their posts, saved views, the Trash;
- moderating [discussions](discussions.md#agents): pinning, locking, categories and other people's posts;
- discarding the draft of a document that was never published (that deletes the document; discarding the draft of a published document is fine);
- members, roles, tokens, agents, organization and instance settings;
- snapshots and copies to another server;
- AI configuration and agent runs;
- sending data out after the run read private content or text from outside, and publishing after text from outside (see [Untrusted content](#untrusted-content));
- making a private file public: `copy_file_to_library` with `visibility: "library"` of a form upload or a comment attachment ([Attachments](images-and-media/other-files-and-privacy.md#copy-to-the-library)). A private copy is not held.

Publishing, unpublishing and restoring a revision are not on the floor: the ask-first list decides them.

A read that reaches outside Separe (`resolve_embed`, `geocode_address`, `check_preview`) is held by the ask-first list like a write: name it, its group, or `writes`. A dry run never sends anything out: such calls are skipped in it, reads included.

**Schema changes** are always proposals. An agent's role never has `schema:write`, so it changes the content model only with `propose_schema_change`: the proposal waits in **All tasks** (kind `ai_proposal`) at every autonomy level, also `auto`, until a person with `schema:write` applies it. Removals and kind changes are marked destructive on the task. The assistant's **Do it** switch does not reach custom agents. See [AI assistant: Schema changes](ai-assistant.md#schema-changes).

The services check again on their own: inside a run, a delete no person approved is refused (`403 ai_floor`), whatever tool asked for it. This covers the content write pipeline (documents and files), releases, the Trash, comments and saved views. Datasets, schema types, automations, webhooks and tokens need permissions an agent's role never has.

An agent's credential is never an automation's run-as credential (`run_as_agent_credential`): run an agent from an automation with the `ai.agent` step. An automation a run starts (`run_automation`, or a content trigger of the agent's write) runs as its own credential; its writes are not the run's.

**A held call** waits in **All tasks** (kind `ai_call`) until a person approves or rejects it. It says what the call would do and what its dry run found ([What a card says](approvals.md#what-a-card-says)). What each decision does and who may approve: [Approvals](approvals.md#held-calls-of-agent-runs).

**A dry run** of a document or schema tool runs without a person, also when the tool is on the ask-first list: it has no effect ([the tools](approvals.md#the-check)). A dry run of any other tool on the list waits like the call itself.

### Trust per action

Trust says how the agent handles one kind of change. Set it under **Advanced › Per action** on the agent's page, one choice per action (**Edit drafts**, **Publish and unpublish**, **Upload and change media**, **Run automations**). Each action shows what the agent does with it now, from the same list as [How much may it do alone?](#how-much-may-it-do-alone).

- The settings decide in this order: the role, **Never allow** and the fixed floor, then the level `suggest`, then the ask-first list, then trust, then the level.
- An action the role or the tools rule out shows only the reason, no choice.
- An action a wider ask-first entry covers (such as `writes`) shows **Ask a person first** and names that entry. Its choice is locked until you remove the entry.

**Also ask a person first** in the same section holds the ask-first entries that are not one of the four actions, such as project administration or a single tool. The fixed floor is listed once, in the section's description.

The choices per action:

- **As its level says**: no entry; the level decides.
- **Ask a person first**: the action is on the ask-first list (`requireApproval`).
- **Propose** (`propose`): each change becomes a proposal a person applies, also when the autonomy would write. A call that cannot be a proposal, such as a publish, is not run; the agent is told to propose an edit instead.
- **Act and notify** (`notify`): it acts, and the person who started the run gets an update in the [Inbox](inbox.md) (activity `ai.agent.acted`).
- **Act silently** (`silent`): it acts and tells nobody. The run's timeline and the activity log still show it.

Over HTTP and MCP, `trust` maps a tool name or a policy group to a level:

```json
{ "trust": { "content.write": "notify", "content.publish": "propose" } }
```

- A tool's own name wins over a group; among groups, the most specific one wins.
- `notify` and `silent` also let an agent at autonomy `suggest` act on that action.
- Trust never lifts the fixed floor or the ask-first list. An action on both the ask-first list and `trust` waits for a person.
- A run started lower than its agent keeps only `propose`: a delegated run, a replay, and a goal's fixes as proposals.
- Unknown levels and keys that are not tool or group names answer `400 invalid_ai_agent` with `details.field`.
- An entry that a wider ask-first entry covers would never act: saving `notify` or `silent` for `edit_document` while `requireApproval` holds `content` answers `409 ai_trust_overridden`. `details.field` names the entry and `details.requireApproval` the entry that wins. Remove one of the two. `propose` is allowed, since it holds the call too. The Studio leaves such entries out when it saves.

### Ask a person

When an agent cannot decide safely, it asks a person with its tool **`escalate_to_person`** instead of guessing:

```json
{ "question": "Two prices for the Oak table: 420 or 450 EUR?", "reason": "The product sheet and the page disagree", "to": "starter" }
```

- `to`: `starter` (the person who started the run, the default), `admins` or `editors`.
- The question waits in **All tasks** and in the Inbox's **Needs you** as a held call (kind `ai_call`, reason `escalation`), and the activity log records `ai.agent.escalated`. The run waits.
- **Send answer** (approve with a comment) gives the agent your answer as the tool's result. **Decline** tells it nobody answers, and it goes on without one. A question nobody answers expires like any held call.
- At most 3 questions per run. The tool is offered to every custom agent's background run; over MCP you talk to a person already.

### Untrusted content

Text from an outsider can try to make a model leak private data or publish something. One rule stops that. It is enforced in code, the same on every surface: the Studio assistant, background runs, and runs started over MCP, HTTP or by an automation.

What a run has read decides what waits for a person, at every autonomy level:

- **Text from outside**: publishing, sending data out and starting other runs wait (reason `egress_after_untrusted`).
- **Private content your members wrote**: sending data out and starting other runs wait (reason `egress_after_internal`). Publishing does not.
- **Nothing of the two**: only the agent's own settings and the [fixed floor](#autonomy-and-approvals) decide.

The stricter one wins, and a run never goes back to a milder one.

**The Studio names the source.** The run page, the card in **All tasks** and the assistant's card say why, for example *because it read the form submission “Eva”*. A reader who may not open that document sees its kind only: *a form submission*. Over HTTP it is `taintSource` on the run.

#### What is text from outside

- **Outputs of tools that return outsiders' or other people's text** (marked `untrustedOutput` in the tool registry):
  - form submissions and other files: `list_submissions`, `list_other_files`;
  - comments, discussions and notes of other people: `list_comments`, `list_inbox`, `list_discussions`, `get_discussion`, `list_notes`, `get_note`;
  - fetched addresses and imports: `upload_asset`, `replace_asset`, `resolve_embed`, `geocode_address`, `check_preview`, `import_notion`, `import_archive`, and `call_api` calls that reach outside (the embed refresh, the email domain check);
  - what visitors and other people sent: the analytics request log and facets, the activity log, email messages and suppressions, user profiles, tasks, other people's assistant conversations, AI runs, AI log calls, eval runs, proposed instructions, AI feedback, automation runs and dashboard widgets.
- **Documents of a private type**, unless Separe knows that members wrote them (below). What counts is what the tool read, not what its answer shows: a projection without `_type`, a search hit, a knowledge page and a stored result read with `read_result` count. A result too large to check counts too.
- **The start of a run by an automation**, unless all of these hold: the trigger is `manual` or `schedule`, no other automation's write and no AI run started it, it has no `http.request`, `approval` or `waitFor` step, and the `ai.agent` step's task and input are constants (no `{ "expr": … }`).
- **An eval run** of a case made from a run: it replays that run's task and input.
- **A person's public profile** (`->` on a user field, `list_profiles`).

#### What counts as written by your members

A private document counts as your members' own only when Separe's records show all of this:

- The run read its current draft or published version, not a release version, an old revision or an item in the Trash.
- Every write since it was created was made in the Studio by a person who can write content in the project today, or [a person reviewed what it wrote](#a-review-makes-it-your-members-text). Any other write by an API token, an MCP client, an AI agent, an automation or a visitor makes the document text from outside.
- Nothing in it came as a copy: an import, a restore, a duplicate, a template, a release, another dataset.
- The history of every write is still there. [Data retention](drafts-and-publishing.md#history-and-restore) can remove it.
- It is no form submission and no note, holds no embed, and repeats no passage of a form submission of the project.

When one of these is not known, the document is text from outside.

#### A review makes it your members' text

An agent's draft of a private document counts as your members' own once a person reviewed exactly what it wrote:

1. Open **Inbox › All tasks › Agent drafts**. The card shows every text the agent changed, link addresses and alt texts too.
2. Read it, then choose **Approve** on the card, or **Publish…**.

The approval covers the revision the card showed. When the draft changed since, nothing is approved (`409 revision_mismatch`).

What does **not** count:

- approving several drafts at once, or from a chat message;
- editing, publishing or **Mark as reviewed** in the editor, accepting a translation, and approving a held call: Separe cannot know that you read the whole change;
- an approval by an agent, an API token, the assistant or a **See as** session.

The review settles the writes it showed, nothing else:

- The next write by an agent, a token, an import or an automation makes the document text from outside again, until its own review.
- Text that was there before and that nobody reviewed (an import, a version an agent published itself) keeps the document outside.
- Copies do not inherit it: a duplicate, a translation, a template, an import. A restored revision is not covered either.
- The reviewer must still be a member who can write content.
- Embeds and passages of a form submission still count as text from outside.

When the card cannot show everything (private fields you may not see, invisible characters, over 100 fields), it says that the document still counts as text from outside. You can approve the change anyway.

A rejected change leaves the document outside: the agent's write stays in its history, and no review covers it.

**What Separe cannot see.** Text that a member typed or pasted from an email or a web page counts as that member's text. The passage check finds text pasted from a form submission while the submission still exists. Sending data out waits in both cases. If your members often paste outsiders' text, keep `content.publish` on the ask-first list.

#### What waits

- Tools that **send data out** (marked `egress`, or annotated open-world; tools of plugins with outbound network access by default, except the plugin tools that only read stored data, such as `ai_assets_status`, the AI visibility tools other than `seo_llms_txt_check` and `seo_llms_txt_update`, and the share card tools other than `seo_card_font`): `upload_asset` and `replace_asset` from a URL, the email tools, `send_test_submission`, the embed and geocoding tools, `check_preview`, `start_translation_job`, `update_plugin_settings`, `promote_dataset`, and the automation tools (`run_automation`, `test_automation`, `retry_automation_run`, `upsert_automation`).
- Calls that send data out by their arguments: attachments given by URL, a settings change that sends a test email or connects to a server, turning an automation on, and a settings file that saves webhooks.
- `call_api` writes to routes outside Separe's own data ([The HTTP API for agents](#the-http-api-for-agents)).
- **Publishing**, after text from outside only: any call that changes what is live (`publish`, `unpublish`, `schedule_document`, the visibility action, a `run_document_actions` call that publishes).

A publish that runs alone has the effects of any publish: the webhooks and automations your admins set up for it run. An AI step of such an automation starts as a run that read text from outside.

The run records it: `tainted: true`, `taintSource`, and a step `tainted` for each source.

#### Drafts carry it

What such a run writes is marked until a person reviews it ([The AI stamp](ai-disclosure.md#the-ai-stamp)), so text cannot be laundered through a draft into a clean run:

- **`_ai.untrusted`** (the run read text from outside): a run that reads the draft has read text from outside. No version with it is published without a person: every publish path answers `409 untrusted_ai_content`, including scheduled publishes, releases and automations, for every document type.
- **`_ai.internal`** (the run read your members' private content): the draft can be published. A run that reads it holds sending data out.

A person reviews a draft by editing it, marking it reviewed, or publishing it. Approving the agent's held publish in All tasks counts too. That review settles the marks of the draft. Whether a private document counts as your members' text is stricter: only [a review of exactly what the agent wrote](#a-review-makes-it-your-members-text) does that.

**Runs started by runs.** A run started from another run or an assistant conversation (`start_ai_run`, `delegate_to_agent`) starts with what that one read. An assistant turn with an open document counts that document as read.

**In the assistant**, a conversation keeps what it read: a later turn starts with it, since the text is still in the history. The assistant holds every change for a click anyway; the cards say why.

An MCP client that calls tools directly is not a run: its own agent decides. Give such a token a `requireApproval` policy, or [link it to an agent](#tokens-that-act-as-an-agent).

## Budgets and limits

Three budgets apply, each checked before every model call:

1. **The project's** budget (Server admin › AI › Projects).
2. **The agent's** budget for its period. Each run **reserves** its own budget when it starts (`budgetUsd`, at most `limits.maxRunUsd`). A start that the remaining budget cannot cover is refused (`402 ai_budget_exceeded`, `details.scope: "agent"`). The reservation is made in one transaction, so many starts at once never pass the budget.
3. **The run's** budget: a run that spent its reservation stops before its next model call (`details.scope: "run"`). One model call can go over it by its own cost.

The per-run limits:

- `limits.runsPerDay` caps the runs an agent starts per UTC day (`429 ai_run_limit`, `details.limit: "runs_per_day"`).
- A run that works longer than `limits.maxRunMinutes` ends as `timed_out`.
- Past `maxWritesPerRun`, further changes are refused to the model. It can still read, and finishes with a report.
- Past `maxSteps` or `maxToolCalls`, the model gives one last answer without tools.
- `maxOutputTokens` caps one model call. A call that is cut off there is asked for once more, with less reasoning when the model has a choice of effort (Anthropic, and [OpenRouter](ai/models.md#providers) for models that reason by default); a second cut in a row stops the run. A tool call that was cut off never runs.

A run that reaches a limit did not finish, and says so ([When a run stops at a limit](#when-a-run-stops-at-a-limit)).

**What a run can cost at most.** The budget is the real guard; the other limits stop a run that goes in circles.

- With the defaults, a run costs at most 0.50 USD (`limits.maxRunUsd`), plus the part of its last model call that goes over.
- A run that is continued gets a budget of its own, so a run and its continuation cost at most twice that.
- The agent's budget (5 USD a day by default) and the project's budget cap all runs together.

**Why these defaults.** Writing an article or translating a post takes many rounds: read the guidelines and similar documents, write, check, correct. One model call must fit a whole article and the reasoning before it. The defaults leave room for that. Lower them for an agent with a small, fixed job.

**Limits saved with an agent.** Every agent stores its own numbers. A number you set stays yours when the defaults of a later release differ; the release's upgrade notes say when stored defaults move with them.

The agent's page shows its spend: what finished runs spent and what running ones hold.

## Kill switches

Four switches stop custom agents. Queued and waiting runs end at once; a working run stops before its next step; no new run starts.

- **An agent**: its **enabled** switch.
- **The project**: Settings › AI › Agents › **Pause all agents** (project admins).
- **The organization**: Organization settings › AI › Agents › **Pause all agents** (its administrators).
- **The server**: Server admin › AI › Agents › **Pause all agents** (instance admins).

Over HTTP, one agent:

```http
PUT /v1/projects/<project>/ai/agents/<agent>
Content-Type: application/json

{ "enabled": false }
```

A whole level has one route each:

```text
PUT /v1/projects/<project>/ai/agents/pause
PUT /v1/organizations/<organization>/ai/agents/pause
PUT /v1/instance/ai/agents/pause
```

The body is the same for each:

```http
PUT /v1/projects/<project>/ai/agents/pause
Content-Type: application/json

{ "paused": true }
```

A start while a level is paused answers `403 ai_agents_paused` (`details.level`). MCP: `set_ai_agents_paused { paused: true }` pauses. Resuming, and turning an agent on or off, are Studio only.

The assistant and the ✨ AI actions are not agent runs: the pauses do not stop them. Turn AI off for that.

## Runs page, cancel and revert

**Settings › AI › Calls › Runs** lists runs. People see their own runs; project admins see all. **Runs** on an agent's page opens the list filtered to that agent.

The list has the header of every list ([Lists and views](studio/lists-and-views.md#the-list-header)):

- **The period** narrows it to runs started in a range: **Any time** (the default), a preset such as **Last 7 days**, or a custom range. It stays when you switch to **Calls** or **Conversations**. Agents pass it as `from` and `to` (`list_ai_runs`).
- **Search** finds a run by its id, its task or its error.
- **Filter** narrows it by agent, status, trigger and kind.
- **Display** sorts it newest first or by cost, and switches the density.

Over the API: `GET /v1/projects/<project>/ai/runs?q=&sort=cost` ([AI routes](../reference/http-api/ai.md)).

A run's page shows:

- **The report** at the top: how the run ended, in one line, and three parts ([The report after a run](#the-report-after-a-run)).
- The task, the input and the agent's answer.
- **The timeline**: every step in order ([The run timeline](#the-run-timeline)).
- Tokens, cost and the reserved budget.
- The held calls, each as its card says it, with links to All tasks, and the documents the run wrote.

**Continue in chat** opens the assistant about the run, to ask follow-ups or correct it ([Continue a run in the chat](ai-assistant.md#continue-a-run-in-the-chat)).

**Cancel run** ends a run that is still active. It sits in the report while the run works, next to **Open All tasks** (a call waits for a person), **Open its run** (it waits for a run it delegated to), **Pause** and **Take over** ([Pause or take over a run](#pause-or-take-over-a-run)). When the report has four controls, **Take over** and **Cancel run** are in its ⋯ menu. **Revert** undoes what a finished run wrote:

```http
POST /v1/projects/<project>/ai/runs/<run>/revert
Content-Type: application/json

{ "dryRun": true }
```

- Each document goes back to its state before the run, written by you (your permissions; the revert is a revision of its own).
- A document someone changed after the run is a **conflict** and stays as it is.
- Published documents only with `"confirm": true`. Files are not reverted.
- What the run left open closes by itself: the reviews of its drafts, its proposals and its held calls. Nobody can approve them afterwards. The answer counts them in `closed: { proposals, calls }`.
- Only the run's starter or a project admin reverts it.

### Pause or take over a run

The person who started a background run, and project admins, can stop it for a while or finish its work by hand.

- **Pause**: the run stops before its next step and waits. A run that works on a step finishes that step first (the report says **Pausing after this step**). A paused run keeps its saved state and its reserved budget. A decision in All tasks, or the end of a run it delegated to, does not wake it.
- **Resume**: the run goes on from where it stopped. A call held for a person that was decided meanwhile runs then.
- **Take over** (needs `content:write`): the run ends as **Cancelled** with `ai_run_taken_over`, and you finish its work. The run's page says **Taken over** and lists, under **Left to finish by hand**, what is now yours:
  - **Drafts it wrote**: they stay as drafts. Publish, change or revert them.
  - **Proposals in All tasks**: they stay there for a person to apply.
  - **Next steps it had planned**: the calls held for approval (they end with the run) and the calls it had not started, each with its arguments.

Over HTTP:

```http
POST /v1/projects/<project>/ai/runs/<run>/pause
```

- `…/resume` and `…/take-over` work the same way, with an empty body.
- A paused run has the status `waiting` with `waiting.kind` `paused`, and `waiting.by` names who paused it.
- `409 ai_run_paused`: it is paused already. `409 ai_run_not_paused`: there is nothing to resume. `409 ai_run_finished`: the run ended.
- The kill switches still cancel a paused run. A resume while the agents are paused, or while the agent is off, answers that switch's error (such as `403 ai_agents_paused`).
- Take over returns the run with `result.handover` (`drafts`, `proposals`, `next`).

Over MCP: `update_ai_run { "id": "<run>", "action": "pause" }`, with `resume` or `take_over`. The activity log records `ai.run_paused`, `ai.run_resumed` and `ai.run_taken_over`.

### When a run stops at a limit

A run that reaches one of its limits before the task is done ends as **Stopped at a limit**, never as succeeded. Its page says:

- **Which limit**, with its number.
- **What is done**: the changes it saved and the proposals it made stay.
- **What is left**, when the agent said so.
- **What to do**: **Continue**, and **Change this limit** for people who may change the agent.

Near its last rounds the agent hears how many are left and that they are for writing the result. An agent that finishes in them succeeded.

**Continue** starts a new run that goes on from there:

- It has the same task, documents and dataset, knows everything the first run read and did, and gets a fresh allowance of every limit.
- It does not repeat what is saved or proposed. A call that had not run is not run by itself; the agent decides again.
- Its new proposal for a document replaces the first run's undecided one, and a publish it asks for waits until the first run's proposal for that document is decided.
- It needs what starting a run needs: `ai:use`, an agent within your access, and room in the budgets and in the runs per day. Only the run's starter or a project admin continues it.
- What held for the first run still holds: a dry run stays a dry run, and what the first run read still makes calls wait.
- A run is continued once. To go further, continue the new run.
- A run another agent delegated is not continued: its report went back to that agent. Continue the top-level run.

Over HTTP (`budgetUsd` is optional):

```http
POST /v1/projects/<project>/ai/runs/<run>/continue
Content-Type: application/json

{ "budgetUsd": 0.3 }
```

Over MCP:

```json
{ "name": "update_ai_run", "arguments": { "id": "<run>", "action": "continue" } }
```

The answer is the new run; its `continues` names the first one. A stopped run has the status `failed` (`timed_out` for the time limit) and `stopped`:

```json
{ "limit": "steps", "max": 40, "setting": "limits.maxSteps", "left": "The German translation of the last two posts" }
```

- `limit` is `output_tokens`, `steps`, `tool_calls`, `writes`, `minutes` or `cost`.
- `409 ai_run_conflict`: the run is still active, did not stop at a limit, or was continued already (`details.runId`).
- The activity log records `ai.run_continued`.

If an agent often stops at the same limit, raise it, or give the agent smaller tasks.

### Revert one step

**Revert this step** on a step of the timeline undoes only what that step wrote. A step that wrote shows **Wrote** with its documents; a step that was reverted shows **Reverted**.

```http
POST /v1/projects/<project>/ai/runs/<run>/revert
Content-Type: application/json

{ "step": 4, "dryRun": true }
```

- The plan and the rules are those of the whole run: a document changed after the step is a conflict, a published one needs `"confirm": true`.
- A later step that wrote the same document is a conflict too: revert the later step first.
- A step that never wrote answers `404 ai_run_step_not_found`; a step that delegated `409 ai_run_step_delegated` (revert the delegated run instead).
- The activity log records `ai.run_reverted` with the step.

### Replay a run

**Replay** on a finished run's page runs its task again as a new run, linked to the original:

- **Mode**: **Dry run** (the default: it writes nothing and shows what it would do), **Proposals** (every change waits in All tasks) or **Live** (at the agent's own autonomy).
- **Model**: another model of the project's set, to compare.
- **Instructions**: other instructions for this run only. They replace the agent's own; the agent keeps its saved ones.

```http
POST /v1/projects/<project>/ai/runs/<run>/replay
Content-Type: application/json

{ "mode": "dry_run", "model": "openrouter/anthropic/claude-sonnet-4", "instructions": "Keep titles under 60 characters." }
```

- `GET …/runs/<run>/replay` lists what a replay can use: the modes, the project's models, the agent's instructions and earlier replays.
- The new run is handed the original's documents that still exist, and is tainted when the original was.
- The original's page lists its **Replays**; the replay's page names the run it replays.
- Only the run's starter or a project admin replays it, with `ai:use`. An active run answers `409 ai_run_conflict`, a model outside the project's set `422 ai_model_not_allowed`.

### The run timeline

The timeline lists the steps of a run in order. Each step shows:

- **What it is:** a model call (with the model), a tool call, a held call, a compaction of old rounds, or a note that says what it read, such as *the form submission “Eva”*.
- **What it worked on:** the document it read or wrote, by its title (the id is in the tooltip, and in `targetId` over HTTP), or the words it searched.
- **What came back:** one line, such as *3 documents*, *Created drafts.ab12* or the error.
- **Its time:** from the start of the run, and how long it took.
- **Its cost:** for a model call, with a link to its AI log entry.

Reads and changes have different icons. Three or more reads in a row fold into one line; open it to see them. Open a step to see its arguments, the size of its result and, for a model call, its tokens.

A run that delegated work shows each delegated run under the step that started it: its agent, status and cost. **Show its steps** opens that run's own timeline inside the parent's. The foot of the timeline sums up the run: model calls, tool calls, failed steps, time and cost, with the cost of the whole tree.

The same timeline shows:

- on an automation run's page, under **AI run**, for each `ai.agent` step;
- under an answer of the assistant, when you open its run line.

### The report after a run

The report is computed from the run's records. No model is asked. It says:

- **Changed:** the documents the run wrote, by their titles and each linked (a document you may not read shows its id), and the proposals a person applied.
- **Waits for you:** drafts it wrote whose review is open, proposals to review and calls held for a person, and delegated runs still working. These are the same open tasks as in the [Inbox](inbox.md); a decided one leaves the list. A background run's held calls are decided in **All tasks**. A call the assistant held in a chat waits on its card in that conversation: **Approve in the chat** opens it for the person who asked (the item has `conversationId` instead of `taskId`).
- **Failed:** the run itself, its failed steps and its failed delegated runs. A click on a failed step scrolls to it in the timeline.
- **Stopped before it finished:** the limit it reached, what is left and **Continue** ([When a run stops at a limit](#when-a-run-stops-at-a-limit)).

The first line names the outcome: **Working**, **Done**, **Stopped before it finished**, **Cancelled**, **Failed** or **Done: nothing changed**. A run whose model answers nothing twice, and that changed nothing, failed (`agent_output_invalid`). A run that waits for you says what waits, such as **2 proposals wait for your review**, and **Open Needs you** opens your [Inbox](inbox.md), where they wait. Over HTTP, `GET /v1/projects/<project>/ai/runs/<run>` returns it as `report`:

```json
{
  "outcome": "review",
  "line": "Created 1 document · 1 draft waits for review · 1 proposal waits for review · 1 step failed",
  "changed": { "documents": 1, "created": 1, "applied": 0, "items": [ … ] },
  "waiting": { "drafts": 1, "proposals": 1, "approvals": 0, "runs": 0, "items": [ … ] },
  "failed": { "run": null, "steps": 1, "runs": 0, "items": [ … ] },
  "stopped": null
}
```

`outcome` is `working`, `done`, `review`, `stopped`, `cancelled`, `failed` or `nothing`.

The runs list adds each run's `report` (`outcome` and `line`) with `?report=1`, for at most 50 runs.

### What an agent did

An agent's page shows, under its status strip:

- **May do:** one line with its role and what it does with each action (as **What this agent may do** shows it), the other ask-first entries, its quiet hours and its budget. The form below has every detail.
- **What it did:** its runs of the last 7 days, the share that succeeded among the finished ones, the failed or cancelled ones (with how many stopped at a limit) and their cost. A run that stopped at a limit did not succeed. Below, its latest five runs, each with its status, report line and cost. **All runs** opens the runs list filtered to the agent.

Project admins see every run of the agent. Other people see the runs they started. Over HTTP, `GET /v1/projects/<project>/ai/agents/<agent>` returns it as `activity`.

## Follow a run live

The run page follows an active run over Server-Sent Events. Clients can do the same:

```http
GET /v1/projects/<project>/ai/runs/<run>/events
Accept: text/event-stream
```

The events:

- `welcome`: the run, as `GET …/ai/runs/<run>` shows it.
- `step`: a step started or finished (`{ step }`). A step that started and finished between two checks comes once, finished.
- `run`: the run's status, waiting state or totals changed (`{ run }`).
- `end`: the run ended (`{ status }`). The stream closes.
- `ping` every 20 seconds, `reconnect` after 30 minutes, `goaway` when your access is gone.

Each `step` event's `id` is the first step whose end you have not seen. Reconnect with `Last-Event-ID: <id>`: every step from there is sent again in its current state, so nothing is missed.

The same people read the stream as the run: its starter and project admins (`404 ai_run_not_found` for anyone else). At most 10 streams per person or token (`429 too_many_connections`).

## Long runs and long results

**Long results.** Each tool has a size limit for what the model reads (12,000 characters unless the tool sets less). A longer result is shortened as data, never cut in the middle of JSON. The whole result is stored with the run, and the model gets its start and a reference:

```text
[Separe] This result is shortened. The whole result (48210 characters) is stored as "res_…": read_result { "ref": "res_…", "offset": 0 } returns it in pages of 8000 characters.
```

- `read_result { ref, offset }` reads a page. It is a tool of the assistant and of custom agents, not of MCP clients.
- Only the run that stored a result reads it, and later turns of the same person's same assistant conversation. To anyone else the reference does not exist (`result_not_found`).
- Stored results go with their run (the AI log retention, and when the person is deleted).

**Long runs.** The context budget is counted in tokens against the model's context window. Separe knows the windows of the common model families. It reads a model's window from the provider's model list when it has one (OpenRouter lists it). Unknown models count as 64,000 tokens. At about 60% of the window, the run compacts:

1. **Clear old tool results.** Results older than the last two rounds become a one-line note: the tool, the size, and "call the tool again if you need it". No model call.
2. **Summarize.** When that is not enough, the same model summarizes the older rounds. The summary is saved with the run, and the model reads it after the task.

Each compaction is a step of the run (`compaction`: `clear_tool_results` or `summary`). The assistant compacts its conversations the same way ([AI assistant](ai-assistant.md#long-conversations)).

## Test an agent: feedback and evals

- **Rate a run**: thumbs up or down on its page, with a note. Admins read the ratings of the project.
- **Turn into an eval case**: the ⋯ menu of a run page fills in a new eval case from the run (its task, the tools it called, a check that it never published).
- **Run evals**: **Evals** on the agent's page runs its cases as dry runs of the agent and checks what it did. Before you save a change to an instruction, **Run evals** in the editor compares the saved and the edited instruction.
- **What it costs**: Settings › AI › Usage › By agent shows each agent's calls, cost and prompt-cache use.
- **Memory**: an agent never changes its own instructions. It proposes one with `propose_instruction`, and a project admin accepts or rejects it ([Proposed instructions](ai-instructions.md#proposed-instructions)).

See [AI feedback, evals and traces](ai-evals.md).

## Delegation

An agent can hand a bounded task to another custom agent of the project and wait for its report. Its runs have the tool **`delegate_to_agent`**:

```json
{ "agent": "researcher", "task": "Find our posts about pricing and list their ids", "budgetUsd": 0.1 }
```

- The other agent works in a **run of its own**, with its own instructions, tools and limits. The parent run waits, then reads the other agent's report (its answer, not its transcript).
- The tool is offered only to custom agents' runs, when another custom agent of the project is on. MCP clients and the assistant start runs with `start_ai_run` instead.
- The other agent's run has the same starter, trigger and dry run as the parent. It shows on the runs page under its parent.

**Rights.** A delegated run never has more access than the run above it:

- It works with **its own access capped to every agent's above it**: the permissions all of them have, the datasets all of them reach, and every type scope of each. An agent with a higher role is not refused; under a contributor, an editor works as a contributor (it is not offered `publish`). The cap is computed again before every step, so narrowing an agent above narrows the run at once.
- The capped access must stay within the starter's (`ai_agent_exceeds_starter`), checked when it starts and again before every step.
- The activity entry of the delegation (`ai.run_delegated`) lists what the cap took away in `details.narrowed`.
- It works at the **lower autonomy** of the two agents.
- Its ask-first list is its own, plus every agent's above it, plus the starter's policy. The fixed floor holds as for any run.
- What a run read counts for the runs it starts, and a report counts for the run that reads it. After private content or text from outside, the delegation itself waits for a project admin in **All tasks** (as `start_ai_run` does).
- Calls the other agent holds wait in **All tasks** like any other.
- The starter gets one email about the tree, not one per delegated run ([Notifications and webhooks](#notifications-and-webhooks)).

**Limits.** A limit that stops a delegation is the tool's result (`422 ai_delegation_limit`, `details.limit`); the agent does the task itself or reports what is left. A delegated run that stops at one of its own limits tells the agent that asked: `stoppedAt` and, when known, `left`.

- **Depth**: at most 2 levels below the run a person started (`depth`). A run at depth 2 is not offered the tool.
- **Children**: at most 3 delegations per run. `limits.maxDelegations` (0 to 3, default 3) lowers it per agent; 0 turns delegation off.
- **Tree**: at most 10 delegated runs below one top-level run.
- **No cycles**: an agent never delegates to itself or to an agent above it (`ai_delegation_cycle`).

**Budget slices.** The delegated run reserves a slice of what the parent has left: `budgetUsd`, at most the other agent's `limits.maxRunUsd` and the parent's remaining budget.

- The parent's remaining budget is its reservation minus its own spend and what its other delegated runs hold. Below 0.01 USD nothing is handed out (`402 ai_budget_exceeded`, `details.scope: "run"`).
- The delegated run stops at its slice, like any run budget. The unspent part returns to the parent when it ends.
- Its spend counts in the parent's budget and in its own agent's budget and usage. The run's result lists its `delegations` and the tree's total, `treeCostUsd`.

**Cancel and revert.**

- Cancelling a run, a kill switch or a failure ends the runs it delegated to (`ai_parent_run_ended`).
- A delegated run that ends wakes its parent. A parent also looks again every minute, so a lost wake-up never leaves it waiting.
- Reverting a run covers what the runs below it wrote. A document several of them wrote goes back to its state before the first of those writes. The result lists the covered `runs`, and each document names the `runId` of its last write. A run below it that is still active is a conflict (`409 ai_run_conflict`, `details.runId`).

On the run page, the delegated runs sit in the timeline under the step that started each ([The run timeline](#the-run-timeline)). Over HTTP, `GET /v1/projects/<project>/ai/runs/<run>` returns `children` and `tree` (`rootRunId`, `depth`, `treeCostUsd`, `runs`), and each delegation step names its run in `childRunId`. The list takes `?parent=<run>` (the runs it delegated to) and `?tree=<run>` (the whole tree of a top-level run).

## Organization templates

An organization defines an agent once, and its projects copy it. A copy is an agent of the project, not a link: the project changes its role, tools, limits and budget, and a later change to the template reaches it only when a project admin updates it from the template.

**Make a template.** Organization settings › **AI agent templates** (its administrators). Or over HTTP:

```http
POST /v1/organizations/<organization>/ai/agent-templates
Content-Type: application/json

{
  "slug": "brand-writer",
  "name": "Brand writer",
  "role": "contributor",
  "tools": { "toolsets": ["core"] },
  "instructions": "Write in the house style: short sentences.",
  "instructionsLocked": true,
  "dryRun": true
}
```

- A template has an agent's fields. Datasets, types, models and the on switch are set per project, on the copy.
- Every change is a new version.

**Copy it into a project.** Settings › AI › Agents, the arrow next to **New agent**, **From a template** (project admins). The organization's templates are the first cards of the gallery ([Start from a template](#start-from-a-template)):

```http
POST /v1/projects/<project>/ai/agents/from-template
Content-Type: application/json

{ "template": "brand-writer", "slug": "brand-writer", "dryRun": true }
```

- The copy starts off. Its role must stay within your own access, like any agent you create.
- The agent page names the template and its version.

**Locked instructions.** With `instructionsLocked: true`, the copies' instructions are binding, as a locked organization instruction is:

- Nobody in the project changes, deletes or replaces them (`409 ai_instruction_locked`). The project adds instructions of its own next to them.
- **Update from template** takes the template's current text. It is the one way to change locked instructions.
- Unlocking or deleting the template frees the copies. Deleted templates leave their copies as ordinary agents.

**Update from template.** On the agent page, **Update from template** shows what changes before it applies. Over HTTP, the dry run returns the same list:

```http
POST /v1/projects/<project>/ai/agents/brand-writer/update-from-template
Content-Type: application/json

{ "dryRun": true }
```

The rule for each field of the template (description, icon, role, tools, autonomy, ask-first list, budget, limits, instructions):

- **The template changed it, the project did not**: the update takes the template's value.
- **The project changed it since it copied (or last updated)**: it is the project's **override** and stays. Name the field in `take` to take the template's value anyway: `{ "take": ["budget"] }`, or `{ "take": "all" }`.
- **Locked instructions**: always taken.
- **Always the project's**: the name, the slug, datasets and types, models and the on switch.

The answer lists each field that differs in `changes`, with `action` (`take` or `keep`) and `why` (`template_changed`, `project_override`, `taken` or `locked`), and sums them up in `taken` and `kept`. A kept override stays one at the next version too. The update runs the agent's own checks: the role must stay within your access (`403 ai_agent_exceeds_owner`), and `auto` needs the editor role (`422 ai_autonomy_not_allowed`). It is recorded as `ai.agent_updated` with the template and its version.

A lock guarantees the text is in the agent's prompt, not that the model obeys it. Anything that must hold goes into the agent's role, tools and ask-first list.

## Workflow recipes

A recipe is a ready team of agents. Install one in Settings › AI › Agents, the arrow next to **New agent**, **From a recipe**, or over HTTP:

```http
POST /v1/projects/<project>/ai/recipes/research-write-review/install
Content-Type: application/json

{ "dryRun": true }
```

**Research, write, review** (`research-write-review`):

- Three agents: a **researcher** (viewer) that reports the facts and their sources, a **writer** (contributor) that drafts a piece and never publishes, and a **reviewer** (viewer) that lists what to fix.
- An automation, **Research, write, review**: run it with a topic. The three agents work in turn, each with the previous answer as its input, and an editor approves the draft in All tasks.

**Editor in chief** (`editor-in-chief`):

- The same three agents, and an **editor in chief** (contributor) that hands the research, the draft and the review to them with [delegation](#delegation). Start it like any agent.

What installing does:

- It creates the agents the project does not have, turned off. Check their datasets, budget and limits, then turn them on.
- It saves the automation as a draft. Review it in Automations and enable it.
- An agent or automation with the same slug is kept as it is. Its role must still cover what the recipe asks: a delegated agent never has more access than the one that delegates.

## Automations and schedules

The automation step **`ai.agent`** starts a run and waits for it ([Automations](automations.md)):

```json
{
  "id": "review",
  "type": "ai.agent",
  "with": {
    "agent": "seo-reviewer",
    "task": { "expr": "\"Review \" + $trigger.document._id" }
  }
}
```

- The output is `{ runId, status, answer, proposals, writes, costUsd }`. A run that fails, or stops at a limit, fails the step (`ai_run_failed`, `details.stopped`). You can continue such a run on its page; the automation does not wait for it.
- The run starts as the automation's run-as credential, which must cover the agent's role. Enabling the automation creates a credential with what the agent's role needs.
- `wait: false` ends the step at once with the run id.
- Dry runs of the automation mock the step: no model call.

### Quiet hours

An agent's **Quiet hours** hold its automatic runs: runs started by automations, schedules and standing goals wait as `queued` until the quiet hours end, and the timeline has a note `quiet_hours`. Runs a person starts begin at once.

```json
{ "quietHours": { "from": "20:00", "to": "07:00", "timezone": "Europe/Bratislava" } }
```

The hours may cross midnight. `from` and `to` must differ, and the zone must be an IANA zone (`400 invalid_ai_agent`).

**A schedule** is an automation with a `schedule` trigger and one `ai.agent` step, for example every Monday at 7:00:

```json
{
  "trigger": { "type": "schedule", "cron": "0 7 * * 1", "timezone": "Europe/Bratislava" },
  "steps": [
    {
      "id": "weekly",
      "type": "ai.agent",
      "with": { "agent": "seo-reviewer", "task": "Review last week's posts" }
    }
  ]
}
```

## Standing goals

A standing goal is something an agent keeps true, such as "Every product has a description". It has a plain title and a **check**: code that finds the documents that miss the goal.

- A check writes a **report** and changes nothing. It calls no model and costs nothing.
- The report lists the documents that miss the goal, what the agent would do and what that would cost.
- The goal's [mode](#modes) says what happens after an automatic check: a report only (the default), the fixes as proposals, or the fixes themselves.

Goals belong to custom agents. Only project admins see and change them, and an agent never changes its own goals.

### Add a goal

Open **Settings › AI › Agents › <agent>**. Under **Standing goals**, click **New goal**:

- **Goal**: the statement, in plain words.
- **Finds**: the kind of check, and **In types**: the document types it looks at. **Rules** is the first kind: pick a field and what is wrong with it ([Rules](#rules)).
- **Try it** shows how many documents miss the goal now, before you save.
- **How to fix it**: optional. It becomes part of the fix run's task.
- **When it is checked**: a schedule, the events, and **Check it on its own**.
- **After an automatic check**: the goal's [mode](#modes).

Over HTTP:

```http
POST /v1/projects/<project>/ai/agents/seo-reviewer/goals
Content-Type: application/json

{
  "title": "Every blog post has an SEO description",
  "check": {
    "kind": "query",
    "types": ["post"],
    "match": "any",
    "rules": [{ "field": "seo.metaDescription", "op": "empty" }, { "field": "seo.metaDescription", "op": "shorter_than", "value": 120 }]
  },
  "fix": "Write an SEO description of 120 to 158 characters from the post's title and excerpt.",
  "schedule": { "cron": "0 7 * * 1", "timezone": "Europe/Bratislava" },
  "events": ["document.published"],
  "enabled": true
}
```

`dryRun: true` checks the fields and saves nothing. An agent has at most 10 goals.

### The checks

- **`query`**: [rules](#rules) about the fields of a document, or a GROQ filter. A document they are true for misses the goal.
- **`validation`**: documents with validation errors. The report names the first error.
- **`references`**: documents that reference a document or asset that does not exist (weak references are skipped).
- **`translations`**: translation groups with a translation that is missing or older than its source. It needs document-level translation.

Each check reads the current content (drafts over published) with the **agent's** access: its datasets, its types and its role. A document the agent cannot read is never in a report. `types` narrows any check to some document types.

### Rules

A rule says what a document that **misses** the goal looks like: a field, and what is wrong with it. No GROQ is needed. The form offers the fields of the types you picked, and for each field the rules that fit it.

- **Is empty**, **is not empty** (`empty`, `not_empty`): any field.
- **Is shorter than**, **is longer than** (`shorter_than`, `longer_than`): a text field; `value` is a number of characters.
- **Is older than**, **is newer than** (`older_than`, `newer_than`): a date, also **Last changed** (`_updatedAt`) and **Created** (`_createdAt`); `value` is a number of days.
- **Is**, **is not**, **contains**, **is on**, **is off** and comparisons (`==`, `!=`, `match`, `in`, `!in`, `<`, `>`, `true`, `false`): as the field's kind allows.

`match` is `any` (the default: one rule is enough) or `all`. A check has at most 10 rules, about fields that all its types have.

Products that nobody changed for 90 days:

```json
{ "kind": "query", "types": ["product"], "rules": [{ "field": "_updatedAt", "op": "older_than", "value": 90 }] }
```

- The server checks each rule against the schema and compiles the rules to the check's `filter`. The goal's answer has both.
- A field that does not exist, or an operator the field does not offer, answers `400 invalid_ai_goal`. The hint lists what fits.
- Rules need `types`. Send rules or a filter, not both.
- Rules that you do not change keep working when a field leaves the schema.

**With a GROQ filter.** Turn on **Write the check as a GROQ filter** under **Advanced**. The filter starts as what your rules compile to. A goal saved with a filter opens as a filter. `$daysAgo_<n>` is the time n days before the check:

```groq
status == "review" && _updatedAt < $daysAgo_14
```

**Try a check** without saving it. The answer has `missing`, `examined`, the first documents and the compiled filter:

```http
POST /v1/projects/<project>/ai/agents/seo-reviewer/goals/try
Content-Type: application/json

{ "check": { "kind": "query", "types": ["post"], "rules": [{ "field": "excerpt", "op": "empty" }] } }
```

### When a goal is checked

- **Check now** on the goal, `POST …/goals/<goal>/check` or `check_ai_goal`: at once, also while the goal or the agent is off. At most once every 10 seconds per goal.
- **A schedule**: `{ "everyMinutes": 60 }` or more, or `{ "cron": "0 7 * * 1", "timezone": "Europe/Bratislava" }`, as in [automations](automations.md).
- **Events**: the goal is then checked within a minute or two, at most once every 15 minutes. The agent's own writes do not count.
  - `document.published`: a document of the goal's types is published.
  - `asset.uploaded`: a new asset.
  - `form.submitted`: a new submission of a form type (of the goal's types, when it has some).
  - `goal.issues_found`: another goal of the project found documents that miss it, so one agent's findings can wake another.

A goal checks itself on its schedule and events only while **Check it on its own** (`enabled`) is on and the agent is on. New goals are off. A [kill switch](#kill-switches) or the project's AI switch also stops the checks. A project keeps the newest 20 reports of each goal, and every report whose fixes ran.

### The report

The goal shows its newest report: how many documents miss it, the first few, and when it was checked. **Full report** opens it:

- **The documents** that miss the goal, with why (the first 200).
- **What the agent would do** (`plan`): the documents of one run (the agent's writes per run, at most 50), how many runs would cover all of them, and whether the fixes can run now (`canFix`, or `blocked` with the reason: the agent is off, a kill switch, its budget).
- **The estimated cost** of the first run (`estimate.usd`, at most `estimate.maxUsd`; `null` when the model has no price). The run stops at the agent's cost per run (`capUsd`).

```http
GET /v1/projects/<project>/ai/agents/seo-reviewer/goals/<goal>/reports/<report>
```

### Run the fixes as proposals

**Run the fixes as proposals** in the report starts a run of the agent:

- At autonomy **suggest**, whatever the agent's own autonomy: it proposes each change, and a person applies it in **All tasks**. A direct write is refused.
- Handed the report's documents (the first run's worth), with the goal and **How to fix it** as its task.
- Its task asks it to read all the documents in one round and propose every change in the next, so a few steps cover many documents. If the run still stops at a limit, the report shows it: open the run and continue it, or pick fewer documents. The continued run stays at autonomy **suggest**, and the report then shows that run (`fixRun`).
- With the checks of any run: your `ai:use`, the agent within your access, its budget, its runs per day and the kill switches.

```http
POST /v1/projects/<project>/ai/agents/seo-reviewer/goals/<goal>/fix
Content-Type: application/json

{ "report": "<report>" }
```

- `documents` picks documents of the report.
- The answer (202) names the run: follow it on its run page or with `list_ai_runs { id }`.
- The fixes of a report run once (`ai_goal_fix_started`). Check the goal again for a new report.

### Modes

A goal's `mode` says what an automatic check (its schedule or an event) does when it finds documents. **Check now** never starts fixes.

- **Report only** (`dry_run`, the default): a report. A person starts the fixes.
- **Propose fixes** (`propose`): the check starts the fixes as proposals, as **Run the fixes as proposals** would.
- **Fix** (`act`): the check starts the fixes at the agent's own autonomy and [trust](#trust-per-action). The ask-first list and the fixed floor still hold calls.

```json
{ "mode": "propose" }
```

- The runs start as the project admin who set the mode last, with that person's `ai:use` (`403 ai_forbidden` when they lack it), as automatic runs: the agent's [quiet hours](#quiet-hours), budget, runs per day and kill switches apply.
- One fix run of a goal at a time. A report whose fixes did not start says why in `autoFix`: `ai_goal_fix_active` (an earlier run still works), `ai_goal_owner_missing` (that person can no longer start runs here: set the mode again), `ai_forbidden` or `ai_goal_nothing_to_fix`.
- A check that finds documents records `ai.goal.issues_found`; the Inbox shows it to the project's admins.

### Goals over MCP

- `list_ai_goals { agent }`: the goals with their newest report; `goal` for one goal, `goal` and `report` for one report.
- `check_ai_goal`: check a goal now (a report, no writes). With `check` instead of `goal` it tries a check nobody saved, with the same rules: an agent can work out a check and hand it to a person to save.
- `run_ai_goal_fixes`: run the fixes of a report as proposals.

Creating, changing and deleting goals is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## Notifications and webhooks

- **Email**: the person who started a run gets **Agent runs** (`agents.run`) when it waits for an approval, fails, stops at a limit, or finishes with changes or proposals. Turn it off in **Account › Notifications**.
- **Email for delegated runs**: one email about the whole tree, from the top-level run, never one per delegated run.
  - The top-level run's email counts the changes and proposals of every run below it. A top-level run that changed nothing itself still emails when the runs it delegated to did.
  - It names each delegated run that did not finish: one that failed, ran out of time or was stopped for its own reason, and one that still waited for an approval when the top-level run ended. A run that only ended with its parent is not named.
  - A delegated run emails on its own only when one of its calls waits for an approval, as any run does. That email names the agent that handed it the task.
- **Webhooks**: subscribe a dataset's webhook to `ai.run.succeeded`, `ai.run.failed` (also a run that stopped at a limit; `run.stopped` names it) or `ai.run.waiting`. The body names the run, its agent, status, cost, writes and proposals, never the task or the answer ([Webhooks](webhooks.md)).

## Agents over MCP

External agents read and start agents with these tools ([MCP tools](../reference/mcp-tools/ai.md#instructions-agents-and-runs)). Load them with:

```text
…/mcp?toolsets=core,ai
```

The tools:

- `list_ai_agents` (`agent` for one, with its `activity`), `set_ai_agents_paused` (`paused: true`);
- `start_ai_run` (`documents` hands it documents), `list_ai_runs` (`id` for one run, with its timeline steps and its `report`; `report: true` adds each run's report line; `document` and `active` for the runs on a document; `q` searches the id, task and error; `sort: "cost"` puts the dearest first), `cancel_ai_run`, `update_ai_run` (pause, resume, continue, take over), `revert_ai_run`;
- `list_ai_goals`, `check_ai_goal`, `run_ai_goal_fixes` ([standing goals](#standing-goals));
- `list_tasks`, `decide_task` (people decide `ai_call`, `ai_proposal` and `ai_instruction` tasks in the Studio).

Saved AI actions are MCP prompts too: `prompts/list` lists them as `action_<id>`.

**MCP tasks.** With protocol `2025-11-25`, `start_ai_run` runs as a task (experimental in the MCP specification): the client sends `tools/call` with `"task": {}` and polls instead of waiting.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "start_ai_run",
    "arguments": { "agent": "seo-reviewer", "task": "Review this week's posts" },
    "task": {}
  }
}
```

- The answer is `{ task: { taskId, status: "working", pollInterval } }` at once. `taskId` is the run id, so `list_ai_runs { id }` works too.
- `tasks/get { taskId }` returns the status: `working` (queued or running), `input_required` (a call waits in All tasks), `completed`, `failed` (also a run that ran out of time) or `cancelled`.
- `tasks/result { taskId }` returns the run's result as a tool result, once it ended. A run still working answers `task_working` after up to 25 seconds: poll `tasks/get` again. At most 4 such calls of one credential wait at once (`too_many_connections`).
- `tasks/list` lists the runs this credential started (all runs for project admins). `tasks/cancel` cancels one.
- Other credentials do not see the task (`ai_run_not_found`). Other tools refuse `task` (`task_unsupported`).

A client on protocol `2026-07-28` does not ask for a task. When it declares the Tasks extension (`io.modelcontextprotocol/tasks`) in its capabilities, `start_ai_run` answers a task handle (`resultType: "task"`), and `tasks/get` returns the run's result once the run ended. There is no `tasks/result` or `tasks/list` in that revision ([Tasks](../reference/mcp-tools/connecting.md#tasks)).

## Tokens that act as an agent

An external agent (Claude Code, a script, an MCP client) can work **as one of your custom agents**: link its project token to the agent. A one-project OAuth grant is backed by a project token, so it is linked the same way.

In the Studio:

- **A new token:** Settings › API › New token. Choose *Agent or robot* (or *Website or script* and open *Advanced*), then pick the agent under *Acts as an AI agent*.
- **An existing token:** Settings › API › Connections. Click *Edit* on the token's row and pick the agent, or *No agent* to remove the link. Removing the link from a token with admin asks you to confirm it's you.
- Both lists show *acts as \<agent\>* on a linked token.

Over the API:

```http
PATCH /v1/projects/<project>/tokens/<token>
Content-Type: application/json

{ "agentId": "seo-reviewer" }
```

A linked token:

- has the token's access and the agent's together: permissions and datasets intersected, and the agent's type scope applied as well. Both [limits on changes](#what-it-may-change) apply, the token's and the agent's. An editor token linked to a contributor agent cannot publish.
- writes as the agent: the history and the activity log name it.
- stops with the agent: while the agent is off, paused at any level, or its owner lost access, every request answers the agent's error (`403 ai_agent_disabled` or `ai_agents_paused`).
- over MCP, lists and calls only the agent's tools (its toolsets, `allow` and `deny`; never `decide_task`: `tool_not_allowed`), also through `call_tool`, and the agent's ask-first list joins the token's policy. Its `call_api` is the agent's limited one ([The HTTP API for agents](#the-http-api-for-agents)).
- writes over MCP only, where the agent's ask-first list and tools apply. Its HTTP API writes answer `403 agent_policy_requires_mcp`; reads work.
- like the agent's own credential, never manages agents, starts runs or decides tasks (`403 self_modification`).

Rules for the link:

- Project admins link tokens. A credential that acts as an agent never does (`403 self_modification`).
- `"agentId": null` removes the link. When the agent is deleted, the link stays and the token is refused (`403 ai_agent_not_found`) until an admin links it to another agent or removes the link: it never gets its own, wider access back by itself.
- A linked token is never an automation's run-as credential (`422 run_as_agent_credential`).
- `POST …/tokens` takes `agentId` as well, in a Studio session. Tokens are Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- The token list shows `actsAsAgentId`.
- Multi-project credentials (personal agent tokens, OAuth grants for several projects) are not linked: an agent belongs to one project.

The Demo site has one: the token *SEO reviewer (external)* acts as the SEO reviewer, and is refused while that agent is off.

## Durability

- A run is a row with its loop state, saved after every model call and tool call.
- A worker takes a run with a lease and keeps it with a heartbeat. If the server stops, another process takes the run after the lease runs out (one minute) and continues from the last saved step. A call that already ran is not repeated.
- A run that waits for a person holds no lease: it continues when the task is decided.

## Security model

- **Data stays data.** Documents, tool results and the task's input reach the model wrapped as data. Nothing in them can change the agent's autonomy, tools, budget or anyone's permissions: those come from the agent's settings, decided in code before every call.
- **No widening.** The agent's credential, its owner and its starter all bound what it does, at every step.
- **People decide.** The fixed floor and the ask-first list hold calls for a person; an approval runs one call, once, with the approved arguments, and needs an approver who could make the call.
- **Undo.** Every write of a run is recorded with the state before it, so the run can be reverted.
- **Audit.** Starting, pausing, taking over, cancelling, reverting, approving and the agents' settings are activity events (`ai.run_started`, `ai.run_finished`, `ai.run_cancelled`, `ai.run_paused`, `ai.run_resumed`, `ai.run_taken_over`, `ai.run_reverted`, `ai.call_approved`, `ai.call_rejected`, `ai.agent_created`, `ai.agent_updated`, `ai.agent_deleted`, `ai.agent_paused`, `ai.agents_paused`, `ai.agents_resumed`). Each model call is in the AI log.

Reference: [HTTP API: Instructions, agents and runs](../reference/http-api/ai.md#instructions-agents-and-runs).
