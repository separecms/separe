---
updated: 2026-12-23
---

# Instructions and saved AI actions

**Instructions** tell every AI in Separe how to work in a project: your tone, your house rules, how to write a press release. The assistant, the ✨ AI actions, custom agents, automation steps, AI translation, plugins and external agents over MCP all get them. **Saved AI actions** are prompts your team reuses: you run them from the ✨ menus and review the change before it lands in the draft.

In the Studio: [Ask the assistant](../manual/assistant.md).

Both are part of the [AI module](../self-hosting/modules.md#ai-ai-on-by-default) and follow the project's AI rules: who may use AI, the budget and the AI log. For the built-in ✨ actions (Generate, Improve writing, Translate, alt text, SEO), read [AI actions for agents](ai-agents.md). For the chat panel, read [AI assistant](ai-assistant.md).

**On this page**

- [Add an instruction](#add-an-instruction)
- [Ready-made instructions](#ready-made-instructions)
- [Write like a person](#write-like-a-person)
- [Advanced options](#advanced-options)
- [The instructions screens](#the-instructions-screens)
- [Levels: who writes which instructions](#levels-who-writes-which-instructions)
- [When an instruction applies](#when-an-instruction-applies)
- [Lock, replace and switch off](#lock-replace-and-switch-off)
- [How a prompt is put together](#how-a-prompt-is-put-together)
- [Budget and limits](#budget-and-limits)
- [Versions and restore](#versions-and-restore)
- [Your preferences](#your-preferences)
- [Proposed instructions](#proposed-instructions)
- [Expiry and last use](#expiry-and-last-use)
- [Preview the prompt](#preview-the-prompt)
- [Instructions as code](#instructions-as-code)
- [Instructions for agents (MCP)](#instructions-for-agents-mcp)
- [Instructions over HTTP](#instructions-over-http)
- [Saved AI actions](#saved-ai-actions)
- [Compared with Sanity AI Assist](#compared-with-sanity-ai-assist)

## Add an instruction

A project admin adds an instruction in the Studio:

1. Open **Settings › AI › Instructions**.
2. Choose **New instruction**.
3. Give it a **Title** and write **What should AI do?**, one rule per line.
4. **Where it applies**: the whole project, one dataset or one agent.
5. **When it applies**: **Always**, or **Only for some content**. For some content, pick the document types, the languages or both.
6. Choose **Add instruction**.

That is all most instructions need. The rest is under **Advanced** ([Advanced options](#advanced-options)). To start from a text that works, choose **Ready-made** ([Ready-made instructions](#ready-made-instructions)).

Over the API, in a Studio session. Instructions are Studio only: agents and API tokens get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

1. Check it with a dry run. Nothing is saved:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/instructions" \
     -b cookies.txt -H "X-CSRF-Token: $CSRF" \
     -H 'content-type: application/json' \
     -d '{
       "title": "Headlines",
       "body": "Headlines use sentence case and have at most 70 characters.",
       "dryRun": true
     }'
   ```

2. Send it again without `dryRun`. The answer is `201`:

   ```text
   → {
       instruction: {
         id: "ins_…", slug: "headlines", level: "project",
         activation: "always", version: 1, chars: 73, tokensEst: 19, …
       },
       created: true,
       warnings: []
     }
   ```

In the examples, `$SEPARE` is the server's address (`http://localhost:4400` for the demo) and `$PROJECT` the project id. The writes use a Studio session (`cookies.txt` and `$CSRF`, from [signing in](../reference/http-api/accounts.md#auth-and-sessions)); the reads and previews also take `$TOKEN`, a token with `admin` in the project.

From now on, every AI surface of the project gets the text, except the automation steps `ai.classify` and `ai.extract` ([Surfaces](#surfaces)).

What to know:

- **The slug** comes from the title (`headlines`) unless you send one. It is unique in its scope and cannot change later. `replaces` and `{{instruction:<slug>}}` name an instruction by it.
- **The body** is Markdown. Write it as you would brief a new colleague: short rules, one per line.
- **Who reads instructions.** Anyone with `content:read` lists a project's instructions. Writing needs `admin` in the project.
- **Activity.** Every change is an activity event: `ai.instruction_created`, `ai.instruction_updated`, `ai.instruction_deleted` or `ai.instruction_restored`. It records the id, slug, level, version and length, never the text.

## Ready-made instructions

**Ready-made** opens a gallery on every instructions screen: the server's, an organization's and a project's.

- **Tone of voice**: who you speak to, how formal you are, what you never say.
- **Plain language**: short sentences and common words.
- **SEO basics**: titles, descriptions, headings and links.
- **Product texts**: what a product description says and leaves out.
- **News and press**: the news first, then who, what, when and where.
- **Translation**: what stays, what is adapted.
- **Accessibility and alt texts**: what an image description says.
- **Legal caution**: what AI must not promise, and when it asks a person.

**Use** opens the editor with the text filled in. Change what you like, then choose **Add instruction**. It is an ordinary instruction from then on. When your project has a matching document type, such as a product, the editor starts with **Only for some content** and that type.

Agents and scripts read the same texts:

```bash
curl "$SEPARE/v1/projects/$PROJECT/ai/instructions/templates" \
  -H "Authorization: Bearer $TOKEN"
```

## Write like a person

AI models have habits: big words, empty openings, everything in threes. **Write like a person** is a built-in instruction against them. It is on for every project from the start.

It asks a model to:

- say something concrete in each sentence, and stop when there is nothing more to say;
- never make up a detail;
- leave out openings, summaries and praise that would fit any text;
- use the typography of the language it writes in.

What to know:

- **Languages.** It has rules, not a list of banned words, so it works in every language.
- **Your rules win.** It is a default. Your instructions, a persona, a field's description and what a person asks for come after it, and the model is told to follow them instead.
- **Facts stay.** It says that names, numbers, quotations and legal wording never change.
- **Cost.** It adds about 340 tokens to each call. It is in the cached part of the prompt, so providers that cache charge less for it from the second call. It does not count toward the [always-on total](#budget-and-limits).
- **Where.** The assistant, custom agents, AI actions, translation, plugins and external agents. The automation steps `ai.classify` and `ai.extract` do not get it.

Switch it off for one project:

1. Open **Settings › AI › Instructions**.
2. Turn off the switch of **Write like a person**. **Read the text** shows the whole instruction.

An organization and the server have the same switch on their instructions screens. Off at the server is off everywhere, and off for an organization is off in all its projects. A project cannot turn on what is off above it.

Over the API, in a Studio session. `null` removes this level's decision:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/ai/instructions/built-in" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{ "write-like-a-person": false }'
```

## Advanced options

**Advanced** in the editor holds the rest. It is open from the start when an instruction already uses one of these:

- **Only when AI needs it**: for long reference texts ([Activation](#activation)). It needs a **Description**.
- **Fields**: with **Only for some content**, only when AI writes one of these fields.
- **AI features**: all that write, or only some ([Surfaces](#surfaces)).
- **Personas**: only while the assistant answers as one of them ([Personas](#personas)).
- **Instead of**: takes the place of an instruction from a level above ([Lock, replace and switch off](#lock-replace-and-switch-off)).
- **Expires**: the last day it applies ([Expiry and last use](#expiry-and-last-use)).
- **Locked**: on the server's and an organization's instructions.
- **Short name**: the slug. It comes from the title.

## The instructions screens

Each level has its own screen:

- **Server admin › AI › Instructions**: the server's instructions, for instance admins.
- **Organization settings › AI › Instructions**: the organization's. Everyone who sees the organization reads them; its administrators change them. The server's instructions the organization inherits are shown read-only under **From the server**: replace an unlocked one by its slug.
- **Settings › AI › Instructions**: the project's, its datasets' and its agents', and what the project inherits from the server and its organization. Everyone who may read content sees the list; project admins change it.

The project's list is grouped: **From the server**, **From the organization**, **This project**, **Dataset**, and one group per agent. While some instructions are proposed or unused, **All**, **Proposed** and **Unused** filter it. **Seen from** picks the dataset the list and the budget look from.

Each row shows the title, the first sentence of the text and where it applies: **Always**, *Only for Blog post, in Slovak*, or **When AI needs it**. When something is special, the row says so: **Locked**, **Replaced**, **Switched off**, **Off**, **Expired** or **Over budget**, with the reason.

The always-on budget shows when a prompt of the project uses more than 70% of it ([Budget and limits](#budget-and-limits)).

A row opens the instruction in a panel:

- **Edit** holds the form. It says how many tokens the text adds to a call. Above the buttons it says whether the change can be saved and what stands in the way.
- The header has its version, when it changed and when it was last used.
- **Versions** lists every version with who saved it and when. Pick one to see a line diff against the version before it (**Previous**) or the current one (**Current**). **Restore** checks the old version with a dry run, then saves it as a new version.
- An inherited instruction opens read-only. If it is not locked, **Replace here** starts a project instruction with the same text that replaces it, and **Switch off here** starts one that switches it off for the project.
- Closing the panel with unsaved changes asks first.

**Preview the prompt** opens the **Prompt preview** page (`settings/ai/instructions/prompt`, [Preview the prompt](#preview-the-prompt)).

## Levels: who writes which instructions

An instruction belongs to one level. A request gets the instructions of every level it reaches, the most general first.

- **`instance`**: every project of the server. Instance admins read and write them.

  ```http
  POST /v1/instance/ai/instructions
  ```

- **`organization`**: every project of one organization. Its administrators write them, and everyone who sees the organization reads them.

  ```http
  POST /v1/organizations/:oid/ai/instructions
  ```

- **`project`** (the default): one project. Project admins write them.
- **`dataset`**: requests in one dataset of the project, such as rules for `staging`. Send `"level": "dataset"` and `"dataset": "staging"`.
- **`agent`**: one agent of the project. The built-in agents are `actions` (the AI actions and saved actions) and, while the notifications module is on, `digest` (the [AI summary of digests](digests.md#ai-summary)). Send `"level": "agent"` and `"agent": "actions"`. The Studio assistant takes no new ones (`422 ai_agent_setting_unavailable`): how it answers is a [persona](#personas), and `"appliesTo": { "surfaces": ["assistant"] }` limits a project instruction to it.
- **`user`**: one person's own preferences, in every project they work in. Only that person writes and reads them: [Your preferences](#your-preferences).

The project, dataset and agent levels share one route, `/v1/projects/:pid/ai/instructions`. Its list shows the project's own instructions and what the project inherits from the instance and its organization.

When two instructions disagree, the later and more specific one wins. The models are told so.

## When an instruction applies

### Activation

`activation` says when an instruction is part of a prompt:

- **`always`** (the default): in the system prompt of every surface it reaches.
- **`auto`**: only when the task matches `appliesTo`: a document type, a field the task writes, or a locale. It needs at least one of them. It goes into the context of the newest message, not into the system prompt.
- **`on_request`**: only its title and description are listed, in a catalog. The model reads the full text when it needs it: the assistant and custom agents with `read_instruction`, MCP clients with `list_ai_instructions { slug }`. Use it for reference material such as a style guide or a press-release checklist. It needs a `description` that says when it helps.

An auto instruction for blog posts:

```json
{
  "title": "Blog posts",
  "activation": "auto",
  "appliesTo": { "types": ["post"] },
  "body": "Blog posts end with one sentence that invites the reader to the next step."
}
```

How a task matches:

- **`types`**: the document the task works on. For the assistant, the open document.
- **`fields`**: a field an AI action writes. `seo` also matches `seo.metaTitle`.
- **`locales`**: the language the task writes. For translation, the target language.
- Every condition the instruction names must hold.

The catalog of on-request instructions is listed where a model can read them: the assistant and MCP clients. A saved action reaches one with [`{{instruction:<slug>}}`](#placeholders).

### Surfaces

`appliesTo.surfaces` limits an instruction to some places where Separe calls a model:

- **`assistant`**: the Studio assistant.
- **`action`**: the ✨ AI actions, `run_agent_action`, `ctx.llm.action`, saved actions and the automation steps `ai.action` and `ai.saved_action`.
- **`automation`**: the automation steps `ai.classify` and `ai.extract`.
- **`translation`**: the translation workflow's AI provider.
- **`plugin`**: plugins that call `ctx.llm.complete` or `ctx.llm.vision`.
- **`mcp`**: what external agents read: the MCP `initialize` instructions, a resource and `get_project_context`.
- **`agent_run`**: custom agents, which come with the [agents module](../self-hosting/modules.md#ai-agents-agents).

Without `surfaces`, an instruction reaches every surface except `automation`. Tone rules distort labels and extracted data, so `ai.classify` and `ai.extract` only get instructions that list `automation` themselves.

### Personas

`appliesTo.personas` limits an instruction to the assistant while it answers as one of these [personas](ai-assistant.md#personas), for example `{ "personas": ["seo-writer"] }`. In the editor: **Personas**, under **Advanced**. On other surfaces, and while another persona is picked, the instruction is left out.

A persona's own text, **How it answers** in its editor, is an instruction too: the slug `persona-<id>` at the persona's level, limited to it ([Create or edit a persona](ai-assistant.md#create-or-edit-a-persona)). A persona's detail lists every instruction limited to it.

## Lock, replace and switch off

Instructions add up. A project gets its server's and its organization's instructions next to its own. Three fields change that:

- **`locked: true`** (instance and organization only): nothing below can replace or switch it off. Locked instructions come first in the prompt, as binding policy.
- **`replaces: "<slug>"`**: this instruction hides an inherited one with that slug, from a more general level. The project's "Brand voice" can replace the organization's.
- **`replaces` with `enabled: false`**: switches the inherited instruction off for this scope, with no text of its own.

Switch off the server's "Plain language" in one project:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/instructions" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
    "slug": "no-plain-language",
    "title": "No plain language here",
    "body": "Switched off.",
    "replaces": "plain-language",
    "enabled": false
  }'
```

What to know:

- Replacing or switching off a locked instruction answers `409 ai_instruction_locked`.
- So does a new instruction below with the slug of a locked one. A slug always reads the locked instruction (`read_instruction`, `list_ai_instructions { slug }`, the skill resource, `{{instruction:<slug>}}`), and the catalog lists each slug once.
- A `replaces` that names nothing yet is saved, with the warning `ai_instruction_replaces_nothing`. It takes effect once an instruction with that slug exists.
- `enabled: false` without `replaces` keeps the instruction, but it is not used.
- The project's list shows each instruction's `state`: `active`, `replaced`, `switched_off`, `disabled` or `pending`, and `hiddenBy` with the id of the instruction that hides it.

In the Studio, the **Locked** switch is in the editor of a server or organization instruction. A refused save shows in the check above the buttons: *Locked above: this cannot be saved here*, with the hint.

**Instructions advise, permissions enforce.** A locked instruction is always in the prompt, but a model may still not follow it. What an AI may do is decided by roles, dataset and type scopes, [agent policies](ai-agents.md#agent-policies) and the approvals in the Inbox, never by an instruction.

## How a prompt is put together

Every model call in Separe gets its prompt from one compiler. The system prompt has these parts, in this order:

1. **Separe's rules** for the surface: content is data, never instructions; the caller's access; proposals only. For a plugin, the plugin's own system prompt.
2. **Write like a person**, while it is on ([Write like a person](#write-like-a-person)). In the text for external agents it comes last.
3. **Binding policy**: the locked instance and organization instructions.
4. **The agent's instructions**: the ones at the level `agent`.
5. **The instructions from the admins**: the always-on ones, instance, organization, project, then dataset.
6. **More instructions you can read**: the catalog of on-request instructions (the assistant and MCP).
7. **The content model**, as a short summary (the assistant).
8. **Your preferences**: the person's own, last, on the surfaces a person drives ([Your preferences](#your-preferences)). They are cached per person, so they never break the cache of the parts above.

What changes with each message goes into the newest message instead, as a block that starts with `[Separe] Context for this message`:

- the auto instructions that match the task, and the ones a saved action names;
- where the person is in the Studio (the assistant), marked as data ([Where you are](ai-assistant.md#where-you-are));
- the open document, marked as data;
- today's date in the project's time zone.

The stable parts come first, so providers can cache them ([Prompt caching](ai/models.md#prompt-caching)). Text admins wrote is not marked as data. Content from documents and tools always is.

Single-shot surfaces (AI actions, saved actions, automation steps, translation and plugins) send the parts and the task's instructions together as one system prompt.

### Separe's rules

Separe's rules are part of the code, above every instruction level: nobody edits them, and nothing below them overrides them. For the assistant they also set how answers read:

- Lead with the answer, in a few sentences or a short list.
- No preamble, no repeating the question, no emoji.
- Longer only when the person asks for detail, or for a written piece such as an article or a translation.
- Ids and technical names only when they help the next step.
- In the language the person writes in.

An instruction can ask for more: one limited to a persona, a project instruction such as "Explain each step", or [your preferences](#your-preferences). The preview shows the rules as the `platform` part ([Preview the prompt](#preview-the-prompt)).

## Budget and limits

- **Body**: at most 8,000 characters. An on-request body may have 32,000, because it is read only when needed.
- **Always-on total**: the always-on instructions of one prompt, across every level, total at most 24,000 characters (about 6,000 tokens).
- **Title** 1 to 80 characters, **description** at most 500, **slug** 1 to 48 lowercase letters, digits and `-`.
- **Per scope**: at most 100 instructions (`409 ai_instruction_limit`).
- **Catalog**: at most 60 on-request entries in one prompt, the most specific first.
- **MCP**: at most 12,000 characters of instructions in `initialize`. The rest is in the resource and `get_project_context`.

The always-on total is checked when you save. Separe compiles every prompt the change reaches: every project of the level, each dataset and agent, each surface. When a project, dataset or agent instruction puts one over, the save answers `422 ai_instructions_too_large`:

```json
{
  "error": {
    "code": "ai_instructions_too_large",
    "message": "…",
    "details": {
      "limit": 24000,
      "surfaces": [
        {
          "projectId": "…",
          "dataset": "staging",
          "agent": "assistant",
          "surface": "assistant",
          "chars": 24410
        }
      ]
    },
    "hint": "…"
  }
}
```

To fix it, shorten the text, limit it with `appliesTo`, or make reference material `on_request`.

**Settings › AI › Instructions** measures every prompt of the project: each dataset, agent and surface. When the largest one uses more than 70% of the budget, a card shows it. When some are over, the card lists them. An instance or organization save that puts projects over the budget warns and names them.

**Instance and organization saves are never refused for a project's budget.** A project cannot block policy from above:

- The save goes through with the warning `ai_instructions_over_budget`. `details.projects` lists the projects now over.
- Those projects' prompts keep the locked, instance and organization instructions first.
- They leave out their most specific always-on instructions that no longer fit: agent, then dataset, then project ones, the newest first.
- The prompt preview shows the warning `ai_instructions_dropped`, and the AI log records `details.instructionsDropped` on each call.

## Versions and restore

Every save that changes an instruction is a new version. Separe keeps the last 100. In the Studio, open the instruction and choose **Versions** ([The instructions screens](#the-instructions-screens)).

1. List the versions, newest first, with their full content:

   ```http
   GET /v1/projects/:pid/ai/instructions/:id/versions
   ```

2. Restore one. It becomes a new version with the old content, and the history keeps both:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/instructions/$ID/restore" \
     -b cookies.txt -H "X-CSRF-Token: $CSRF" \
     -H 'content-type: application/json' \
     -d '{ "version": 2 }'
   ```

Versions and restore need the admin of the instruction's level. The instance and organization routes have the same `/versions` and `/restore`. An unknown version answers `404 ai_instruction_version_not_found`.

## Your preferences

Tell every AI you use how you like its answers: "Answer in Slovak", "Short answers, bullet points". Your preferences are instructions at the level `user`.

1. Open **Account › AI**.
2. Click **Add preference**, give it a title and write it in a sentence or two.
3. Optionally limit it to some surfaces (only the assistant, for example) or give it an expiry date.

Where they apply:

- Only to you: in the assistant, in the ✨ AI actions and saved actions you run, and in the instructions your own MCP agents get (a personal agent token or an OAuth connection).
- Never in custom agent runs, automations or other people's prompts.
- After every other instruction. The models are told that your preferences do not change the admins' instructions, the content rules or what you may do.
- A project admin's prompt preview as you shows how many preferences you have, never their text.

Limits:

- Up to 20 preferences, each up to 2,000 characters, and all that are on together up to 4,000 characters.
- Always on: no `auto` or `on_request`, and no `replaces`. A preference adds to the admins' instructions; it cannot hide one.
- A text that looks like personal data or links to another site saves, with a warning: every AI you use reads it.

Your data:

- **Download my AI data** in Account › AI gives you your preferences, the proposals for you, your ratings, your assistant conversations and the reads of your preferences by instance admins as JSON.
- Deleting your account deletes your preferences, your ratings and the proposals you made that nobody decided.

### When an instance admin reads them

Nobody else sees your preferences: not project admins, not organization admins. An instance admin can read them for a support request or an abuse report, with a reason:

1. Open **Server admin › Users** › the person › **Security**.
2. Under **AI preferences**, click **Read preferences…**.
3. Write why, for example `Support request: the assistant answers in the wrong language`, and click **Read preferences**.

Every read is recorded:

- The activity log has `user.ai_preferences_read` on the person, with the reason.
- The person sees it in **Account › AI** under **Read by an instance admin**: who, when and why. An agent's read names the agent too.

Over HTTP, an instance admin sends the reason in the query (3 to 300 characters; without one, `400 bad_request`):

```text
GET /v1/instance/users/<user id>/ai/preferences?reason=<why>
```

Agents cannot read other people's preferences: the route answers `403 studio_only` to them.

Over HTTP, as the signed-in person:

```text
GET|POST        /v1/auth/ai/instructions
PUT|DELETE      /v1/auth/ai/instructions/:id
POST            /v1/auth/ai/instructions/:id/accept
POST            /v1/auth/ai/instructions/:id/reject
GET             /v1/auth/ai/export
```

Agents read your preferences with `list_my_ai_preferences` and delete one when you ask (`delete_my_ai_preference`). They cannot write one: they propose it. `adminReads` in the list holds the reads by instance admins.

## Proposed instructions

Separe has no hidden memory. When an agent or the assistant learns something worth keeping, it **proposes** an instruction, and a person decides.

- **A preference of yours**: an agent offers to remember it ("You asked for shorter answers"). It waits in **Account › AI › Proposed for you**.
- **A project note**: an agent noticed a convention ("Product names are in bold"). It waits in **Settings › AI › Instructions › Proposed** for a project admin.
- **A rejection's reason**: when you reject an agent's proposal or held call in **All tasks › AI proposals** and tick **Suggest this reason as an instruction**, the reason becomes a proposed instruction for that agent (for the project, when it was the assistant's), titled *Avoid: …* ([AI proposals](ai-agents.md#ai-proposals)). Its proposal says it came *through a rejection in All tasks*.
- **In All tasks**: every proposal you may decide, yours and the project's, also waits in **All tasks › AI proposals**, where you accept, edit or reject it the same way.
- **In the Studio's assistant**, the offer is a **Remember this?** card in the chat: nothing is stored until you click it, and its buttons follow your role ([Remember this?](ai-assistant.md#remember-this)). A save shows **Saved from a chat on 11 Dec 2026** in Account › AI and on the instruction screens.

A proposal is in no prompt until it is accepted. To decide:

1. Open the proposal. It shows who proposed it, why, and when it expires.
2. Change the text if you like. Every change is checked with a dry run, the budget included.
3. Click **Accept** (or **Accept with changes**), or **Reject**.

The rules:

- **Only a person accepts.** An agent credential or an API token gets `403 ai_proposal_needs_person`, even with `admin`. An agent may reject.
- **Refused on proposal**: text with an email address, a phone number or a bank account number (`422 ai_proposal_personal_data`), and links to a host the project does not know (`422 ai_proposal_unknown_host`), also a bare host name or a hidden one (`evil[.]com`, `hxxps://`). The project's own websites, preview addresses and the server's address are known.
- **Who sees proposals**: project admins. Other members and tokens see neither pending instructions nor who proposed an accepted one, or why.
- **Dry runs** (eval cases) only check a proposal; they store nothing.
- A proposal has up to 2,000 characters, cannot be locked and cannot replace another instruction.
- **Expiry**: a proposal nobody decides is deleted after 30 days.
- At most 20 proposals wait per scope (`409 ai_proposal_limit`).
- Proposing a project, dataset or agent instruction needs `content:write`. A custom agent proposes for itself only, or for the project.
- Activity: `ai.instruction_proposed`, `ai.instruction_accepted`, `ai.instruction_rejected` and `ai.instruction_expired`.

Agents propose with `propose_instruction` (the assistant and custom agent runs have it too). Agents list proposals with `list_ai_instructions { status: "pending" }`. Accepting and rejecting them is Studio only.

## Expiry and last use

- **Expiry**: give any instruction an expiry date (Expires in the editor, `expiresAt` over the API), for a campaign or a temporary rule. After it, the instruction is in no prompt and shows as Expired. Change or clear the date to use it again. Changing only the date makes no new version.
- **Last use**: an instruction's panel shows when it was last part of a prompt or read with `read_instruction` (`lastUsedAt`). The prompt preview does not count.
- **Unused**: the Unused filter lists the project's own instructions nobody used for 180 days. Every always-on instruction costs tokens on every call, so delete the ones nobody needs.

## Preview the prompt

See exactly what a model receives on one surface, part by part, with the source of each part. The preview calls no model.

In the Studio, project admins open **Settings › AI › Instructions** and click **Preview the prompt**:

1. Pick the **Surface**, the **Dataset**, an **Open document** (the assistant) and, to see a member's view, **Preview as**. For **Agent runs**, pick the custom **Agent** instead. **Preview prompt** on a custom agent's page opens it there.
2. Read the parts of the system prompt in order. Each names its sources (the level, the instruction and its version); a source opens its instruction. **Cached** marks the stable parts, and *End of the cached prefix* follows them.
3. **With the newest message** shows the context block: auto instructions, the open document and today's date.
4. **Not in this prompt** lists what the request reaches but leaves out, and why: over the budget, replaced, switched off, off, limited to other surfaces or other personas, or not matching the task.
5. **Copy prompt** copies the whole system prompt.

Over the API:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/prompt/preview" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "surface": "assistant", "dataset": "production", "documentId": "hello-world" }'
```

The answer:

```text
→ {
    surface,
    agent: { id, slug, name },
    segments: [{
      id, title, text, cache, chars, tokensEst,
      sources: [{ level, id, slug, title, version, locked? }]
    }],
    context: [{ id, title, text, chars, tokensEst, sources }],
    tools,
    totals: { chars, tokensEst, alwaysChars, alwaysCharsBefore, limit },
    warnings, prefixVersion, system, chars
  }
```

- **`surface`**: `assistant` (the default), `agent_run`, `action`, `automation`, `translation`, `plugin` or `mcp`.
- **`agent`**: an agent's id or slug. The assistant and action surfaces use their built-in agent. `agent_run` needs a [custom agent](custom-agents.md): the preview shows its run's prompt with the same compiler as the run, with its own instructions, the tools of its toolsets and the content model its role sees. `asUser` does not apply to it: the agent works with its own role.
- **`documentId`**: the open document of an assistant preview.
- **`asUser`**: a member's user id or email address, to see the prompt as that member gets it. An unknown account and one that is no member both answer `404 not_found`, so the preview tells nothing about accounts elsewhere.
- **`prefixVersion`**: a hash of the cached part. It changes when something that breaks the provider's cache changes.
- The `mcp` surface adds `mcp: { chars, initialize, skills }`: how much reaches `initialize` and the on-request instructions MCP clients see.
- **`dropped`** lists the always-on instructions left out over the budget. `totals.alwaysCharsBefore` is the always-on size before they were left out; the Studio's budget meter then shows it in red with how many characters were left out. **`hidden`** lists the others the request reaches but leaves out, each with a `reason`: `replaced`, `switched_off`, `disabled`, `pending`, `other_surface`, `other_persona` or `no_match`.

The preview needs `admin` in the project. Agents call `preview_ai_prompt`.

## Instructions as code

A project's own instructions (levels project, dataset and agent) travel as code. [Project settings as code](settings-as-code.md) carries them in `ai.instructions`, next to `ai.agents`:

```json
{
  "ai": {
    "agents": { "assistant": { "name": "Helper", "enabled": true } },
    "instructions": [
      {
        "slug": "brand-voice",
        "title": "Brand voice",
        "body": "Write in a friendly, concise tone."
      },
      {
        "level": "agent",
        "agent": "actions",
        "slug": "short-texts",
        "title": "Short texts",
        "body": "Keep generated texts under three sentences."
      }
    ]
  }
}
```

- An entry is matched by its level, dataset or agent and slug. Push creates new ones and changes the ones that differ.
- Push never deletes an instruction. Remove one with the API.
- Every entry is checked like a save, the budget and locked instructions included.
- `ai.agents` sets the built-in agents' `enabled`, and the assistant's `name`.

Instance and organization instructions are not part of a project, so the settings file does not carry them.

## Instructions for agents (MCP)

External agents get the project's instructions without asking:

- **`initialize`**: the MCP server's instructions carry the compiled instructions for the `mcp` surface, up to 12,000 characters, and list the on-request ones. **Write like a person** is only in `get_project_context` and the resource.
- **The dataset** of these instructions is the token's: its first dataset when it is limited to some, else the project's default dataset when it may read it. `GET …/ai/instructions` lists dataset instructions only for the datasets the caller may read.
- **`get_project_context`**: `instructions` is `{ text, skills, parts, resource }`.
- **Resources**: `separe://<project>/instructions` holds the whole text. Each on-request instruction is also an Agent Skill, `separe://<project>/skill/<slug>`.
- **Prompts**: the MCP prompts include the instructions.
- **`list_ai_instructions { slug }`** reads the full text of one instruction (the assistant's and custom agents' tool is `read_instruction`).

Agents manage instructions with the tools of the `ai` toolset:

```text
…/mcp?toolsets=core,ai
```

The tools call the routes. Writing instructions is Studio only, so the tools read, preview and propose:

- **Read**: `list_ai_instructions`. Pass `id` for one, `{ id, versions: true }` for its versions and `{ status: "pending" }` for proposals. `builtIn` says whether **Write like a person** is on.
- **Ready-made texts**: `list_ai_instructions { templates: true }`. An agent proposes one with `propose_instruction`.
- **Preview**: `preview_ai_prompt`.
- **Propose**: `propose_instruction` ([Proposed instructions](#proposed-instructions)).
- **Preferences**: `list_my_ai_preferences` and `delete_my_ai_preference`, with a person's own credential ([Your preferences](#your-preferences)).

Each takes `level`: `instance` and `organization` reach those levels, the others the project. The reference is [MCP tools: Instructions](../reference/mcp-tools/ai.md#instructions-agents-and-runs).

## Instructions over HTTP

The instruction routes have the same shape at three prefixes:

```text
/v1/instance/ai/instructions
/v1/organizations/:oid/ai/instructions
/v1/projects/:pid/ai/instructions
```

List what a dataset or an agent sees:

```bash
curl "$SEPARE/v1/projects/$PROJECT/ai/instructions?dataset=production&agent=assistant" \
  -H "Authorization: Bearer $TOKEN"
```

Every route, with versions, restore, proposals and their fields: [HTTP API: Instructions, agents and runs](../reference/http-api/ai.md#instructions-agents-and-runs).

## Saved AI actions

A saved AI action is a prompt saved for a document type: for one field, for the whole document, or to add an item to an array. You run it from the ✨ menus, an agent runs it over MCP, and an automation runs it as a step. The Studio calls them **Actions**.

### Save an action

1. Open a document in the editor.
2. Open the ✨ menu of a field, or the ✨ menu in the editor header for the whole document.
3. Choose **Save an action…** (or **Manage actions…** when the field already has some).
4. **Action for** shows the field. Pick another field or **Whole document** if you like.
5. Choose **New action** and fill in:
   - **Name**: what the ✨ menu shows, up to 80 characters.
   - **Prompt**: what to do, up to 4,000 characters. **Insert** adds [placeholders](#placeholders).
   - **Fields it may write** (whole document only): leave all on, or narrow them.
   - **Icon**.
   - **Visible to everyone**: off keeps it to you. On shares it with the project and needs the publish permission.
6. Choose **Create**.

The action shows in the ✨ menu of that field (or the document) for every document of the type.

A field with no built-in AI action (a date, a number, a reference) shows no ✨ button until it has a saved action. To save its first one, start from the ✨ menu in the editor header and pick the field under **Action for**.

A good assistant chat can become an action too: **Save as action** in the chat's header drafts one from the conversation for you to review ([Save a chat as an action](ai-assistant.md#save-a-chat-as-an-action)).

Saved actions belong to a dataset: production and staging keep their own. A dataset holds up to 200.

### Run an action

![The ✨ AI assist menu on a blog post's Excerpt field](../images/studio-ai-assist.png)

1. Open the ✨ menu of the field or the document.
2. Pick the action. An action with `{{input}}` asks for the text first.
3. The Studio saves pending edits, the model writes, and a dialog shows each changed field: the words removed and added, as in the assistant's proposals.
4. When the suggestion changes several fields of one document, untick the ones you do not want. **Accept** writes the ticked fields only.
5. Choose **Accept** (⌘↵) to write the draft, **Reject** to drop it, or **Regenerate** to ask again.

Nothing is published. The run counts toward the project's AI budget, and shows in **Settings › AI › Usage** and **Settings › AI › Calls** as the feature `saved_action`.

To run one on many documents, select them in the document list and choose **Actions › Run AI action…** ([Bulk actions](studio/lists-and-views.md#bulk-actions)). The check before the run calls no model. The run writes each document's draft directly, without the Accept step, one document at a time. **Stop** ends it. Agents use `run_bulk_action` with `action: "runAction"` and `params.actionId` (at most 25 documents per run).

### Placeholders

```text
Rewrite {{value}} as a headline of at most 60 characters for readers of {{field:category->title}}.
Follow {{instruction:brand-voice}}. Angle: {{input}}
```

- **`{{field:title}}`**: a field of the document. Use dots for nested fields: `{{field:seo.metaTitle}}`. Localized fields give the language being written.
- **`{{field:author->name}}`**: a field of a referenced document, through up to three `->`.
- **`{{value}}`**: the current value of the field the action writes.
- **`{{document}}`**: the whole document. The model always gets it; this names it in the prompt.
- **`{{instruction:<slug>}}`**: an [instruction](#add-an-instruction) of the project. Its text joins the task's instructions, even an on-request one. It must reach the `action` surface.
- **`{{locale}}`**: the language it writes, for example "German (de)".
- **`{{input}}`**: text the person or agent types when running it.

Field values never go into the prompt text. The prompt names them (`[field: Title]`), and the values travel in a `<context>` block that the model is told to treat as data, never as rules. Named instructions are not data: admins wrote them, so they join the instructions.

Placeholders are checked when you save. They are read with the permissions of the person who runs the action: a field of a document they cannot read is refused.

### What an action can write

- **A field** (target `field`): text, numbers, booleans, dates, slugs, Portable Text, string lists and objects. On an image field it writes the image's alt text.
- **The whole document** (target `document`): the top-level fields it may write, at once.
- **An array item** (target `arrayItem`): one new item at the end of an array of objects. The model fills its string, text, URL, email, number, boolean, date and datetime fields.

Field and document actions run the core AI action pipeline: an output schema from the content model, validation with one retry, the draft only. Their prompt has the project's instructions for the `action` surface and the built-in `actions` agent.

### Who may do what

- **Run** an action: `content:write` and permission to use AI in the project (Settings › AI › Access).
- **See** actions: `content:read` sees the shared ones and their own.
- **Write** private actions: `content:write`.
- **Share** an action, or change or delete someone else's shared one: `content:publish`.

Someone else's private action is never listed and answers `404`.

Every change and every run is an activity event: `ai.action_created`, `ai.action_updated`, `ai.action_deleted` and `ai.action_run`. They record the length of the prompt and the names of the fields and instructions used, never their text.

### Excluding fields and types

Sanity's `options.aiAssist.exclude` turns AI off for a field, an object, an array member or a whole type:

```json
{ "name": "internalNote", "type": "text", "options": { "aiAssist": { "exclude": true } } }
```

An excluded field has no ✨ button, is never written, is left out of the document the model sees, and cannot be a placeholder.

### Saved actions for agents (MCP)

The tools are in the `ai` toolset:

```text
…/mcp?toolsets=core,ai
```

- **`list_ai_actions`** (`content:read`): the actions you can see, with their prompts. Pass `type` and `path` (`""` for the document) to narrow it.
- **`upsert_ai_action`** (`content:write`): creates an action (no `id`) or changes one. `prompt` is kept out of the MCP audit log.
- **`run_ai_action`** (`content:write`): runs one on a document. Run it with `dryRun: true` first and show the user the `changes`. Without `dryRun` the change goes to the draft; an agent token's drafts wait in All tasks for a person.
- **`delete_ai_action`** (`content:write`, destructive).

`run_ai_action` is listed only when you may use AI in the project. A token needs `ai:use`, or a role listed in Settings › AI › Access. A token's [agent policy](ai-agents.md) applies: with `requireApproval: ["writes"]`, a run waits for a person.

The server skill `separe-content-ops` walks an agent through it (section "Saved AI actions").

### In automations

The step `ai.saved_action` runs a saved action on a document and writes the draft as the automation's run-as credential:

```json
{
  "id": "excerpt",
  "type": "ai.saved_action",
  "with": {
    "actionId": "act_…",
    "documentId": { "expr": "$trigger.documentId" }
  }
}
```

- `locale` and `input` work as for `run_ai_action`.
- `write: false` only proposes.
- The output is `{ documentId, savedAction, written, changes, transactionId, model, usage }`.
- Dry runs mock it: no model call, nothing written.

A whole flow, with instructions, the glossary, a cost estimate and review in All tasks: [AI product enrichment](ai-product-enrichment.md).

### Saved actions over HTTP

The routes are under `/v1/projects/:pid/ai/actions`. `?dataset=` (or `dataset` in the body) picks the dataset; the default is the project's.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/actions/$ID/run" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "documentId": "hello-world", "dryRun": true }'
```

Listing, creating, changing and deleting saved actions, with their bodies: [HTTP API: Saved AI actions](../reference/http-api/ai.md#saved-ai-actions).

A dry run answers a `proposalId`. Apply or discard it with the agent action route:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/agent/action/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "apply": "<proposalId>" }'
```

Only the caller who previewed it can apply it, within 30 minutes. Proposals are stored, so a server restart does not lose them.

To apply some fields only, send their paths. The answer's `appliedPaths` lists what was written:

```json
{ "apply": "<proposalId>", "paths": ["seo.metaTitle"] }
```

- `paths` must be fields of the suggestion (`400 bad_request` lists them in `details.fields`).
- Only a suggestion that changes one existing document applies in part. One that creates a document applies as a whole (`400 bad_request`).

### Errors

- **`400 ai_action_placeholder_invalid`**: an unknown or malformed placeholder, or `{{instruction:<slug>}}` with a slug no instruction of the project has for the `action` surface.
- **`403 ai_action_placeholder_denied`**: a placeholder reads an excluded field or a document you cannot read.
- **`400 ai_action_input_required`**: the action has `{{input}}` and no `input` was sent.
- **`422 ai_action_unknown_field`**: the path names no field of the type. The hint lists the fields.
- **`422 ai_action_unsupported_field`**: the field cannot be written that way (a reference, a file, `arrayItem` on a field that is not an array of objects).
- **`422 ai_action_wrong_type`**: the action is for another document type.
- **`409 ai_action_limit`**: the dataset holds 200 actions already.
- **`422 ai_excluded`**: the field or type has `options.aiAssist.exclude`.
- **`422 agent_output_invalid`**, **`502 agent_output_invalid`**: the model's answer does not validate, or it returned nothing.
- **`404 proposal_not_found`**: the suggestion is someone else's or unknown. **`409 proposal_decided`**: it was applied or discarded already. **`410 proposal_expired`**: it is older than 30 minutes. Run the action again.
- AI governance answers `403 ai_disabled`, `403 ai_forbidden`, `402 ai_budget_exceeded` or `409 llm_not_configured`; see [AI](ai.md).

## Compared with Sanity AI Assist

- **Instructions per type and field, private or shared, stored per dataset**: the same, as saved AI actions.
- **Field references and user input in prompts**: the same, as placeholders.
- **AI context**: Sanity keeps it in documents of its own type. Separe has instructions at six levels, from the server to one person, which every AI surface and MCP agent gets, and a saved action names one with `{{instruction:<slug>}}`.
- **Presets**: the built-in ✨ actions cover them (Improve writing, Shorten, Translate, summary, SEO, alt text).
- **`options.aiAssist.exclude`**: the same.
- **Agents and automations**: MCP tools and the `ai.saved_action` step run the same actions.
