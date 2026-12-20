---
updated: 2026-12-20
---

# Modules

Turn parts of Separe on and off for the instance, an organization or a project.

Modules ship with the server and follow its version. Nothing is installed: you switch them on or off. Each release lists the modules and the changes to each in `docs/releases/modules.json` ([Module and plugin indexes](../reference/module-and-plugin-indexes.md)). The core that every website needs has no switch: content, schema, media, releases, webhooks, users and agents, [email](email.md) with every provider, [visual editing](../guides/visual-editing.md) and [server backups](server-backups.md).

**Every module on the website:** [separe.dev/modules](https://separe.dev/modules/) describes each one for the public, with screenshots and its changes per release.

**Modules or plugins?** Plugins are extensions with their own versions, settings and changelogs, such as SEO, Share images, GEO (AI visibility), SEO insights and AI Assets. You install and switch them in **Server admin › Modules & plugins**. Read [Plugins](../extending/plugins.md#2-turn-it-on-for-the-instance).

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

**AI**, **Forms and submissions**, **Discussions** and **Type locks** are on until an admin turns them off. Every other module is off until an instance admin turns it on.

### AI (`ai`), on by default

On the website: [separe.dev/modules/ai](https://separe.dev/modules/ai/) (what it does, with screenshots).

What it adds:

- the language models of the server (**Server admin › AI**) and of each project (**Settings › AI**), with usage, the AI log and the assistant's conversations;
- [instructions](../guides/ai-instructions.md) at the server, organization, project, dataset and agent level, which every AI call and MCP agent gets, with the prompt preview;
- the AI assistant in the editor (the built-in `assistant` agent) and the ✨ AI assist menus on fields and documents, with the [saved AI actions](../guides/ai-instructions.md#saved-ai-actions);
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

These keep working, because they are part of the AI module: the Studio assistant, AI actions, saved actions, instructions, the built-in agents (`assistant`, `actions`, and `digest` while digests are on), the assistant's runs and agents that connect over MCP.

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

Rules that send chosen activity of the server, an organization or a project to channels outside Separe: Google Chat, Slack, Microsoft Teams, Discord, signed JSON to any URL, email addresses, and SMS through Twilio, Vonage or an HTTP gateway. See [Notifications to channels](../guides/notification-channels.md).

When off: a person's own notifications (the Inbox, **Account › Notifications** and their emails) keep working. No activity is sent to channels, the Notifications pages and tools are hidden, and the routes `…/notification-channels`, `…/notification-rules` and `…/notification-deliveries` answer `404 module_disabled`. Channels, rules and the delivery log are kept; waiting messages go out when it is on again.

### Digests (`digests`)

On the website: [separe.dev/modules/digests](https://separe.dev/modules/digests/) (what it does, with screenshots).

Digests a project admin, an organization administrator or an instance admin defines: one email on a schedule with what happened (recent edits, tasks, submissions, activity, project health, AI runs and spend, automation runs, email delivery, plugin sections; for the server its health, backups, disk and updates), for the people and roles they choose or for members who subscribe. Each recipient's copy is rendered with their own access, at the hour in their own time zone. Every digest of a place can be paused at once. See [Digests](../guides/digests.md).

When off: a person's own daily digest (**Account › Notifications**) keeps working; it is not part of this module. No defined digest is sent, the Digests pages and tools are hidden, and the routes `…/digests` and `…/digest-sources` (of a project, an organization and `/v1/instance`) answer `404 module_disabled`. Definitions, subscriptions and the history are kept; runs that came due meanwhile are skipped.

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

### Publishing calendar (`calendar`)

On the website: [separe.dev/modules/calendar](https://separe.dev/modules/calendar/) (what it does, with screenshots).

A calendar of content by day. See [Publishing calendar](../guides/calendar.md). It adds:

- **Calendar** in the Content section of the sidebar: scheduled publishes and unpublishes, releases, drafts with a planned date and published content, as a month, a week or a list;
- filters, colours by status, and the days with nothing planned;
- moving an entry to another day (by dragging, or **Move to…**) and planning a draft on a day;
- a private iCal feed per person, listed and revoked in the calendar's **Subscribe** dialog;
- the calendar routes (`/p/:projectId/v1/calendar`, `/p/:projectId/v1/calendar-feed`, `/v1/projects/:projectId/calendar`);
- the MCP tools `list_calendar` and `reschedule_calendar_entry`.

When off: scheduled publishing, releases and the planned date fields work as before, and schedules run on time. The Calendar screen, its routes and tools are hidden. Feed addresses answer `404` until the module is on again. Feeds are kept.

A person can list and revoke their own feeds over the API while the module is off (`/v1/calendar/feeds`).

### Preview links (`preview_links`)

On the website: [separe.dev/modules/preview-links](https://separe.dev/modules/preview-links/) (what it does, with screenshots).

Links that show a draft or a content release to someone without an account, on a read-only page of the server. See [Preview links](../guides/preview-links.md). It adds:

- **Share preview…** in the menu of a document and of a release: a link with a label, an expiry and a QR code;
- the lists of links with their status and opens, where a link is changed, revoked and copied again;
- **Settings › Preview links**: every link of the project, and the default and longest expiry, the sharing of releases and the retention of ended links;
- the public page `/preview/:token`, and the routes `/v1/projects/:projectId/preview-links`;
- the MCP tools `create_preview_link`, `list_preview_links`, `update_preview_link` and `revoke_preview_links`, and the settings section `previewLinks`;
- the permission `preview:share` ([Permissions: preview links](../reference/permissions.md#preview-links)).

It is off by default because it adds a public address that shows unpublished content to whoever holds a link.

When off: content, drafts and releases work as before. **Share preview**, the links screen and the link tools are hidden, and the routes answer `404 module_disabled`. Every link stops opening: its page is the one of a link that does not exist. Links and settings are kept, and the valid ones open again when the module is on. Ended links are still deleted after their retention.

### Comments (`comments`)

On the website: [separe.dev/modules/comments](https://separe.dev/modules/comments/) (what it does, with screenshots).

Private comment threads on documents. See [Comments](../guides/comments.md). Every document type except forms takes part, unless its schema says `options.comments: false` ([Type options](../reference/schema/types.md#type-options)). The module adds:

- the comments panel in the editor: threads on the document, a field or a block, replies, `@mentions`, formatting, attachments, reactions, resolve and reopen, edit your own;
- markers on commented blocks and words, and the threads that wait for you under the Inbox's **Needs you** (and in its count on the bell);
- **Trash › Comments**: trashed comments, to restore or delete forever;
- the open comment count in the document list;
- comment mentions and replies in the Inbox's **Updates** (the Inbox itself is core: page mentions show there without the module), and comment emails (**Account › Notifications** turns them off);
- the comment routes (`/p/:projectId/v1/comments`, `/v1/projects/:projectId/comments`);
- the MCP tools `list_comments`, `add_comment`, `edit_comment`, `resolve_comment`, `react_to_comment`, and `delete_comment` (the Inbox tools `list_inbox` and `update_inbox` are core), and `kind: "comments"` on the Trash tools.

When off: content and the types' `comments` option stay as they are, and a schema with the option saves as before. The panel, the counts and the comment tools are hidden, the comment routes answer `404 module_disabled`, and no comment email goes out. [Mentions of people in page text](../guides/notion-style-pages/connected-pages.md#mentions-of-people) are core and still notify: the Inbox stays and lists them (with `list_inbox` and the Inbox routes). Stored comments are kept. Comments in the Trash are still deleted on the retention schedule, so personal data never outlives its limit.

The email kinds are `comments.mention`, `comments.reply` and `content.mention` ([Emails reference](../reference/emails.md#notification-settings)). A person can turn them off in **Account › Notifications**, also while the module is off.

The module has no settings of its own: files on comments have fixed limits within the storage quota, and reactions are always on ([Comments: Limits](../guides/comments.md#limits)).

### Discussions (`discussions`)

On the website: [separe.dev/modules/discussions](https://separe.dev/modules/discussions/) (what it does, with screenshots).

A forum for each project's team, on by default. See [Discussions](../guides/discussions.md). It does not need the Comments module: posts use the same engine, but the two switches are independent. The module adds:

- **Discussions** in the project sidebar (under **Work**) with an unread count, the list with filters and search, and the discussion page;
- discussions with a title and a first post, replies, categories, pinned and locked discussions, the answer, followers, unread state and **Waiting for me**;
- posts with formatting, `@mentions` of people who may read discussions, files, reactions and edits, and **Trash › Discussions**;
- discussion mentions and replies in the Inbox, and their emails (**Account › Notifications** turns them off);
- the routes `/v1/projects/:projectId/discussions`;
- the MCP tools `list_discussions`, `get_discussion`, `start_discussion`, `reply_to_discussion` and `update_discussion`, in the toolset `collaboration`;
- the permissions `discussions:read` and `discussions:write` ([Permissions: discussions](../reference/permissions.md#discussions)).

Discussions are private to the project's members, never part of the content, GROQ or the public API. They travel in snapshots and server backups, not in exports.

When off: content and comments on documents keep working. The Discussions screen, its counts and notifications, the discussion routes (`404 module_disabled`) and the discussion tools are hidden, and no discussion email goes out. Stored discussions, posts and files are kept. Their Trash still empties on the retention schedule.

The email kinds are `discussions.reply` and `discussions.mention` ([Emails reference](../reference/emails.md#notification-settings)). A person can turn them off in **Account › Notifications**, also while the module is off.

Everyone with `discussions:write` starts discussions; the files of posts follow the limits of comments ([Comments: Limits](../guides/comments.md#limits)).

### Notes (`notes`)

On the website: [separe.dev/modules/notes](https://separe.dev/modules/notes/) (what it does, with screenshots).

Project notes for the team. See [Notes](../guides/notes.md). The module adds:

- the **Notes** screen (under **Work**): notebooks, notes as cards grouped by date, **Write a note** (also in `⌘K`);
- the note page: the page editor, the notebook, **Pinned to top**, personal or shared, linked documents, subscribers, versions, reminders, and the discussion below the note;
- **Trash › Notes**: the notes you deleted, to restore;
- notifications of changes, comments and reminders for a note's subscribers (the Inbox, and the email kinds `notes.updated` and `notes.reminder`);
- the note routes (`/p/:projectId/v1/notes`) and the note tools of the `collaboration` toolset: `list_notes`, `get_note`, `write_note`, `update_note`, `delete_note`, `set_note_reminder`.

It does not need the comments module: a note's discussion uses the comment routes and tools while the notes module is on, and comments on other documents keep following the comments module.

When off: stored notes, notebooks, their discussions, subscribers and reminders are kept but hidden. The Notes screen and the note tools disappear, the note routes answer `404 module_disabled`, and no reminder or note email goes out (reminders wait). Snapshots and server backups keep the notes.

A new note is personal unless it says otherwise, and a reminder for a day alone is at 09:00 in the project's time zone.

### Feeds (`feeds`)

On the website: [separe.dev/modules/feeds](https://separe.dev/modules/feeds/) (what it does, with screenshots).

RSS 2.0, Atom 1.0 and JSON Feed 1.1 feeds of the website. See [Feeds](../guides/feeds.md). It adds:

- **Settings › Feeds**: which types have a feed (opt-in), each feed's items, full text and title, the site-wide feed, a feed per taxonomy term and per author, the formats, where the website serves them, per-site overrides, the WebSub hub and every feed's URL;
- the feed routes (`/p/:projectId/v1/feeds/:dataset`, `…/feed.xml`, `…/feed.atom`, `…/feed.json`, `…/feed?path=`, `…/at/<website path>`) and the settings (`/v1/projects/:projectId/feeds`);
- the `feeds` section of the MCP tools `get_settings` and `update_settings`;
- WebSub pings to the hub after each publish.

When off: content, URLs, the sitemap and `options.feed` in the schema stay as they are. The feed routes answer `404 module_disabled`, **Settings › Feeds** and the settings section are hidden, and no WebSub ping is sent. The feed settings are kept.

### Type locks (`type_locks`), on by default

On the website: [separe.dev/modules/type-locks](https://separe.dev/modules/type-locks/) (what it does, with screenshots).

Lock a document type so its documents are read-only for everyone, admins and agents included. See [Locked types](../guides/content-modeling/deploying.md#locked-types). It adds:

- `options.locked` in the schema, and the Studio's lock and unlock (also for a while) for project admins;
- the padlock in Content and the Schema list, and the read-only notice on a locked type's documents;
- the routes `/v1/projects/:projectId/type-locks`;
- the MCP tool `set_type_locked`, in the toolset `schema`.

It is on by default, because a module that is off would leave a schema's `options.locked` without effect. Nothing is locked until an admin locks a type or the schema sets the option.

When off: nothing is locked, so every write passes. The Studio shows no padlock, notice or lock control, the routes answer `404 module_disabled` and the tool is hidden. `options.locked` stays valid in the schema; a deploy and `get_schema` warn that it has no effect. The Studio's locks are kept and come back when it is on again. Turning it off answers with the warning `type_locks_off`, which lists the types it unlocks.

### Magic link (`magic_link`)

On the website: [separe.dev/modules/magic-link](https://separe.dev/modules/magic-link/) (what it does, with screenshots).

Sign in with a link sent by email. See [Sign-in methods](../guides/sign-in-methods.md). The module adds:

- **Email me a sign-in link** on the sign-in page, and the page a link opens (`/admin/sign-in/link`);
- the routes `POST /v1/auth/magic-link` and `POST /v1/auth/magic-link/verify`;
- invitations accepted without a password;
- the option to turn password sign-in off (**Server admin › Sign-in methods**).

Its switch is not on the Modules tab:

- **Studio:** **Magic link** in **Server admin › Sign-in methods**. Turning it off asks first.
- **HTTP:** `PATCH /v1/instance/sign-in-methods`.
- **Agents:** Studio only (`403 studio_only`).
- **On the server:**

  ```bash
  separe-server instance on magic_link
  separe-server instance off magic_link
  ```

`PATCH /v1/instance/modules` and the `modules` section of `update_settings` refuse it with `400 bad_request` and a hint to Sign-in methods. Nothing is changed. Reading the modules still lists it with its state.

It is **instance-only**: sign-in comes before any organization or project applies, so neither can decide about it (`400 instance_only_module`), and their module lists leave it out.

When off: people sign in with their password, and links sent earlier stop working. It cannot be turned off while password sign-in is off (`409 sign_in_lockout`): turn password sign-in on first. The routes answer `404 module_disabled`.

### Reachability probe (`reach_probe`)

On the website: [separe.dev/modules/reach-probe](https://separe.dev/modules/reach-probe/) (what it does, with screenshots).

This server answers `POST /v1/reach-probe` for other Separe servers. Their [Check from outside](site-address.md#check-from-outside) asks it to fetch `http://<their host>/.well-known/separe-check/<token>` over IPv4 and IPv6. It answers only the status, whether the token matched, an error code and the time. The rules and limits are in [Security: Reachability probe](security.md#reachability-probe).

Turn it on only on a server that should be someone's probe: it then answers anyone who asks, with no credentials. Point the other server's probe URL at `https://<this server>/v1/reach-probe` (**Server admin › Site address › Check from outside › Change**). This server's own Check from outside does not need the module.

It is **instance-only**, like the magic link: organizations and projects have no switch for it (`400 instance_only_module`). **Server admin › Modules & plugins** does not list it. Its switch:

- **Studio:** **Be a probe for other servers** in **Server admin › Site address › Check from outside**.
- **HTTP:** `PATCH /v1/instance/modules`.
- **MCP:** `update_settings` with `scope: "instance"` and `section: "modules"`.
- **On the server:**

  ```bash
  separe-server instance on reach_probe
  ```

When off: `POST /v1/reach-probe` answers `404 module_disabled`.

### Client details (`client_details`)

On the website: [separe.dev/modules/client-details](https://separe.dev/modules/client-details/) (what it does, with screenshots).

More about the client behind an event. See [Client details](../guides/client-details.md). It records:

- the browser, operating system and device type;
- the country;
- the IP address, truncated (the last IPv4 octet and the last 80 IPv6 bits dropped) or as a keyed hash, never in full;
- the screen size a website sends with a form.

It has two areas, each with a switch:

- **forms**: each submission, shown in Submissions;
- **security**: the device and country of activity entries made in a request, the country of sessions, and the client of the last use of project tokens, personal tokens and OAuth connections.

The server's IP mode and retention are the most an organization or project may choose. The settings are in **Server admin › Client details**, **Organization settings › Client details**, a project's **Settings › Client details** (its days on **Settings › Data retention**), and the section `clientDetails` of MCP `update_settings`.

When off: Separe records what it records without the module. Submissions keep the keyed hash of the sender's IP and the user agent, and sign-ins keep their device and the proxy's country in the activity log. The settings pages and routes keep only the IP address choice, which every log follows: `ip` can still be set, and another key answers `404 module_disabled`. Details recorded earlier are still shown, and the daily retention job keeps deleting them when their time is up.

### Knowledge bases (`knowledge`)

On the website: [separe.dev/modules/knowledge](https://separe.dev/modules/knowledge/) (what it does, with screenshots).

Compiled knowledge for agents: one clean entry per topic, an outline agents read first, and exact answers by words and GROQ. See [Knowledge bases](../guides/knowledge.md). It adds:

- the **Knowledge** screen (under **Work**): the outline of each base as a tree, the badge **Source changed**, **New entry**, the **Build** card (preview, start, cancel, the report), and the bases (name, purpose, dataset, sources) for admins;
- builds: an AI run of the `actions` agent writes the entries into a release, and conflicts and gaps between sources wait in **All tasks** (kind `knowledge_issue`);
- the built-in document type `knowledgeEntry` (private, a page tree) in a project with at least one base;
- the outline of the dataset's base in the prompt of the assistant and of custom agents;
- the routes `/v1/projects/:projectId/knowledge`;
- the MCP tools `get_knowledge_outline`, `get_knowledge_entry`, `search_knowledge_base`, `start_knowledge_build` and `get_knowledge_build`, and the settings section `knowledge`.

It is off by default because it adds a type to the schema and text to agent prompts, and its builds spend on AI.

When off: passages, file text and search keep working. The entry type leaves the schema (its documents are kept), the Knowledge screen, routes (`404 module_disabled`), tools and knowledge issues in All tasks are hidden, and no outline goes into a prompt. The knowledge base settings, builds and issues are kept.

### Chat channels (`chat`)

On the website: [separe.dev/modules/chat](https://separe.dev/modules/chat/) (what it does, with screenshots).

Talk to the project from a team chat (Google Chat): the AI assistant in a direct message, and decisions with buttons. See [Chat channels](../guides/chat-channels.md). Off by default.

It needs the AI module. While AI is off, chat channels are off too, with `details.requires: "ai"`.

It adds:

- **Settings › AI › Chat channels**: a project's chat app connections, with the events URL, the key (stored encrypted), a test and the setup steps;
- **Account › Chat accounts**: a person links their chat account with a one-time code, and chooses which notifications come as direct messages;
- the assistant in a direct message (or a shared space, when the connection allows it), with the person's own access;
- cards for Needs you items, held calls and proposed changes, decided in a direct message;
- the notification channel kind `chat` (a project's [notification channels](../guides/notification-channels.md) post as the chat app);
- the routes `/v1/projects/:projectId/chat-connections`, `/p/:projectId/v1/chat/:id/events` and `POST /v1/auth/chat-link-codes`. Their changes are Studio only for agents ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

It is off by default because it sends project content to an outside service and answers requests from it.

When off: the assistant in the Studio and over MCP keeps working. The chat app's events answer `404 module_disabled`, nothing is sent to chat, and Settings › AI › Chat channels and the chat tools are hidden. Connections and linked accounts are kept; a person can still see and remove their linked accounts (`GET` and `DELETE /v1/auth/chat-links`).

### Not modules

Three areas that look optional are core and have no switch:

- **Email providers.** Resend, Postmark, Amazon SES, Mailgun, SendGrid and Brevo are a transport choice next to SMTP, with delivery events, suppressions and the domain check. See [Email](email.md).
- **Presentation.** The Presentation tool shows when the project has a preview URL (**Settings › Websites**). See [Visual editing](../guides/visual-editing.md).
- **Server backups.** **Server admin › Backups** is always there. Nothing runs until an admin chooses a frequency. See [Server backups](server-backups.md).

## Categories

Every module has a `category`. The Studio groups the Modules tab by it, and `get_instance_status` (`modules`) and `GET /v1/instance/modules` return it with the list of categories in display order (`categories`). The set is small and stable: a new module joins one of these groups.

- **AI** (`ai`): AI, AI agents, Knowledge bases, Chat channels.
- **Content and workflow** (`content`): Automations, Translation workflow, Publishing calendar, Preview links, Type locks.
- **Collaboration** (`collaboration`): Notifications, Comments, Discussions, Notes.
- **Website and forms** (`website`): Forms and submissions, User profiles, Feeds.
- **Insights** (`insights`): Analytics.
- **Security and operations** (`security`): Firewall, Magic link, Reachability probe, Client details.

Plugins have their own categories, from the `category` of their manifest ([Plugin catalog: the manifest](../reference/plugin-catalog.md)). A plugin without one, or with a category the Studio does not know, is listed under **Other**.

## The Modules & plugins screen

The screen looks the same at every level: **Server admin › Modules & plugins**, **Organization settings › Modules & plugins** and the project's **Settings › Modules & plugins**.

- **Two tabs**: **Modules** and **Plugins**, each with a count. The tab is in the address (`?tab=plugins`), so a link opens it and Back returns to the other one. `/admin/instance/plugins` opens the Plugins tab.
- **Search**: by name, the one-line summary and the category.
- **Status**: **All**, **On** and **Off**, with counts. On the server, plugins that ship with Separe and are not installed have **Not installed**.
- **Category**: one category, or all of them. **Clear filters** and the **Reset filters** button of an empty result show everything again.
- **Groups**: the rows are grouped by category, with a count per group.

Each row is one line: the icon, the name, a one-line summary, the badges that matter and the switch.

- **Badges**: **On by default** on the server's screen (AI, Forms and submissions, Discussions, Type locks), **Needs AI** (AI agents, and plugins that need a language model), **Off on this server** or **Off for the organization** when a level above decides, a plugin's version, **Dashboard widgets** for a plugin that adds widgets, and its recent errors.
- **Settings** or **Configure** next to the switch opens the settings of a module or plugin that has some.
- **Details** (the arrow at the end of the row) opens the full description, what happens while it is off, what it needs, who decides, **Learn more** (its guide) and **On separe.dev** (its page on the website, in a new tab; for modules and first-party plugins). A plugin's name opens its page.

**Turning off asks first.** At every level, switching a module or a plugin off opens a confirmation.

- It names the module or plugin and the level, and says what stops while it is off (the module's `offSummary`).
- It lists what stops with it: turning AI off also stops AI agents and the plugins that need a language model.
- **Turn off** turns it off. **Cancel** or Escape leaves it on. Turning on asks nothing.

An agent's switch always waits for a person: `update_settings` and the routes hold the change in All tasks (or the organization's or the server's **Approvals**) until a person approves it ([Agent boundaries](../reference/permissions.md#agent-boundaries)). Tell the person what `offSummary` says when you ask to turn something off.

The magic link and the reachability probe are not rows of the Modules tab. Their switches are on their own pages: **Server admin › Sign-in methods** and **Server admin › Site address** (**Check from outside › Be a probe for other servers**). A line under the list links there.

## Turn modules on or off

There are three levels: the instance, the [organization](../guides/organizations.md) and the project. The [magic link](#magic-link-magic_link) and the [reachability probe](#reachability-probe-reach_probe) have the first level only. Every level stores the same shape, `{ "<module>": true | false }`. The instance turns a module on or off for the server. An organization and a project can only turn it **off** for themselves.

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
- `null` puts a module back to its default: `ai`, `forms`, `discussions` and `type_locks` on, the others off.
- The answer is `{ modules: [...], stored: { … } }`: every module's state, and what is stored for the server.

To read the instance state, use `GET /v1/instance/modules` (any signed-in user) or the MCP tool `get_instance_status { part: "modules" }`. Each module has:

- `enabled` and `source` (`default` or `instance`), and `missing` when a module it requires is off;
- `title`, `summary` (one line for lists) and `description` (the full text);
- `whenOff` (what keeps working while it is off) and `offSummary` (one or two sentences on what stops, the text the Studio's confirmation shows);
- `category` (one of `categories`, [Categories](#categories)), `requires` (the modules it needs to do anything: `agents` needs `ai`) and `docs` (its guide, a path under `/help/`);
- `defaultOn`: `true` for `ai`, `forms`, `discussions` and `type_locks`;
- `instanceOnly` and `manage` for the magic link and the reachability probe (the page that owns their switch).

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

- **`default`**: nobody chose. `ai`, `forms`, `discussions` and `type_locks` are on, the others off.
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
- **Discussions:** the discussion kinds stay in Account › Notifications. The retention job still empties the trashed discussions. A permission list with `discussions:read` or `discussions:write` keeps them; they grant nothing while the module is off.
- **Notes:** notes and notebooks stay in their dataset and in snapshots; nobody reads them over the API. The note kinds stay in Account › Notifications. Reminders wait until the module is on again.
- **Preview links:** `/preview/:token` answers `404` with the page of a link that does not exist, for every link of the project. A permission list with `preview:share` keeps it; it grants nothing while the module is off.
- **Publishing calendar:** `options.dates.planned` stays in the schema and its field stays editable. `GET /v1/calendar/feeds` and `DELETE /v1/calendar/feeds/:id` still answer, so a feed can be revoked.
- **AI:** `GET /p/:projectId/v1/agent/status` still answers, with `enabled: false`, `available: false` and `reason: "module_disabled"`. Plugins read `ctx.llm.available: false`.
- **Type locks:** `options.locked` stays in the schema without effect. The project keeps its locks in `settings.typeLocks`.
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

- **`module_disabled` (404):** a route or tool of a module that is off for the instance, the organization or the project. `details.module` names it, and `hint` says how to turn it on.
- **`bad_request` (400):** a switch body that is not a map like `{ "automations": false }`, an unknown module name, a value other than `true`, `false` or `null`, or `magic_link` in the instance switch (`details.module`; its switch is `PATCH /v1/instance/sign-in-methods`).
- **`instance_only_module` (400):** an organization or a project names `magic_link` or `reach_probe`. Only the instance decides them.
- **`sign_in_lockout` (409):** turning the magic link off in **Server admin › Sign-in methods** while password sign-in is off. Turn password sign-in on first.
