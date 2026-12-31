---
updated: 2026-12-31
---

# Modules

Turn parts of Separe on and off for the instance, an organization or a project.

Modules ship with the server and follow its version. Nothing is installed: you switch them on or off. Each release lists the modules and the changes to each in `docs/releases/modules.json` ([Module and plugin indexes](../reference/module-and-plugin-indexes.md)). The core that every website needs has no switch: content, schema, media, releases, webhooks, users and agents, [email](email.md) with every provider, [visual editing](../guides/visual-editing.md) and [server backups](server-backups.md).

**Every module on the website:** [separe.dev/modules](https://separe.dev/modules/) describes each one for the public, with screenshots and its changes per release.

**Modules or plugins?** Plugins are extensions with their own versions, settings and changelogs, such as SEO, Menus, SEO insights and AI Assets. You install and switch them in **Server admin › Modules & plugins**. Read [Plugins](../extending/plugins.md#2-turn-it-on-for-the-instance).

**On this page**

- [The modules](#the-modules)
- [Categories](#categories)
- [The Modules & plugins screen](#the-modules--plugins-screen)
- [Turn modules on or off](#turn-modules-on-or-off)
- [Which modules are on](#which-modules-are-on)
- [While a module is off](#while-a-module-is-off)
- [Plugins](#plugins)
- [Errors](#errors)

## The modules

There are 14 modules. **AI**, **Forms and submissions** and **Workspace** (with its part Discussions) are on until an admin turns them off. Every other module is off until an instance admin turns it on.

### AI (`ai`), on by default

On the website: [separe.dev/modules/ai](https://separe.dev/modules/ai/) (what it does, with screenshots).

What it adds:

- the language models of the server (**Server admin › AI**) and of each project (**Settings › AI**), with usage, the AI log and the assistant's conversations;
- [instructions](../guides/ai-instructions.md) at the server, organization, project, dataset and agent level, which every AI call and MCP agent gets, with the prompt preview;
- the AI assistant in the editor (the built-in `assistant` agent) and the ✨ AI assist menus on fields and documents, with the [saved AI actions](../guides/ai-instructions.md#saved-ai-actions);
- [AI for images](../guides/images-and-media/library.md#ai-for-images): alt text, titles, tags and focal points;
- AI steps in automations (`ai.action`, `ai.saved_action`, `ai.classify`, `ai.extract`) and translating with AI;
- the AI tools for agents:
  - the `ai` settings section, `test_ai`, `get_ai_usage`, `list_ai_calls` and `run_agent_action`;
  - the instruction tools (`list_ai_instructions`, `preview_ai_prompt`, `propose_instruction`, …);
  - the agent and run tools (`list_ai_agents`, `list_ai_runs`, …);
  - the saved action tools (`list_ai_actions`, `upsert_ai_action`, `run_ai_action`, `delete_ai_action`);
  - for the instance, the `ai` settings section in scope `instance` (with the trace export) and `list_ai_models`;
- plugins that need a language model (their manifest says `"llm": "required"`) are off with it.

When off, these keep working:

- content, media, schema and every editor;
- translating by hand, with a translation provider (the translation workflow) or with an agent;
- agents that connect over MCP: they run on their own model, so their content tools stay;
- each person's AI preferences (`list_my_ai_preferences`, `delete_my_ai_preference`, Account › AI), so people can still read and delete what is stored about them;
- the knowledge-base tools (`search_documents { knowledge: true }`, `get_page_tree`, `get_document { format: "text" }`, `get_backlinks`, `move_page`, `sync_page_structure`): plain content reads and page-tree moves.

Nothing calls a language model while AI is off. Existing AI logs, conversations, runs and instructions are kept, and their retention job keeps deleting old ones.

### AI agents (`agents`)

On the website: [separe.dev/modules/agents](https://separe.dev/modules/agents/) (what it does, with screenshots).

Custom AI agents that work in the background ([Custom AI agents](../guides/custom-agents.md)). Off by default.

It needs the AI module. While AI is off, agents are off too, whatever their own switch says: their routes answer `404 module_disabled` with `details.requires: "ai"`, and the module lists show `missing: "ai"`.

It adds:

- custom agents, each with its own instructions, tools, role, autonomy, budget and limits (Settings › AI › Agents);
- background runs from the Studio, the API, MCP or automations, with the runs page, cancel and revert;
- held calls and proposals of runs in All tasks (kinds `ai_call` and `ai_proposal`);
- the kill switches (project, organization, server);
- the `ai.agent` automation step (also on a schedule);
- the tools `set_ai_agents_paused`, `start_ai_run`, `cancel_ai_run`, `update_ai_run` and `revert_ai_run`, and custom agents in `list_ai_agents`.

When off:

- custom agents and their runs are kept, but hidden, and no run works: queued and running ones end before their next step (`module_disabled`);
- their routes answer `404 module_disabled` and their tools are not listed; the `ai.agent` step is not offered.

These keep working, because they are part of the AI module: the Studio assistant, AI actions, saved actions, instructions, the built-in agents (`assistant`, `actions`, `craft` while [Craft](#craft-craft) is on, and `digest` while digests are on), the assistant's runs and agents that connect over MCP.

### Craft (`craft`)

On the website: [separe.dev/modules/craft](https://separe.dev/modules/craft/) (what it does, with screenshots).

A full screen for building with AI: content types, content and settings, in a conversation. Off by default. Guide: [Craft](../guides/craft.md).

It needs the AI module. While AI is off, Craft is off too, whatever its own switch says. Its routes answer `404 module_disabled` with `details.requires: "ai"`, and the module lists show `missing: "ai"`.

It adds:

- the **Craft** screen in a project and outside projects, with its own list of conversations;
- the built-in agent `craft`, with its own switch in Settings › AI › Agents and [higher limits per message](../guides/ai-assistant.md#limits) than the assistant;
- the plan: Craft writes down its steps and keeps them current (the tool `set_craft_plan`, only inside Craft);
- `surface: "craft"` for `ask_assistant`, so a person's own agent can talk to Craft;
- **Open in Craft**, which moves a conversation of the assistant there.

Craft gives nobody more access. It uses the AI models, the budget, the AI log and the approval rules of the AI module.

When off:

- Craft's conversations are kept, but not listed or opened. Turning it on brings them back. Admins still find them in the list of AI conversations.
- A turn, a list and a move with `surface: "craft"` answer `404 module_disabled`.
- The assistant's panel keeps working, and so does [speaking to it](../guides/ai-assistant.md#speak-instead-of-typing). The skill `separe-craft` stays available to agents.

### Forms and submissions (`forms`), on by default

On the website: [separe.dev/modules/forms](https://separe.dev/modules/forms/) (what it does, with screenshots).

What it adds:

- the public intake endpoint, `POST /p/:projectId/v1/forms/:dataset/:type`;
- **Submissions** with statuses, search, export and form settings, and its count in the sidebar;
- submission notifications (email and webhook);
- the form tools for agents: `list_submissions`, `update_submission_status`, `get_form`, `create_form`, `update_form`, `send_test_submission`;
- the automation triggers **Form submitted** (`form.submitted`) and **Submission status changed** (`submission.status`).

When off, these keep working:

- form types stay in the schema; the schema screen says the module is off;
- submissions stay readable in **Content** for members. The default Content structure lists them under **Form submissions**, read-only, with a notice;
- signed links to private files, which private datasets use too;
- the retention job: it keeps deleting submissions past their form's retention period, so personal data never outlives its limit.

The website's form gets `404 module_disabled`, so it accepts no new submissions while the module is off.

### Automations (`automations`)

On the website: [separe.dev/modules/automations](https://separe.dev/modules/automations/) (what it does, with screenshots).

Visual automation flows with triggers, steps, approvals, runs and failure alerts. See [Automations](../guides/automations.md).

When off: webhooks, scheduled publishing and releases keep working. Automations are kept but do not run. What happens to runs, schedules and timers meanwhile: [Automations › While the module is off](../guides/automations/runs-and-security.md#while-the-module-is-off).

### Notifications (`notifications`)

On the website: [separe.dev/modules/notifications](https://separe.dev/modules/notifications/) (what it does, with screenshots).

What leaves Separe for a team, and the chat app that answers it. Off by default. It has one page at each level (**Settings › Notifications**, **Organization settings › Notifications**, **Server admin › Notifications**) with these tabs:

- **Rules**: which activity goes to which channel as it happens. See [Notifications to channels](../guides/notification-channels.md).
- **Channels**: Slack, Microsoft Teams, Google Chat, Discord, a signed webhook to any URL, email addresses, and SMS through Twilio, Vonage or an HTTP gateway.
- **Digests**: one email on a schedule with what happened, for the people and roles an administrator chooses or for members who subscribe, and for channels. Each recipient's copy is rendered with their own access. See [Digests](../guides/digests.md).
- **Chat app** (projects, needs the [AI module](#ai-ai-on-by-default)): people ask the AI assistant and decide what waits for them from Google Chat, Slack or Microsoft Teams, after they linked their account in **Account › Chat accounts**. See [Chat app](../guides/chat-channels.md).
- **Delivery log**: every message to a channel.

Rules, digests and the chat app can each be paused for a whole project, organization or server without turning the module off ([Pausing](../guides/notification-channels.md#pause-rules-digests-or-the-chat-app)).

It is off by default because it sends project content to outside services, and the chat app answers requests from one.

When off:

- A person's own notifications (the Inbox, **Account › Notifications**, their emails and their daily digest) keep working. So do content webhooks, form emails and the assistant in the Studio.
- No activity and no digest is sent, and the chat app does not answer. The Notifications pages and tools are hidden.
- The routes `…/notification-channels`, `…/notification-rules`, `…/notification-deliveries`, `…/notification-pauses`, `…/digests`, `…/digest-sources` and `…/chat-connections`, and the chat app's events, answer `404 module_disabled`.
- Everything is kept. Waiting messages go out when it is on again; digests that came due meanwhile are skipped. A person can still see and remove their linked chat accounts (`GET` and `DELETE /v1/auth/chat-links`).

### Firewall (`firewall`)

On the website: [separe.dev/modules/firewall](https://separe.dev/modules/firewall/) (what it does, with screenshots).

Request rules, bot and AI-crawler lists, rate limits, bans, the test console and the website helper. See [Firewall](firewall.md).

When off: requests are served without these rules. Sign-in protection and per-token rate limits keep working. Stored bans hold IP addresses, so expired ones are still deleted every hour.

### Translation workflow (`translation`)

On the website: [separe.dev/modules/translation](https://separe.dev/modules/translation/) (what it does, with screenshots).

Translation jobs (with the server's AI or an agent), review and the glossary. See [Localization](../guides/localization.md).

When off: localized fields, translating by hand, with AI or with an agent, and the UI dictionary keep working.

### Analytics (`analytics`)

On the website: [separe.dev/modules/analytics](https://separe.dev/modules/analytics/) (what it does, with screenshots).

The request log, traffic and performance rollups, query and agent analytics, and alerts. See [Analytics](analytics.md).

When off: the API serves as before. Requests are not logged or charted; organization quotas still count them.

### User profiles (`profiles`)

On the website: [separe.dev/modules/profiles](https://separe.dev/modules/profiles/) (what it does, with screenshots).

A profile for every Studio user, custom profile fields from the schema, and public profiles with author archives for websites. See [User profiles and author pages](../guides/profiles.md). It adds:

- **Account › Profile**: display name, picture, title, bio, pronouns and links, with an audience per field;
- **Settings › Members › Profiles** in each project: public on the website, slug and the project's custom fields;
- the profile fields in **Schema** (an object type with `profile: true`);
- the profile routes (`/v1/profiles`, `/v1/projects/:projectId/profiles`, `/p/:projectId/v1/profiles`);
- `->` on a `user` field in GROQ;
- the MCP tools `list_profiles`, `get_profile` and `update_profile`.

When off: accounts, members and `user` fields work as before. A user reference holds the user id and does not resolve in GROQ. Stored profiles and pictures are kept, but nothing reads them: the screens, routes and tools are hidden.

The account part follows the instance switch. An organization or a project that turns the module off has no profiles in its projects.

### Workspace (`workspace`), on by default

On the website: [separe.dev/modules/workspace](https://separe.dev/modules/workspace/) (what it does, with screenshots).

What a team writes for itself next to the content. See [Workspace](../guides/workspace.md). The module has three parts, each with its own switch at every level:

- **Comments** (`workspace.comments`), off by default: private threads on documents. See [Comments](../guides/comments.md).
- **Discussions** (`workspace.discussions`), on by default: a forum for each project's team. See [Discussions](../guides/discussions.md).
- **Notes** (`workspace.notes`), off by default: private notes in notebooks, personal or shared. See [Notes](../guides/notes.md).

A part is on where its own switch and the switch of Workspace are on. Turning Workspace off turns all three off and keeps their switches, so the same parts come back when it is on again. No part needs another one.

```bash
separe-server instance on workspace.comments workspace.notes
```

**Comments** adds:

- the comments panel in the editor, markers on commented blocks and words, and the open comment count in the document list;
- the threads that wait for you in the Inbox, comment mentions and replies in its **Updates**, and their emails;
- **Trash › Comments**, and `kind: "comments"` on the Trash tools;
- the comment routes (`/p/:projectId/v1/comments`, `/v1/projects/:projectId/comments`);
- the MCP tools `list_comments`, `add_comment`, `edit_comment`, `resolve_comment`, `react_to_comment` and `delete_comment`.

Every document type except forms takes part, unless its schema says `options.comments: false` ([Type options](../reference/schema/types.md#type-options)). [Mentions of people in page text](../guides/notion-style-pages/connected-pages.md#mentions-of-people) and the Inbox are core and work without it.

**Discussions** adds:

- **Discussions** in the project sidebar (under **Work**) with an unread count, and the discussion page;
- discussion mentions and replies in the Inbox, and their emails;
- **Trash › Discussions**;
- the routes `/v1/projects/:projectId/discussions`;
- the MCP tools `list_discussions`, `get_discussion`, `start_discussion`, `reply_to_discussion` and `update_discussion`, in the toolset `collaboration`;
- the permissions `discussions:read` and `discussions:write` ([Permissions: discussions](../reference/permissions.md#discussions)).

**Notes** adds:

- the **Notes** screen (under **Work**), the note page, and the notes among the choices of **New page** and of **New** in Content;
- the discussion below a note, on the comment routes and tools, also while Comments is off;
- notices of changes, comments and reminders for a note's subscribers, in the Inbox and by email;
- **Trash › Notes**: the notes you deleted;
- the note routes (`/p/:projectId/v1/notes`) and the MCP tools `list_notes`, `get_note`, `write_note`, `update_note`, `delete_note` and `set_note_reminder`, in the toolset `collaboration`.

When a part is off:

- Its screens, counts and tools are hidden, its routes answer `404 module_disabled`, and none of its emails or reminders go out.
- Everything stored is kept: comments, discussions, posts, notes, notebooks, subscribers and reminders. Snapshots and server backups keep them too.
- The Trash of comments and discussions still empties on the retention schedule, so personal data never outlives its limit.
- Content and `options.comments` in the schema stay as they are.
- A person can still turn the part's emails off in **Account › Notifications** ([Emails reference](../reference/emails.md#notification-settings)).

### Feeds (`feeds`)

On the website: [separe.dev/modules/feeds](https://separe.dev/modules/feeds/) (what it does, with screenshots).

Everything a project publishes as a feed: RSS 2.0, Atom 1.0 and JSON Feed 1.1 of the website, and custom feeds of one type as XML, JSON or CSV. See [Feeds](../guides/feeds.md). It adds:

- **Settings › Feeds**, in tabs: **Website feeds** (which types have one, their items, full text and title, the site-wide feed, a feed per term and per author, every URL and, under **Advanced**, where feeds are served, the settings per site and the WebSub hub) and **Custom feeds**;
- the feed routes (`/p/:projectId/v1/feeds/:dataset`, `…/feed.xml`, `…/feed.atom`, `…/feed.json`, `…/feed?path=`, `…/custom/<name>.<ext>`, `…/at/<website path>`) and the settings (`/v1/projects/:projectId/feeds`);
- the `feeds` section of the MCP tools `get_settings` and `update_settings`;
- WebSub pings to the hub after each publish.

When off: content, URLs, the sitemap and `options.feed` in the schema stay as they are. The feed routes answer `404 module_disabled`, **Settings › Feeds** and the settings section are hidden, and no WebSub ping is sent. The feed settings are kept.

### GraphQL API (`graphql`)

On the website: [separe.dev/modules/graphql](https://separe.dev/modules/graphql/) (what it does, with screenshots).

A read-only GraphQL address for each dataset, for websites and tools that speak GraphQL. See [GraphQL](../guides/graphql.md). It adds:

- the routes `/p/:projectId/v1/data/graphql/:dataset` and `…/schema`;
- the **GraphQL** mode of the Studio's [query screen](../guides/graphql.md#the-query-screen).

The GraphQL schema is made from the content model for each caller, with only what that caller may read. The routes use the tokens, limits and cache of the query API.

When off: GROQ queries, the SDK and the content model work as before. The routes answer `404 module_disabled`, the query screen has no GraphQL mode, and the server does not load the GraphQL library. There is nothing to keep.

### MCP servers (`mcp_servers`)

On the website: [separe.dev/modules/mcp-servers](https://separe.dev/modules/mcp-servers/) (what it does).

Smaller MCP servers next to the one of the project, each with an address of its own, chosen content, chosen tools and its own tokens. Off by default. See [Custom MCP servers](../guides/mcp-servers.md). It adds:

- **Settings › API › MCP servers**: the servers, a preview of what each shows, their tokens and the people connected;
- the addresses of the servers, `/mcp/<address>`, for tokens (`tsm_…`) and OAuth;
- the routes `/v1/projects/:projectId/mcp-servers`;
- the tools `list_mcp_servers` and `upsert_mcp_server`.

The permission `mcp:manage` decides who makes them. It belongs to project owners and admins, and a custom role can grant it.

When off: the project's own MCP server (`/mcp`), its tokens and connected apps keep working. The addresses of the custom servers answer `404 mcp_server_not_found`. Their screens and tools are hidden, and their routes answer `404 module_disabled`. The servers and their tokens are kept.

### Not modules

These areas look optional but are core. They have no module switch; where they have a choice, it is a setting on their own page:

- **Email providers.** Resend, Postmark, Amazon SES, Mailgun, SendGrid and Brevo are a transport choice next to SMTP, with delivery events, suppressions and the domain check. See [Email](email.md).
- **Presentation.** The Presentation tool shows when the project has a preview URL (**Settings › Websites**). See [Visual editing](../guides/visual-editing.md).
- **Server backups.** **Server admin › Backups** is always there. Nothing runs until an admin chooses a frequency. See [Server backups](server-backups.md).
- **Publishing calendar.** **Calendar** is always in the Content section of the sidebar for people with `content:read`, with its routes and the MCP tools `list_calendar` and `reschedule_calendar_entry`. See [Publishing calendar](../guides/calendar.md).
- **Type locks.** A project admin locks a type in the Schema screen or with `options.locked`; nothing is locked until someone does. See [Locked types](../guides/content-modeling/deploying.md#locked-types).
- **Preview links.** **Share** in a document's or a release's menu makes them. Who may share is the project setting **Who can share** (**Settings › Preview links**: nobody, editors or project admins only). See [Preview links](../guides/preview-links.md#who-can-share).
- **Magic link.** A sign-in method, switched in **Server admin › Sign-in methods**. See [Sign-in methods](../guides/sign-in-methods.md).
- **Answering other servers' reachability checks.** Turned on over the API, off by default; while it is on, **Server admin › Site address › Check from outside** shows it with **Turn off**. See [Site address: be a probe for other servers](site-address.md#be-a-probe-for-other-servers).
- **Client details.** Two areas (forms, security), each off until an instance admin turns it on in **Server admin › Client details**; an organization or a project can turn one off for itself. See [Client details](../guides/client-details.md).
- **Passages and file text.** The text of documents and uploaded files in passages that agents cite (`get_passages`, `search_documents { passages: true }`). See [Passages and file text](../guides/passages.md).
- **Knowledge base.** Ordinary content: a document type with the `tree` option, public or private. `knowledge` is not a module name. See [Knowledge base](../guides/knowledge-base.md).
- **Digests and the chat app.** They are part of the [Notifications](#notifications-notifications) module, and each has a pause of its own.
- **Comments, discussions and notes.** They are the parts of the [Workspace](#workspace-workspace-on-by-default) module, with the switches `workspace.comments`, `workspace.discussions` and `workspace.notes`.

A switch write that names one of them (`comments`, `discussions`, `notes`, `digests`, `chat`, `calendar`, `type_locks`, `preview_links`, `magic_link`, `reach_probe`, `client_details` or `knowledge`) answers `400 not_a_module`. Its `hint` says where the setting is, and nothing is changed.

## Categories

Every module has a `category`. The Studio groups the Modules tab by it, and `get_instance_status` (`modules`) and `GET /v1/instance/modules` return it with the list of categories in display order (`categories`). The set is small and stable: a new module joins one of these groups.

- **AI** (`ai`): AI, AI agents, Craft, MCP servers.
- **Content and workflow** (`content`): Automations, Translation workflow.
- **Collaboration** (`collaboration`): Notifications, Workspace.
- **Website and forms** (`website`): Forms and submissions, User profiles, Feeds, GraphQL API.
- **Insights** (`insights`): Analytics.
- **Security and operations** (`security`): Firewall.

Plugins have their own categories, from the `category` of their manifest ([Plugin catalog: the manifest](../reference/plugin-catalog.md)). A plugin without one, or with a category the Studio does not know, is listed under **Other**.

## The Modules & plugins screen

The screen looks the same at every level: **Server admin › Modules & plugins**, **Organization settings › Modules & plugins** and the project's **Settings › Modules & plugins**.

- **Two tabs**: **Modules** and **Plugins**, each with a count. The tab is in the address (`?tab=plugins`), so a link opens it and Back returns to the other one. `/admin/instance/plugins` opens the Plugins tab.
- **Search**: by name, the one-line summary and the category.
- **Status**: **All**, **On** and **Off**, with counts. On the server, plugins that ship with Separe and are not installed have **Not installed**.
- **Category**: one category, or all of them. **Clear filters** and the **Reset filters** button of an empty result show everything again.
- **Groups**: the rows are grouped by category, with a count per group.

Each row is one line: the icon, the name, a one-line summary, the badges that matter and the switch.

- **Parts**: Comments, Discussions and Notes are listed under Workspace, each with its switch and details. Search and the status filter find a part too, under its module.
- **Badges**: **On by default** on the server's screen (AI, Forms and submissions, Workspace, Discussions), **Needs AI** (AI agents, Craft, and plugins that need a language model), **Off on this server** or **Off for the organization** when a level above decides, how many parts of Workspace are on (**1 of 3 on**), **Off with Workspace** on a part while the module is off, a plugin's version, **Dashboard widgets** for a plugin that adds widgets, and its recent errors.
- **Settings** or **Configure** next to the switch opens the settings of a module or plugin that has some.
- **Details** (the arrow at the end of the row) opens the full description, what happens while it is off, what it needs, who decides, **Learn more** (its guide) and **On separe.dev** (its page on the website, in a new tab; for modules and first-party plugins). A plugin's name opens its page.

**Turning off asks first.** At every level, switching a module or a plugin off opens a confirmation.

- It names the module or plugin and the level, and says what stops while it is off (the module's `offSummary`).
- It lists what stops with it: turning AI off also stops AI agents, Craft and the plugins that need a language model, and turning Workspace off stops the parts that are on.
- **Turn off** turns it off. **Cancel** or Escape leaves it on. Turning on asks nothing.

An agent's switch always waits for a person: `update_settings` and the routes hold the change in All tasks (or the organization's or the server's **Approvals**) until a person approves it ([Agent boundaries](../reference/permissions.md#agent-boundaries)). Tell the person what `offSummary` says when you ask to turn something off.

## Turn modules on or off

There are three levels: the instance, the [organization](../guides/organizations.md) and the project. Every module has all three. Every level stores the same shape, `{ "<module>": true | false }`. A part of a module is a name with a dot: `{ "workspace.notes": false }`. The instance turns a module on or off for the server. An organization and a project can only turn it **off** for themselves.

### 1. The instance

In the Studio, open **Server admin › Modules & plugins** (`/admin/instance/modules`). Each module has a row with its switch; **Details** says what it adds and what stays when it is off ([The Modules & plugins screen](#the-modules--plugins-screen)).

On the server, from the command line:

```bash
separe-server instance
separe-server instance on automations analytics
separe-server instance off firewall
```

It works on the database, so it needs no Studio and no sign-in. A running server picks the change up within seconds. `--json` prints the states as JSON ([CLI](../reference/cli/server.md#instance)). In Docker, run it in the container:

```bash
docker compose exec separe separe-server instance off firewall
```

Agents read the modules with `get_instance_status { part: "modules" }` (instance admins; `get_project_context` for one project) and ask for a change with the `modules` section of `update_settings`. The call waits for a person's approval in **Server admin › Approvals**:

```json
{
  "name": "update_settings",
  "arguments": {
    "scope": "instance",
    "section": "modules",
    "value": { "automations": true, "analytics": true }
  }
}
```

- `value: { "<module>": true | false }` changes those modules. The others keep their state.
- `mode: "replace"` stores exactly the given map. Modules left out go back to their default.

Over HTTP, send the modules to change:

```bash
curl -X PATCH "$SEPARE_URL/v1/instance/modules" \
  -H "Authorization: Bearer $ADMIN_SESSION_OR_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "modules": { "automations": true, "analytics": true, "forms": false } }'
```

- Modules left out keep their state.
- `null` puts a module back to its default: `ai`, `forms`, `workspace` and `workspace.discussions` on, the others off.
- The answer is `{ modules: [...], stored: { … } }`: every module's state, and what is stored for the server.

To read the instance state, use `GET /v1/instance/modules` (any signed-in user) or the MCP tool `get_instance_status { part: "modules" }`. Each module has:

- `enabled` and `source` (`default` or `instance`), `missing` when a module it requires, or the module it is a part of, is off, and `partOf` for a part (`workspace.notes`: `workspace`);
- `title`, `summary` (one line for lists) and `description` (the full text);
- `whenOff` (what keeps working while it is off) and `offSummary` (one or two sentences on what stops, the text the Studio's confirmation shows);
- `category` (one of `categories`, [Categories](#categories)), `requires` (the modules it needs to do anything: `agents` and `craft` need `ai`) and `docs` (its guide, a path under `/help/`);
- `defaultOn`: `true` for `ai`, `forms`, `workspace` and `workspace.discussions`.

The answer also has `categories`: `[{ id, title, description }]`, in the order the Studio shows them.

### 2. The organization

An organization's projects use every module the server turns on. An organization administrator can turn modules off for all of them:

- in the Studio, under **Organization settings › Modules & plugins**;
- with `PATCH /v1/organizations/:oid/modules` (`PATCH /v1/organizations/:oid` refuses `settings.modules` with a hint to this route);
- with MCP `update_settings` (`scope: "organization"`, section `modules`), which waits for a person's approval.

```bash
curl -X PATCH "$SEPARE_URL/v1/organizations/org_default/modules" \
  -H "Authorization: Bearer $ORG_ADMIN_SESSION_OR_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "modules": { "ai": false, "automations": false } }'
```

- `false` turns the module off for every project of the organization (`source: "organization"`). Turn off `ai` to keep AI out of an agency's client projects.
- `true` or `null` removes the entry. The organization follows the server again.
- An organization cannot turn on what the server keeps off. Such a request is accepted and changes nothing.
- The answer is `{ modules: [...], stored: { … } }`. `GET /v1/organizations/:oid` returns the organization's `modules` with `enabled` and `source`, and `settings.modules` with the stored map.

### 3. The project

A module that the instance turns on and the organization leaves on is on for every project of the organization. A project admin can turn it off for one project in **Settings › Modules & plugins**, or over the API, with the body of the instance and organization routes:

```http
PATCH /v1/projects/:pid/modules
content-type: application/json

{ "modules": { "ai": false, "forms": false } }
```

- `true`, or `null` (which clears the key), turns it back on.
- A project cannot turn on a module that the instance or its organization keeps off. The Studio shows those greyed, and says which level decided.
- The answer is `{ modules: [...], stored: { … } }`, like the organization's. It is recorded as `project.modules`.
- `PATCH /v1/projects/:pid` refuses `settings.modules` with a hint to this route.
- Agents use `update_settings` with `section: "modules"` and the same map. The change waits for a person's approval in All tasks.

## Which modules are on

`GET /v1/projects/:pid` returns `modules`, the state for that project. MCP `get_project_context` returns the same list.

```json
"modules": [
  { "name": "ai", "enabled": true, "source": "default" },
  { "name": "forms", "enabled": false, "source": "project" },
  { "name": "automations", "enabled": true, "source": "instance" },
  { "name": "translation", "enabled": false, "source": "organization" },
  { "name": "firewall", "enabled": false, "source": "default" }
]
```

`source` says which level decided:

- **`default`**: nobody chose. `ai`, `forms`, `workspace` and `workspace.discussions` are on, the others off.
- **`instance`**: an instance admin set it for the server.
- **`organization`**: the project's organization turns the module off.
- **`project`**: the project turns it off.

The demo project (`separe demo`) turns every module on for the instance. It does not when an earlier choice is stored.

## While a module is off

- The Studio shows no navigation entry, settings section or tab for it, in the project and in **Server admin**. A page of the module opened by its URL says the module is off, with **Turn on** for those who can.
- Agents get none of its MCP tools.
- Its HTTP routes answer `404 module_disabled`, with a hint that says how to turn it on.
- Its background work does not run: automation runs and schedules, firewall list updates and sync, analytics recording, AI calls of automations and plugins, and form notifications.

Some modules change a core response while they are off:

- **User profiles:** `user` fields keep their values. `->` on them is `null`.
- **Comments:** `options.comments` stays in the schema. The comment kinds stay in Account › Notifications. The retention job still empties the trashed comments.
- **Discussions:** the discussion kinds stay in Account › Notifications. The retention job still empties the trashed discussions. A permission list with `discussions:read` or `discussions:write` keeps them; they grant nothing while discussions are off.
- **Notes:** notes and notebooks stay in their dataset and in snapshots; nobody reads them over the API. The note kinds stay in Account › Notifications. Reminders wait until notes are on again.
- **AI:** `GET /p/:projectId/v1/agent/status` still answers, with `enabled: false`, `available: false` and `reason: "module_disabled"`. Plugins read `ctx.llm.available: false`.
- **Forms:** the default Content structure lists form types under **Form submissions**, and the automation trigger list leaves out the form triggers.

Turning a module off keeps its data. Turning it on again brings everything back.

## Plugins

Plugins have the same switch, with the same shape at every level:

- **The instance**
  - Studio: the Plugins tab of **Server admin › Modules & plugins** (`/admin/instance/modules?tab=plugins`).
  - HTTP: `PATCH /v1/instance/plugins` with `{ "plugins": { "<name>": true | false | null } }`.
  - MCP: `update_settings` with `scope: "instance"` and section `plugins`.
- **The organization** (like modules, it only turns plugins off)
  - Studio: **Organization settings › Modules & plugins**.
  - HTTP: `PATCH /v1/organizations/:oid/plugins` with `{ "plugins": { "<name>": false } }`.
  - MCP: `update_settings` with `scope: "organization"` and section `plugins`.
- **The project**
  - Studio: **Settings › Modules & plugins**.
  - HTTP: `PATCH /v1/projects/:pid/plugins` with `{ "plugins": { "<name>": true | false | null } }`.
  - MCP: `update_settings` with section `plugins`.
  - An agent's switch at any level waits for a person's approval.
  - Turning off a plugin whose types the schema uses answers `409 plugin_types_in_use`. `"force": true` turns it off anyway, and `"dryRun": true` checks first.

What differs from modules:

- Installed plugins are on until an admin turns them off.
- The built-in plugins (SEO, GEO, Share images) always load. The instance switch turns one off for the whole server.
- The first-party plugins that ship with Separe can be installed and uninstalled on the instance screen, without a restart.
- A plugin whose manifest says `"llm": "required"` is off wherever the AI module is off (`source: "module"`). **Settings › Modules & plugins** shows it as **Needs the AI module**.

Turning a plugin off asks first at every level, like a module. See [Plugins](../extending/plugins.md#2-turn-it-on-for-the-instance).

## Errors

- **`module_disabled` (404):** a route or tool of a module that is off for the instance, the organization or the project. `details.module` names it, `details.requires` names the module to turn on when that is another one (`workspace` for a part, `ai` for the agents), and `hint` says how to turn it on.
- **`bad_request` (400):** a switch body that is not a map like `{ "automations": false }`, an unknown module name, or a value other than `true`, `false` or `null`.
- **`not_a_module` (400):** the body names one of the names above that are not modules (such as `calendar` or `notes`), at any level. They are core, a part of a module, or set on their own page ([Not modules](#not-modules)). `details.names` lists them, `details.modules` the modules, and `hint` says where each one is set. Nothing is changed.
