# Changelog

All notable changes to Separe, a few lines per release for the people who use it. Each release links to its detailed notes in [docs/releases](docs/releases/README.md): every route, MCP tool, error code and setting, and the complete migration steps for breaking changes. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/) (pre-1.0: minor = features, patch = fixes). Breaking changes are marked **Breaking**.

## [Unreleased]

## [0.310.0] - 2026-12-31

### Breaking
- **AI Assets** generates images only where the project's AI is on, for people and tokens that may use AI.
- **SEO page titles** come from the field a type names its documents by. Some titles of live pages change.

### Added
- **Revoke derived tokens.** Revoking an organization or personal agent token names the project tokens it created and can revoke them too.
- **Custom MCP servers.** Give a chat, a partner's or a writer's AI its own MCP address with chosen content, tools and tokens, and nothing else of the project.
- Plugins can ask which field names the documents of a type (`ctx.schema.titleField`)
- **Revoke an organization's open invitation** in Organization settings › Members.

### Changed
- **A new token is easier to copy and use.** The dialog shows the secret once in one line, and the command for the AI client you choose.
- **The Getting started checklist** ticks your own steps one by one, and Account leaves out what a single sign-on session cannot open.

### Fixed
- **Modules & plugins** opens for an administrator who signed in with the organization's provider.
- Files of older form submissions count under forms on the usage page.
- **AI proposals** show a reference by its document's title, and the image picker says which files are public when the document is private.
- **Feeds name authors, terms and posts by their title field**, also when the type is titled by `label`, `headline` or the field its preview names. Some feed titles change.
- **One title everywhere in the Studio.** Lists, pickers and the editor take a document's title from the same field as the server, and a type titled by `headline` can be created from the page picker.

### Security
- **AI provider keys** are pasted values only: an `env:` reference is refused, and no error or log shows a key.
- **The email log** never shows a transport's password or key. If a failed email in yours shows one, replace it at the provider.
- **Email settings follow one set of rules** for the server, organizations and projects: no line breaks or `env:` references in credentials, no link-local SMTP hosts.

### Plugins
- **AI Assets** (`ai-assets`) 2.10.1 → 2.11.0 ([changelog](https://github.com/separecms/separe/blob/v0.310.0/plugins/ai-assets/CHANGELOG.md))
- **Menus** (`menus`) 1.3.0 → 1.3.1 ([changelog](https://github.com/separecms/separe/blob/v0.310.0/plugins/menus/CHANGELOG.md))
- **SEO** (`seo`) 3.34.0 → 3.35.0 ([changelog](https://github.com/separecms/separe/blob/v0.310.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.21.0 → 2.22.0 ([changelog](https://github.com/separecms/separe/blob/v0.310.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.310.0](docs/releases/0.310.0.md)

## [0.301.0] - 2026-12-25

### Breaking
- A custom agent with the slug `craft` gets a new slug, because Craft's own agent has the name.
- `markdownRewrite` handles `/page.md` addresses only; add `seo.negotiateMarkdown` to `proxy.ts`.

### Added
- **Craft in the Studio.** A full screen for building with AI: your conversations, the plan step by step, every change with its state, and **Apply all** for the ones that wait.
- **A microphone in the message box** of Craft and of the assistant's window. Your words land in the text for you to read and send.
- **Craft.** A place where you build with AI: say what you need, and it plans, proposes the content types, the content and the settings, and checks the result. A module, off by default. Any agent can work the same way with the skill `separe-craft`.
- **Speak to the assistant.** The server turns a recording into text for the message box. It is never stored.
- **Markdown at the page's own URL** for agents that send `Accept: text/markdown`, and a link to it in the page's head.

### Changed
- Faster on large projects: organization usage and uploads with a storage quota, the calendar, translations, a document's history, the Getting started checklist and the Inbox of many open Studios.
- The content list, the editor, notes and the Inbox no longer load the chart library, about 450 kB less code on the first visit.
- **The selection bar of the media library fits one row.** Less used actions are in its **⋯** menu.
- The unit tests on Postgres write nothing to the disk: each test file gets a copy of one migrated database, dropped when it ends.

### Fixed
- **Single sign-on.** Saved views, pins and saved filters work in the organization a session belongs to.
- **Reads that send a body.** Rows of views, search, comment counts and integrity checks work in "See as", in archived projects and for tokens with an agent policy.
- **Terms field.** A failed load is shown as an error and never leads to a duplicate term.
- A server admin can run the assistant's waiting calls in a project that is not allowed to use the server's models, where they could already talk to it.
- **Analytics alerts are sent once** when several servers share the analytics database, also when one stops in the middle of sending.
- The file picker of a link and of a database cover says that files without a lock are public when the document or type is private.

### Security
- **Markdown pages, llms.txt, JSON-LD and page metadata** never hold private fields or private authors, also when the website's token reads them.

### Plugins
- **AI Assets** (`ai-assets`) 2.10.0 → 2.10.1 ([changelog](https://github.com/separecms/separe/blob/v0.301.0/plugins/ai-assets/CHANGELOG.md))
- **SEO** (`seo`) 3.33.0 → 3.34.0 ([changelog](https://github.com/separecms/separe/blob/v0.301.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.301.0](docs/releases/0.301.0.md)

## [0.300.0] - 2026-12-24

### Breaking
- The analytics request log has a size limit, 5 GB for the server by default. On a server with a larger log, the oldest requests are deleted 24 hours after the upgrade; charts and counts stay.
- An automation that runs as a chosen token is paused when the person who enabled it may no longer reach the datasets or document types the token reaches.
- `--dry-run` on a subcommand without a dry run (`backup delete`, `backup prune`, `backup server create`, `instance on|off`, …) is an error instead of being ignored, and `separe migration run --json` over several datasets prints one JSON document.
- Planned publishing runs only while whoever planned it may still publish it; otherwise it waits in the Inbox: publish it now, plan it again or cancel it.

### Added
- Allowed addresses: an instance admin can let people sign in and use the Studio only from chosen IP addresses, such as the office and its VPN. Off by default.
- The analytics can be stored in Postgres, in the database of the content or in one of its own. SQLite stays the default.
- `separe-server analytics setup` moves the analytics between SQLite and Postgres with their history.
- `separe firewall block --json` stores the block. It printed the result without saving it.
- The CLI prints tables, one `✓` line per change and counts in words in every command, and `--json` answers with JSON everywhere it is accepted, errors included.
- GraphQL: a read-only GraphQL API for each dataset, made from the content model, with a GraphQL mode in the query screen and `separe graphql schema`. An optional module, off by default.
- The user manual has six more pages: make a form, video and audio, automations, the dashboard, custom roles, and who can open or edit a document.
- The user manual has a page about the Trash, and Help on the Trash opens it.
- Share files by link: give one file or a selection of the media library, private files too, to someone without an account. The link has an expiry, can be revoked and counts opens and downloads.
- The storage overview names the public files that nothing uses, and the file picker of a private document says which files stay public.
- Analytics › Media shows which files websites ask for, how much data they send, which are missing and which websites show them.
- A file's Traffic tab, the media library's sort by requests, and a filter for used files without a request in 90 days; agents get the same.
- Removing somebody shows what they leave, and one person can take it over: planned publishing, restricted documents and, as drafts, fields that name them.
- **Set a field…** replaces one person with another in bylines and person fields of many documents.
- Releases show at a glance what goes live when: open releases by what needs attention and by date, and a release with its time, contents and check in one row above its documents.
- **A second website** starts from Settings › Websites: names, what changes, and your existing documents stay on the first one
- **Connect a website** asks whether an address is your website's new one or another website
- Settings search finds what you came for: the words people use (2fa, sitemap, seo), single settings inside a page, and the settings of plugins. It opens the page at that setting, and continues in ⌘K when nothing fits.
- Settings › Members starts with the people; one line above them says whether two-factor is required and who sees the emails.
- Media: **Other files** is now **Attachments**: a tab that stays in place, says what it holds, and lists its files by where they came from.
- The Studio shows the picture networks get for a page, and says why when there is none.
- Share card templates made of blocks in the Studio, with a live preview, and fields such as a price on the card.
- Share cards for lists and app pages, a picture of its own for one page, and Redraw for a page, a type or a website.
- Separe alerts administrators when many sign-ins fail in a short time, on the server or against one account.
- Organization administrators see the sign-ins and failed attempts of their members in Organization settings › Sign-ins.
- Single sign-on: an organization lets people in with their account at Google Workspace, Microsoft Entra ID, Okta or another OpenID Connect provider, and can require it. Off until an administrator sets it up.
- Clearer screens in the Studio: the start of Content with pictures and what is coming up, the rules of an automation in even columns with a list of values to click, the notification rules, the Share image tab and the overview of menus.
- Images shared as they are reach social networks as 1200 × 630, cut around their focal point.
- A limit on changes can name languages: a translator changes only their languages, and the editor opens in the first of them.
- Personal agent tokens, connected apps and custom AI agents can have a limit of their own. It only narrows what their person may do.
- A custom role, an organization role or a project token can be limited to some documents (one website, one office, a person's own listings) and to some fields.

### Changed
- The server answers requests while an analytics report runs and while old analytics data is deleted.
- Share cards use an image's crop and hotspot, more scripts and readable colours, and are drawn two to three times as fast.
- SEO › Share images is one page with the look, one list of where cards are made, and one Save.
- An admin can change the share card template of a type whose schema sets one, and go back to the schema's.

### Fixed
- Edits of several people or tokens in the same millisecond all stay in a document's history, in the right order.
- Closing a picker in a dialog on a busy computer could put the keyboard focus on a button behind the dialog.
- An automation's request or a message to a chat channel could fail with a closed connection (`ECONNRESET`).
- Submissions no longer offers "Create a form" in a project whose content types are managed in code, and says where to add the form.
- The document picker shows the title of documents whose type names a localized title field, instead of "Untitled".
- After an upgrade the update check asks the registry again within the hour, so `separe-server doctor` no longer names an old release as the latest.

### Security
- Behind a trusted proxy that writes a port or no address into `X-Forwarded-For`, a client can no longer choose the address Separe sees.
- A request that may reach public addresses only could go out on an open connection to a private address of the same name.

### Plugins
- **Menus** (`menus`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.300.0/plugins/menus/CHANGELOG.md))
- **SEO** (`seo`) 3.32.0 → 3.33.0 ([changelog](https://github.com/separecms/separe/blob/v0.300.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.300.0](docs/releases/0.300.0.md)

## [0.251.0] - 2026-12-23

### Breaking
- The name and logo of a project's emails are its Brand; `branding.name` and `branding.logoUrl` can no longer be set in the email settings
- The SEO option `panelTypes` is gone, and the SEO settings pages `markdown` and `readiness` moved into `crawlers` and `content`.
- The rules for agent suggestions are gone. Every edit a custom agent suggests waits for a person.
- OpenRouter connections have no site URL and app name (`referer`, `title`).
- How the assistant answers is set in personas only, and the names of AI actions and Digest summaries are fixed.

### Added
- **The project's time zone** is a select in Settings › General. The calendar, reminders, digests and formulas follow it.
- A **Known limits** page: what one server holds, and the limits of queries, writes, files and live connections.
- Share cards without a logo of their own show the logo of the project's Brand
- Settings › Email keeps the sandbox, debug mode, the hourly limit and the DKIM selector under Advanced, and a banner says when the sandbox is on
- Files and folders of the media library can be **private**: only the team and tokens with an explicit grant open them. Existing files stay public.
- A review rule can also hold unpublishing and deleting a published document, on every path. Off by default.
- Contributors ask for a review without a rule, and delete their own drafts that were never published.
- **Copy to a page** lets you pick the parent page.

### Changed
- **Settings show the choices first.** Media and analytics keep their switches in view and fold the numbers under Advanced; embeds and maps have their own tab.
- A new database is made from one clean schema file instead of 60 migrations. Existing databases upgrade as before, with all their data
- Simpler settings: SEO has 6 pages instead of 12, Feeds has two tabs, and Languages & URLs works out what it can by itself.
- One switch per type decides whether the sitemap lists it, in Settings › Languages & URLs.
- `separe demo` on a server that has the demo **keeps its projects** and adds only the missing ones.
- `/llms-full.txt` links to the lists of error codes instead of quoting them.
- **Settings › Websites is one calm page.** Each website is one line that opens to its fields, rare settings are under Advanced, and one button saves everything.

### Fixed
- **Connect a website** keeps the project's preview secret, so draft previews of a website that is already connected keep working.
- Saving General, Media, analytics or backup settings stores only what you changed, not the defaults of the whole page.
- The docs say how to check a published page as a visitor when the browser has opened Preview.
- Untitled documents, field names, languages, dates and file types read as words in the Studio, and rules can notify about a sent form.
- Clearing the preview URL in Settings › Websites no longer deletes the preview secret that the other websites use.

### Security
- An automation pauses when the person who enabled it may no longer reach every dataset or document type that it reaches.
- An AI agent could skip an approval in `call_api` with a percent-encoded path. Paths are read in one form for the approval and the call.
- Making private media public needs the right to publish, and AI agents wait for a person on MCP first.
- The files of a deleted private dataset could be opened by anyone who knew their address. They answer 404 now.

### Plugins
- **AI Assets** (`ai-assets`) 2.9.0 → 2.10.0 ([changelog](https://github.com/separecms/separe/blob/v0.251.0/plugins/ai-assets/CHANGELOG.md))
- **SEO** (`seo`) 3.31.0 → 3.32.0 ([changelog](https://github.com/separecms/separe/blob/v0.251.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.251.0](docs/releases/0.251.0.md)

## [0.250.0] - 2026-12-23

### Breaking
- **AI for images is part of Separe.** Alt text, titles, descriptions, tags and focal points work without the AI Assets plugin, for one image, a selection or every new upload. AI Assets generates and edits images; its three other MCP tools are gone.
- Agents and API tokens cannot set or delete automation secrets; a person does it in the Studio, under Automations › Secrets.
- People who use Google Chat apps of several projects link their account to each of them, and `POST /v1/auth/chat-link-codes` needs `connectionId`
- The routes `/v1/organizations/:oid/approvals` and `/v1/instance/approvals` and the MCP tools `list_approvals` and `decide_approval` are replaced by `/v1/inbox/tasks`, `list_tasks` and `decide_task`
- Digests and Chat channels are part of the Notifications module, with one page at each level: Rules, Channels, Digests, Chat app and Delivery log. An upgrade keeps everything, and what was off stays silent.
- **One SEO plugin.** AI visibility and Share images are parts of the SEO plugin, each with its own switch. Settings, switches and published addresses move with the upgrade; code that imports `separe/next/geo` changes.
- Comments, Discussions and Notes are one module, Workspace, with a switch for each. An upgrade keeps every switch: what was off stays off and what was on stays on.
- The former addresses of moved Server admin pages and of AI › Activity do not redirect.
- Accepting a translation keeps it as a draft; publishing is its own confirmed step, for one or many translations ([upgrade notes](docs/releases/0.250.0.md#upgrade-notes)).

### Added
- **How much may it do alone?** An agent's page asks one question with three levels and lists what the agent can do, asks first and cannot do.
- **Goal rules without GROQ.** A standing goal checks for an empty field, an old document or a short text, picked from your schema.
- **The assistant builds the content model.** Ask for a taxonomy with its terms, a new type or several at once, and it makes them in one change, goes on with the task and reports what it did.
- **Ask or Do it.** A switch in the chat lets the assistant make safe changes without a click. It still asks before it deletes, publishes or touches stored content.
- **Undo a schema change** from its card in the chat, with what would be lost.
- The snapshots a deleted project leaves are listed with their size and end date, and go when their retention ends.
- The chat app works in Slack and Microsoft Teams: people ask the AI assistant in a direct message or a channel and decide what waits for them with buttons, with their own access.
- **Agents pause notifications as a setting.** `update_settings` pauses rules, digests or the chat app of a project, an organization or the server, in the section `notificationPauses`.
- **Ready HTTP requests for agents.** The server skills list the `call_api` request of each action that has no tool of its own, by area.
- **Message log.** Server admin › Message log shows every email and channel message of the whole server, with statistics, the projects where messages fail and the most frequent errors.
- **Ollama and Ollama Cloud are providers of their own**, at the server and an organization: the address is filled in, the models load, and Test connection says whether a model calls tools, returns structured output and has enough context, with the setting to change.
- **Approval rules for the organization and the server.** They hold in every project below, can make agents' calls wait, and a lower level can only add to them
- **New page asks who it is for.** Only you, the project, or the readers of a knowledge base, in one menu.
- **Notes and the pages you work with are one list**, and each card says who can read it.
- **Copy a note to a page.** Its author sees who will read the copy and what does not fit before it is made.
- Rules, digests and the chat app can each be paused for a project, an organization or the server, for a while or until someone resumes.
- A digest goes to the same channels as rules and automations. Slack, Microsoft Teams, Discord and Google Chat are channel kinds of their own.
- **Parts of a plugin.** A plugin can split what it adds into parts with a switch each, at the server, the organization and the project.
- Settings › Feeds has three tabs: Website feeds, Custom feeds and Delivery. One guide covers them all, and every feed address stays the same.
- An organization can have its own AI connections (providers, keys and models). Its projects use them before the server's, and the organization pays; a project admin chooses whose connection the project uses
- A spending cap an organization sets on its own AI connection
- A private document an agent wrote counts as your members' text once a person approved exactly what the agent wrote
- **Relation map:** a new **Relations** screen shows how your documents point at each other, by type or by document, and lists what nothing points at and relations that lead nowhere. Agents read it with `get_backlinks { map }`.
- **One Relation field in the type builder:** several documents and the name on the other side are its settings.
- **A review before people publish.** An approval rule can let the document types and datasets you pick go live only after somebody else approved exactly that content. Off by default.
- **Request review** in the editor, in bulk actions and on releases; approvers find the request in Needs you with the changes, and approve, approve and publish, or reject with a comment.
- A review rule of the server or an organization is **required**, or **recommended**: then the levels below may change it or switch it off.
- **Add field › SEO** in the type builder puts the SEO fields on their own tab.
- **AI writes like a person**: a built-in instruction, on in every project, keeps empty phrases and invented details out of what AI writes, in any language. Switch it off for the server, an organization or a project.
- **A new instruction asks for three things**: what AI should do, where, and always or only for some content. A gallery of eight ready-made instructions gives you a start.
- **A user manual for the people who work in the Studio.** 24 short pages, one task each, from signing in to releases, translations and notifications.

### Changed
- **The AI settings show what most people need**; rare options are under **Advanced**, which is open when one of them is in use. No setting is gone.
- **Shorter paths in Content.** A project with up to 12 document types lists them all at the root; with more, a project admin pins the important ones to the top for everyone.
- **One layout from list to document.** Back, next and the breadcrumb keep the list's place, filters, sort and selected rows, and no pane stays empty.
- **The status is first in Filter** and has words in every list, with a Status column in a type's default table.
- The document editor has one actions menu and one **Share** button, both in the header.
- **The document History shows what each edit changed.** The timeline lists the revisions by day with the time, who made them and the changed fields; a revision opens against the version before it, or against the current one.
- **Nested fields read as text, not JSON.** History, the review inbox and AI proposals show only the parts of an object or a list that changed, with their field names.
- Agent calls that wait at an organization or the server are in the Inbox (Needs you) of the people who decide them; the separate queues are gone
- **One template gallery.** Page templates, dashboards, agents and automations start from the same gallery in the Studio.
- Administrators of a suspended organization can still take access away: revoke tokens, connections, invitations and preview links, and remove members
- The README is shorter and says what Separe is for: websites, apps and internal knowledge, with one set of rules for people and AI agents.
- A suspended organization refuses its administrators' changes to notification channels, digests, client details and approvals too. The instance admin can still change it.
- The server does not start when a route or a settings section lacks its module or agent tier, so a gap in the permissions cannot ship unnoticed.
- The email about a security release lists what the release fixes.
- **Tokens, members and roles work the same on every level:** the server, an organization, a project and your account share one token dialog, one list of invitations, one selection bar and one preview of a bulk change.
- **Studio navigation in one place:** every project tool is one definition and every hub (Settings, Server admin, an organization, Account) one tree, so the menus, searches, ⌘K and addresses always agree on what a person has.
- **Small fixes:** the tabs of a plugin's page sit under its heading, and with one organization its sidebar no longer leads into Server admin.
- The default table of a type leaves out long texts such as a meta description, and a long text you add uses the free width of the table.
- Help shows the manual first, and **Help** in the account menu opens the page about the current screen.

### Fixed
- Backlinks and the warning before a delete also list references inside inline objects of a text.
- Snapshots that could not be deleted with a project are tried again every hour, and an incomplete delete leaves no files behind.
- **Do it** in the assistant works in projects with private types: reading the content model no longer counts as reading text from outside.
- A field that the editor layout, the preview or an ordering uses can be removed, in the Studio and by the assistant.
- **Agents confirm two more destructive calls.** Copying a project to another server and deleting a page of a tree need `confirm: true` in `call_api`.
- Three texts in the settings that were wrong: the preview secret is never part of a site's preview URL, and two of them named modules that do not exist.
- The types of the plugin API match what the Studio provides.
- In a content table, Tab returns to the document you were on when someone else's change moves the rows.

### Security
- The activity log and notifications no longer name changed private fields to people and channels that may not read them.
- **Agents publish after reading your members' private content.** Sending data out still waits for a person, and text from outside holds both; the card names what was read.
- A linked Google Chat account counts only for the connection it was linked through, as in Slack and Microsoft Teams
- The body of a digest addressed to one person is shown only to that person, also in the server's and an organization's email log.

### Plugins
- **AI Assets** (`ai-assets`) 2.8.0 → 2.9.0 ([changelog](https://github.com/separecms/separe/blob/v0.250.0/plugins/ai-assets/CHANGELOG.md))
- **SEO** (`seo`) 3.30.0 → 3.31.0 ([changelog](https://github.com/separecms/separe/blob/v0.250.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.20.0 → 2.21.0 ([changelog](https://github.com/separecms/separe/blob/v0.250.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.250.0](docs/releases/0.250.0.md)

## [0.213.0] - 2026-12-22

### Breaking
- An AI agent's run that reaches a limit before its task is done is `failed` with `ai_run_limit`, not `succeeded`.
- `DELETE /v1/projects/:projectId` moves the project to the deleted projects instead of removing its data, and the activity event of a delete is `project.trashed`
- Approving an agent's draft keeps the change in the draft and publishes nothing; publishing is the new decision `publish` ([upgrade notes](docs/releases/0.213.0.md#upgrade-notes)).

### Added
- **Continue** goes on with a run that stopped at a limit, in the Studio, over HTTP and over MCP, without repeating its changes.
- **One backup policy for a whole organization.** Its administrators set targets, a schedule and a retention once, and every project is backed up, a new one from its first day.
- An overview of every project's backups for organization administrators, and an alert when one fails or is late.
- A deleted project can be restored for 90 days, exactly as it was, by an administrator of its organization or an instance admin (Organization settings and Server admin › Deleted projects). Its website and API stop at once
- **Delete for good** removes a deleted project at any time, with its snapshots if you want; how long projects are kept is a setting of the server (0 = delete at once)
- An administrator of the organization makes a new project from a snapshot: of a project, of a deleted project, or of one deleted for good whose snapshots remain. It starts with webhooks, automations and scheduled publishing off, and the dialog lists what to set up again

### Changed
- The default limits of AI agents and the assistant fit writing an article or translating a post.
- With a spent AI budget or no model, the assistant stays readable and says until when and who can change it.
- When the AI provider fails, people read what to do next in plain words; the cause is for instance admins only.
- The input of the AI steps in automations is a text field with the value picker.
- A call an AI asks you to decide says in words what will happen, to which documents and with which values, everywhere it waits.
- Separe makes the dry run itself before it asks, and its result is on the card: you decide once.
- **Reject undoes only the agent's change.** What people wrote in the same draft stays, and the review shows exactly what the agent changed.
- **One look for the Studio's controls.** Notes, unsaved changes, counts, back buttons and confirmation dialogs are the same on every screen.

### Fixed
- The Studio no longer stops loading when it is open in several browser tabs.
- The logo of the demo organization is readable in the dark theme, and `separe-server demo --organization … --refresh` no longer prints failures although it succeeded.
- **A publish waits for the change it belongs to.** The assistant's card reads **Apply and publish**, and a newer proposal replaces the older one.
- The project switcher shows long project names in full.

### Security
- Callers without access get the same `404` for a real and an unknown project, whatever they send.
- An agent whose changes need approval could restore deleted comments, notes and discussions without it, by adding `dryRun: true`.

[Detailed notes for 0.213.0](docs/releases/0.213.0.md)

## [0.212.0] - 2026-12-21

### Changed
- The account menu shows your roles as rows with where each one holds ("Owner · this project", "Server admin").
- The demo pins a few sidebar tools for the person who opens the Studio, a different few in every demo project.
- The Studio uses the width of the window on every tool page: a discussion, a release, an activity event, a deleted item, an email and a note open as wide as their lists, with the side column at the right edge.
- Forms keep a readable width from the same left edge, so a page's title no longer jumps sideways or sits in a centred column; Server admin's lists (Users, Organizations, Modules & plugins, Approvals) are wide too.
- Every page header has one way back: the breadcrumb, or on an item's page the link to its list, never both; Account has its breadcrumb.

### Fixed
- Studio notices (toasts) show at the top centre, so they no longer cover form buttons or the editor footer.

### Plugins
- **AI visibility** (`geo`) 2.17.0 → 2.18.0 ([changelog](https://github.com/separecms/separe/blob/v0.212.0/plugins/geo/CHANGELOG.md))
- **Menus** (`menus`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.212.0/plugins/menus/CHANGELOG.md))
- **Share images** (`og`) 2.15.0 → 2.16.0 ([changelog](https://github.com/separecms/separe/blob/v0.212.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.29.0 → 3.30.0 ([changelog](https://github.com/separecms/separe/blob/v0.212.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.19.0 → 2.20.0 ([changelog](https://github.com/separecms/separe/blob/v0.212.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.212.0](docs/releases/0.212.0.md)

## [0.211.0] - 2026-12-21

### Added
- Dashboards get an **Intro** widget: a full-width banner with a title, Markdown text, an image of the media library and up to two buttons, on project and organization dashboards.
- Every demo project opens with a dashboard made for it, and the Demo organization's home says what each project shows.
- The use-case demo projects show more of Separe: team discussions and notes, the article editor with its sidebar, and real page trees.

### Security
- Documents of a type missing from the schema are private, not public (TES-914).

[Detailed notes for 0.211.0](docs/releases/0.211.0.md)

## [0.210.0] - 2026-12-21

### Breaking
- Form submissions are visitors' personal data, so reading or writing them needs the permission `content:private-fields` as well as `content:read`. Viewers no longer read them; custom roles and tokens need the permission added.
- The knowledge module and its builds are removed: the Knowledge screen, the bases, the compiled entries' outline, builds, knowledge conflicts and gaps in Tasks, their MCP tools and routes. Passages, file text, `get_passages` and search stay in the core.
- Viewers and contributors see members' names, not their emails; admins and roles that may publish still see them, and **Settings › Members › Member emails** shows them to everyone.
- The Modules page lists 16 modules. The publishing calendar, type locks and preview links are always available. The magic link, answering other servers' reachability checks and client details are switched on their own pages. A module switch that names one of the six answers `400 not_a_module` with where it is set.
- One Inbox and one count. The bell opens the Inbox and shows **Needs you**: tasks waiting for you, comment threads waiting for your answer and direct asks until opened. Tasks is the Inbox's **All tasks** tab. The MCP tool `list_comment_notifications` and the routes `…/comments/notifications` are gone: use `list_inbox` and the new `update_inbox`.
- A project you are not in answers `404 not_found` "Project <id> not found" on every route, the delivery API of public projects included; `403` is only for members who lack a permission.

### Added
- **Public docs for agents.** Every docs page is Markdown at `/llms/<path>.md` without signing in; `/llms.txt` is a slim index of http links, and `/llms-full.txt` has every page in one file.
- The demo has a person for every role and access case (both organizations, an organization administrator without a project role, agent tokens and an OAuth grant acting for people), and a tested role matrix checks what each of them sees and may do over HTTP, MCP and in the Studio.
- Agents set up a whole content model in one step: `upsert_type { types: [...] }` (and `PATCH /v1/projects/<project>/schema`) saves several types together, so references among them resolve in any order.
- Schema problems say what to do next: an unknown reference target suggests creating the type in the same call, and a rule that is not an object (`invalid_rule`) shows the rule object to write.
- The demo organization has eight use-case projects next to the Demo site: a company website, a news magazine, product docs, a team wiki, an agent knowledge base, a careers site, shop content and real estate, each with its own schema, content, desk, views and team.

### Changed
- Account › Overview, Profile, Security and Notifications are redesigned: a profile card on the Overview, grouped settings forms, a protection summary and a card per notification group with **Set all…**.
- Agents are told which steps are a person's: the setup checklist marks them with the Studio link, and a valid credential in the wrong place hears why (`token_requires_mcp`, `tool_not_granted`).
- `separe agents mcp --scope project` writes only for the agents the repository uses; `--client all` writes every one.
- **Agent quickstart for a new project.** The AI coding agents guide covers a server with no project yet: connect, create the project, set up the schema, and the CLI path within one session.
- Agents: a one-project connection that calls `create_project` hears to connect again with All my projects; `list_mentionable_people` is a default tool in projects with pages; skills link to the server's public docs pages.
- When an agent asks for more access (`403 insufficient_scope`), the consent screen opens on **Custom** with the connection's choices and the needed permission ticked, and marks what is newly requested.
- Connecting the same app again replaces its earlier connection: **Account › Connections** lists it once.
- Agent hints, tool descriptions, emails and the demo name the Inbox (**Inbox › All tasks**) as the place where approvals, held calls, proposals and agent drafts wait.
- Demo: categories are a two-level taxonomy (News › Events, Guides › Writing and Development) with the tree manager, and the Next.js example's category pages list a parent's subcategories and their posts, with breadcrumbs on a subcategory.
- A taxonomy with tabs shows its built-in term fields (title, slug, description, parent) on its default tab.
- Members of an organization see its administrators by name, even without a shared project; the organization's member emails are for administrators.
- Internal: one level check for routes served at the instance, an organization and a project, ordered hook lists instead of wrapped store and service methods, and one write gate for content. Nothing changes for users.
- One **Share** dialog in the editor and on a release, with the **People** and **Preview link** tabs. A new project setting, **Who can share** (nobody, editors or project admins only), decides who makes preview links.
- The dashboard's **Needs you** widget, the organization home and `get_project_context` (`inbox.needs`) show the same number.
- **One shell at every level.** An organization and Server admin look like a project: the same top bar with search, a left sidebar with the level's tools and **Settings** at the bottom, and the breadcrumb above every page.
- **The same name and place for the same thing.** "API" for the tokens of a project, an organization and the server; Two-factor next to Roles in a project and an organization. With one organization, Server admin lists the organization's own sections only, and each page both have (API, Email, AI…) is one page.
- The project's Getting started checklist shows your part of each open step: what only a person does, and what waits for your approval, with a link to the screen.
- Row actions in tables, page trees, taxonomies and media folders appear over the row's end on hover, so titles keep their whole column.
- Bylines read well in the editor's sidebar, an overridden alt text wraps, and a media file's quick look has the file page's layout.
- **The Studio always shows where you are.** A tool opened from **More** gets a temporary, highlighted row in the sidebar; every page has the same header (breadcrumb, title, then tabs) and one of two widths.

### Fixed
- **Agents get schema and admin rights over OAuth.** OAuth agents (Claude Code, claude.ai, Cursor) can be granted schema changes and project management: the consent screen offers `schema:write` and `admin` (unticked), and a call that needs a scope the connection lacks answers `403 insufficient_scope` so the client can ask for it.
- The document picker no longer picks from the previous results when Enter is pressed while a search is still running: it waits for the results and picks the first match.
- A new document opens with the cursor in its title, counts its validation errors on the tabs and Validation at once, and reads "Created an untitled blog post" in the activity log instead of its id.
- A form automation whose run-as credential lacks `content:private-fields`, enabled by someone who does not have it, is paused with `run_as_owner_demoted` and the project's owners and admins are told, instead of dropping submissions without a word.
- Scheduled releases and document schedules publish form submissions while the person who scheduled them reads submissions, and fail with `form_submissions_forbidden` otherwise (instead of `not_found`).
- Fix: form automations no longer drop submissions without a record right after a server start, or when their chosen run-as credential lacks `content:private-fields`: Separe runs the run-as check at once, refuses such a credential on enable, and pauses the automation when it loses the permission later (`run_as_credential_lacks_permission`).
- Studio: **Clear all** in a Content list also removes field filters such as *Status: Draft*, and the delete dialog of a never-published draft no longer mentions a published version.
- Studio: a tool's link without a dataset opens the tool in the default dataset, every tool's route says "Your role cannot open …" the same way, and the organization's Notifications and Digests leave Server admin while their module is off.
- A click that changes the Studio's URL twice keeps both changes (**Clear filters** in Submissions left the search in place).

### Security
- An organization's member list shows account status to administrators only, and no emails to agents acting for other members.

[Detailed notes for 0.210.0](docs/releases/0.210.0.md)

## [0.206.0] - 2026-12-19

### Added
- Article layout: `editor.mode: "article"` edits long articles on a writing canvas (the title as a large heading, the lead and the text in a reading column) with a sidebar: the document at a glance, the image and panels of fields. The demo's blog posts use it.
- Panels: `editor.panels` groups fields in titled panels that fold, in the sidebar or below the article or the form, on every tab or on the tabs they name. The type builder's **Editor layout** sets the mode, the canvas's fields and the panels.
- A run's page is laid out anew: the run in one sentence, the steps as a timeline with a bar per step, the trigger beside them with what changed, and every input and output as a readable list (documents as links, **JSON** a click away).
- Plugin steps get proper forms: labels, pickers and **More options** from the hints a plugin gives, or from what its schema allows; plugin steps can have a one-line `summary` for people.
- *Only start when…* is hidden for schedules; a filter a schedule already has still applies and stays visible.
- Demo: categories have a page (`/categories/<slug>`) with Content and SEO tabs, a description and SEO texts in English and German; the Next.js example renders the category page with its metadata and links to it from posts and cards.
- Content lists filter by any field of the view from the first Filter menu: Categories, Byline, Tags, a status, yes / no and the sites, "is any of" or "is none of", as chips in the address that Save view keeps.
- Tables show the language and the sites as columns, keep the title cell to the title, and fit chip columns with "+N".
- A chart view lists its groups with a bar, the count and the share; a click opens the list filtered to that group.
- Dashboards redesigned: the project, organization and instance dashboards use the screen's width, every widget is one card with an icon, a title, a short status and its link, and stat tiles show larger figures with their change.
- Edit dashboard shows the dashboard as it will look: each widget draws live with a slim edit bar (drag handle, width, settings, ⋯), sections have a labelled **Section title**, and a sticky bar holds **Undo**, **Redo**, **Add widget**, **Templates**, **Cancel** and **Save** with the unsaved-changes state.
- **Add widget** opens a searchable catalogue by category that says what each widget shows and who sees it; drag and drop moves widgets between sections and shows where they land.
- Organization and server digests can open with an AI summary and go to notification channels, as project digests do. Their summary uses the server's models, with no budget.
- The digest editor's next runs show in the zone each run goes out in, for example *Mon 21 Dec, 08:00 Europe/Bratislava*.
- The settings file carries the **Digest summaries** agent (`ai.agents.digest`) while the digests module is on.

### Changed
- The editor's header has a back arrow to the document's list, and its trail shows every level when it fits.
- The project sidebar has a visible collapse button next to Settings, like a Content pane's; the handle on its edge still works.
- Folded Content panes keep a strip at the left edge, and the editing language is one menu, like the translations menu.
- Studio: controls that do the same job are one implementation: the way back over a page's title, copy buttons, search boxes, the language picker and language lists, relative times, status colours, count badges and detail-page cards.

### Fixed
- Presentation has a **Back to editor** button, and the editor's **Preview** menu opens the raw JSON (Inspect).
- Content has no Peek: the editor opens beside the list. Peek stays in Tasks, releases and the Calendar, and its **X** closes it again.
- Release highlights in Server admin › Updates, the Update dialog and `separe-server upgrade` read as plain text: no stray `**` or `*` around bold and italic words, and no half `code` span at a cut.
- The dry run of `sudo separe-server upgrade` looks the latest release up, so at the version that runs already it plans no backup and no image tag, as the real run does.

### Plugins
- **SEO insights** (`seo-insights`) 2.18.0 → 2.19.0 ([changelog](https://github.com/separecms/separe/blob/v0.206.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.206.0](docs/releases/0.206.0.md)

## [0.205.0] - 2026-12-18

### Breaking
- Automations without code. Every trigger and step opens in a large dialog with its own form: people and roles, documents, fields, schedules, values as chips in text (`{{ $trigger.document.title }}`) and conditions as rules; expressions and step ids sit under **More options**. Existing automations should be recreated.
- A token with its own permission list, or a custom role, starts an AI agent with a built-in role (editor, contributor and up) only when it also holds the new `content:private-fields`, because the agent reads private fields (`403 ai_agent_exceeds_starter`). Add the permission to such tokens and roles.

### Added
- New steps: **Notify people in the Studio**, **Post to a channel**, **Add a comment** and **Find documents**; emails go to roles, people and addresses; New automation picks what starts it from cards in words.
- The Demo site has three new recipes (*Flag big quote requests*, *Thank newsletter signups*, *Posts without a meta description*), and its other automations use values and rules.
- Digests can open with an AI summary (off by default): 2 to 4 sentences per copy, one model call per distinct copy, within the project's AI budget, with a plain line instead when it cannot be written.
- A project digest can also go to notification channels and Google Chat spaces, rendered as a role you choose without private types or form submissions; only the Studio sets them.
- Digests: more sections (AI runs, agent goals, AI spend, automation runs, comments waiting for you, email delivery, plugin sections such as Search insights), server digests for instance admins in Server admin › Digests, and the hour in each recipient's own time zone.
- Pause every digest of a project, an organization or the server at once, in the Studio and over HTTP (agents with `call_api`).
- `separe digest list | preview | send` in the client CLI.
- A field can show on several tabs, as in Sanity: `group: ["content", "seo"]`, with one value on each.
- Private fields: one document type can hold public and private data. Mark a field, a tab or a fieldset `visibility: "private"`; only people and tokens with the new permission `content:private-fields` read and write it, and websites, viewers and anonymous readers never get it, on any path.

### Changed
- The taxonomy manager and the page tree share the menus' tree: the same drag, Alt+↑↓, Alt+←→ and Enter, and every move shows at once.
- The topbar's project switcher shows each project's mark; `demo --refresh` sets the demo brand where it is missing.
- Modules and first-party plugins link to their page on separe.dev; the Next.js example's header menus open on click and close on Escape.
- Removing a chat connection that notification channels still send through is refused (`409 chat_connection_in_use`); the Studio lists those channels with links. Decisions made from chat are recorded in Activity with the channel **Chat**.

### Fixed
- Tokens with an earlier editor role's permission list are the editor role again: they share previews and start AI agents of the editor role. The preview page shows a byline's role and a listed value by their titles.
- Stored agent policies, AI agents and agent templates no longer name the MCP tools removed in 0.204; **Ask before admin changes** holds the project's admin changes, organizations and the server.
- Updater: after a rollback, the next update to the same release runs its doctor check and could roll back again (Docker 29 dropped the image the updater's helpers started from).
- Updater: a job carried on after the updater restarted no longer repeats the installer's log; `sudo separe-server updater status` reads the updater from the server.

### Plugins
- **Menus** (`menus`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.205.0/plugins/menus/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.17.0 → 2.18.0 ([changelog](https://github.com/separecms/separe/blob/v0.205.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.205.0](docs/releases/0.205.0.md)

## [0.204.0] - 2026-12-17

### Breaking
- Agent boundaries. Every write route and MCP tool has one of three tiers. Agents act within their role and policy (`agent`), some changes always wait for a person (`approval`), and credentials, people, secrets, AI agent governance and irreversible deletes are made in the Studio only (`studio`, `403 studio_only`). The MCP write tools of the Studio-only areas are removed.

### Added
- Branding: organizations and projects get a logo, a dark logo, a square mark and a display name, shown in the switchers, project lists, the sidebar, the dashboard, invitations, emails and the browser tab. A project without its own shows its organization's.
- A person sets it in the Studio; agents read it with `get_settings { section: "brand" }`.
- Chat channels (the new `chat` module, needs AI): connect a project to Google Chat, ask the AI assistant in a direct message with your own access, and approve or reject what waits for you with buttons.
- People link their chat account with a one-time code (Account › Chat accounts) and choose which notifications come as direct messages; notification rules can post to a space as the chat app.
- Digests: scheduled email digests an administrator defines for a project or an organization, from the dashboard widgets, rendered for each recipient with their own access (an optional module).
- Settings › Digests with a live preview, **Preview as**, a test to yourself, **Send now** and the history; a per-digest unsubscribe only the person can undo.
- Agents: `list_digest_sources`, `list_digests`, `upsert_digest` (`dryRun` preview), `preview_digest`, `send_digest` and `delete_digest`.
- Knowledge bases build themselves: an AI run writes one entry per topic from the sources into a release for review, and rewrites only the topics whose sources changed.
- Sources that disagree become tasks; the value a person keeps is saved as an instruction the next build follows.
- Navigation menus: the built-in **Menus** plugin (off until a project turns it on) adds menu documents edited as a tree, named locations per site, notices for items whose page is gone and `separe/next/menus` for the website. The demo's header and footer come from it.
- Link fields can store weak references (`weak: true`), and plugins get the `SortableTree` component.
- **Module and plugin indexes.** Each release writes `docs/releases/modules.json` and `docs/releases/plugins.json`: every module and first-party plugin with its description, docs link and changelog, in the shape a website or a plugin registry reads ([Module and plugin indexes](docs/reference/module-and-plugin-indexes.md)).

### Changed
- Contributors: `scripts/gates.sh --auto` plans what a change needs (the e2e specs it touches, Postgres, a Docker build) and runs only that; a new release tag no longer re-runs most unit tests.

### Fixed
- Inbox: **Mark unread** and **Mark read** on every update, comment mentions, replies and note notices included (`POST …/inbox/state { read: false }` worked only for the Inbox's own notifications).
- A role change applies to the two-factor requirement at once; an `ai.agent` step's duration counts the agent run.
- Studio polish: the selected option of a choice control shows in dark mode, the agent run page keeps its header and controls on one row at 1280 px.
- Escape right after a dialog opens over another dialog closes only the new one; the welcome no longer closes (and counts as skipped) when Escape closes Connect your agent.
- Writes keep their speed on a server that has served reads: 16 concurrent writers create about 35 % more drafts a second than before, and as many as one writer.

### Plugins
- **AI visibility** (`geo`) 2.16.0 → 2.17.0 ([changelog](https://github.com/separecms/separe/blob/v0.204.0/plugins/geo/CHANGELOG.md))
- **Menus** (`menus`) 1.0.0, first release ([changelog](https://github.com/separecms/separe/blob/v0.204.0/plugins/menus/CHANGELOG.md))
- **Share images** (`og`) 2.14.1 → 2.15.0 ([changelog](https://github.com/separecms/separe/blob/v0.204.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.28.0 → 3.29.0 ([changelog](https://github.com/separecms/separe/blob/v0.204.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.16.0 → 2.17.0 ([changelog](https://github.com/separecms/separe/blob/v0.204.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.204.0](docs/releases/0.204.0.md)

## [0.203.0] - 2026-12-15

### Added
- AI agent runs can be paused, resumed and taken over: the person who takes over gets the run's drafts, proposals and planned next steps (Studio, HTTP and MCP `update_ai_run`).
- New agent › From a template opens a gallery of six ready agents (SEO reviewer, copy editor, translator, freshness reviewer, link checker, alt text writer), filled in for the project and checked with a dry run.
- Agent suggestion rules name the custom agent they cover, and the server refuses a trust entry that an ask-first entry overrides.
- Lock a document: everyone in the project keeps reading it, only the people you choose and project admins change it (**⋯ › Lock editing** in the editor, General access in Share, `share_document { generalAccess: "view" }` for agents).
- Scheduled publishing of a restricted or locked document runs when the person who scheduled it may still edit it.
- The Inbox is live: new tasks, mentions and approvals show in the Inbox, its counts and the bell without a reload (a per-person event stream, `GET …/inbox/events`).
- Follow or unfollow a saved view from its menu; edit a proposed reference or image before you approve an agent's proposal.
- Notification channels and rules travel in the project settings file (secrets only as `env:` references); SMS channels can send short links; organization and server rules pick projects by name.
- Restricted documents stay restricted in knowledge entries, snapshots, copies to another server, releases, templates, comment reactions, agent runs and run logs.
- Knowledge entries are private to anonymous readers of a public dataset, as the entry type says.
- The page tree, tables, boards and galleries mark restricted and locked documents, as the lists do.

### Changed
- A retried automation run marks the steps it kept from the failed run, links back to it, and keeps the decision of an `if` or `switch` around the step it retries from.
- Templates pick their document type from the fields it has, then the documents, and ask when nothing tells the types apart.
- A list's search snippet runs under the title and badges and starts near the first match; the Tasks tab for what AI agents wait for is **AI proposals**.
- Dashboards: page and database templates count toward the workspace purpose, the demo's "Content at a glance" has a curve, and the API card charts its requests.

### Fixed
- A two-factor policy of some roles gives someone who takes a covered role later (made an instance admin, a new organization or project role) the whole grace period, and the days left count the current day.
- The screens that make agent credentials (Account › Connections, Connect an agent, an app's consent screen) say in place when two-factor authentication must come first, with Set up now.
- The members export follows the Two-factor filter; the policy page reminds the people you tick; the 2FA chip is in the Status column.
- The Inbox no longer sends a waiting reminder for every task that was already open when it started (after the upgrade to 0.202), and reminder emails give the date in the project's time zone instead of ISO text.

[Detailed notes for 0.203.0](docs/releases/0.203.0.md)

## [0.202.0] - 2026-12-15

### Added
- Two-factor authentication can be required by policy at the server, an organization or a project, for everyone or some roles, with a grace period, a prompt and a forced setup after the deadline (TES-835).
- Policy pages show who lacks it and send reminders; members lists filter by two-factor; recovery codes can be printed and renewed when few are left.
- Replay an AI run with another model or other instructions (a dry run by default), and revert one step of a run from its timeline (TES-772).
- Agents get trust per action (propose, act and notify, act silently), quiet hours, and can ask a person a question; standing goals can propose or make their fixes after a check, and project admins choose per field whether an agent's suggestion is shown, hidden or applied (TES-773).
- Automations start from templates: New automation › From a template, and `create_automation_from_template` over MCP, with this project's types and forms filled in and a test run before saving (TES-774).
- Versions say what changed in words and roll back to a new draft version; runs show retried attempts, onError fallbacks and why a Wait for step waits; each step has Retry from here.
- A failed run is the activity entry `automation.run.failed`, which the Notifications module can send to chat or SMS.
- **Dashboards by purpose.** Separe works out whether a project is a website, a workspace, a knowledge base or a lead inbox, and **Start from a template** builds the matching dashboard from its own views, types and modules, with a dry run and the list of changes. Agents use `list_dashboard_templates` and `apply_dashboard_template`.
- **Six new dashboard widgets:** Content at a glance, Coming up, Comments for you, Website, Knowledge bases and AI agents; Recently edited can list only your own edits.
- **Calmer dashboard cards:** shared stat tiles with curves (for plugins too), widgets that keep their place with an all-clear line on an arranged dashboard, and wider board and calendar views.
- Several project dashboards as tabs, each for everyone or for chosen roles: arranged in the Studio, over HTTP and MCP, or in code with `tab()`.
- Organization administrators arrange the organization home like a project dashboard, and save dashboards as templates that every project of the organization offers.
- The dashboard editor shows each widget live while you arrange it; Start from a template is a wide dialog with comparable cards.
- Share one document with chosen people, like a private page in Notion: a restricted document is visible only to the people on its list (view, comment, edit, full) and to project admins, and pages below it follow it (TES-556).
- Everything else in the project leaves it out for everyone else: lists, counts, search, the page tree, references, history, the Trash, activity, notifications, Tasks, the AI assistant and MCP.
- New module **Notifications**: rules send chosen activity of the server, an organization or a project to Google Chat, Slack, Microsoft Teams, Discord, signed JSON, email addresses or SMS (Twilio, Vonage or an HTTP gateway), with a preview, bursts, hourly limits, quiet hours and a delivery log.
- Inbox: one place per person for Needs you, Updates and My work, with snooze, done and read; the bell is its Updates, and the Tasks badge counts the same tasks as Needs you.
- Approval rules: ask for two approvers for publishing or schema changes, or approvals from given roles or people; enforced on every approval (Studio, HTTP, `decide_task`), with a dry run, and reminders for tasks that wait or expire.
- Notifications for review requests, new tasks, reminders, agents' questions and goal reports, failed automation runs and saved view matches, each by email right away, in the daily digest or off.

### Changed
- Analytics over long ranges is faster: the agent and firewall counts have day and month rows, the overview's five top lists come from one grouping, and charts by UTC day read day rows (TES-508).
- The demo's AI area has two weeks of history: AI calls, runs of the Researcher (now on) and an assistant conversation, written by the seed without a model call (TES-828).
- In the demo, the handbook's "Task" type is now "Backlog item" and the notebook "Personal" is "Scratchpad", so neither is mistaken for Tasks or the Personal filter.
- More of what the server keeps in memory follows a write instead of being built again on the next read: views of custom roles, release views, page trees, term hierarchies and translation groups, and a new sorted index for lists of one type sorted by its own fields (the latest posts, the Studio's lists) (TES-757).
- The SEO plugin's keyphrase check reads only the documents that changed since the last analysis, through the new plugin API `ctx.content.memo`.
- A search of a word that most documents contain takes about half the time on both engines, and a repeated search answers from the query cache until the dataset changes (TES-738).
- Inbox in the sidebar: one "needs you" count everywhere (sidebar, Inbox, the bell's new Needs you tab, My work); Tasks moves to More.
- An agent's page has one section, What this agent may do, with the effect of each action and which setting decides it.
- Polish of tonight's screens: automation templates in a wide dialog, run pages, approval and notification rule pickers, two-factor placement, tones in light and dark.

### Fixed
- Content: the wide table shows each document's open comment threads and, while searching, the matched words under the title, as the list rows do.
- Releases: when **Add documents** fails because the release changed meanwhile, the page refreshes at once and the dialog says why.

### Plugins
- **AI visibility** (`geo`) 2.15.0 → 2.16.0 ([changelog](https://github.com/separecms/separe/blob/v0.202.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.27.3 → 3.28.0 ([changelog](https://github.com/separecms/separe/blob/v0.202.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.15.1 → 2.16.0 ([changelog](https://github.com/separecms/separe/blob/v0.202.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.202.0](docs/releases/0.202.0.md)

## [0.201.0] - 2026-12-14

### Breaking
- A new document of a form type that does not come through its form (the data API, actions, MCP) needs a project admin (`403 submission_create_denied`).

### Added
- **Update from template** takes the organization template's newer role, tools, ask-first list, budget and limits too, shows what changes first, and keeps what the project changed; the templates dialog edits every field.
- An agent that delegated work reaches works within the delegating agent's access, so a recipe's delegation no longer fails on an existing agent with a higher role.
- Your own assistant answers become eval cases of the assistant; instance admins read a person's AI preferences only with a reason, and the person sees every read.
- Form submissions live in **Submissions** only: the demo's Content structure no longer lists them under **Form submissions**, and a submission opened in the editor has **Apply changes** instead of Publish, with no release picker, scheduling or AI. A form can let project admins add a submission by hand (`form.studioCreate`, a switch in the type builder).
- The editor hides the sites picker (the globe) on private types and on types without a URL, and the publish date field where the footer's date control already shows it.
- Knowledge bases (the new `knowledge` module): one clean entry per topic, an outline agents read first, and a **Source changed** badge when a cited source changes; the **Knowledge** screen, three MCP tools, and the outline in the assistant's prompt.
- Passages: documents and uploaded files (PDF, DOCX, HTML, Markdown, text) are cut into passages with their place, for citations; `search_documents { passages: true }` and `get_passages` return them.
- Releases: **Add documents** on a release's page picks several documents at once (search, type and status, the release's own documents marked) and adds them in one step, the way MCP `add_to_release` does.
- **Update from the Studio**: Docker server installs can add the optional updater (`sudo separe-server upgrade --with updater`). Instance admins then select **Update to x.y.z** in Server admin › Updates, after the release notes and Upgrade notes. Agents call `start_update`, which always waits for a person's approval.
- The updater checks each release against the official channel (npm provenance, the tag, the installer's SHA-256), backs up, runs the installer and `doctor`, and rolls back when the new version is not healthy.

### Changed
- One Studio behaviour for everyone: Classic and Calm are now only visual styles. Classic users see changes: Theme, Help and Server admin move from the top bar to the account menu, and the sidebar is the tools of your role, your pins and **More**.
- Content works the same in both looks: a type list opens wide until a document opens, one toolbar (Search, Filter, Display) with the view in the address, and one **Document panels** menu in the editor header.
- Settings has five task groups and **Find a setting** for everyone; Submissions has one **Assigned to me** view across every form.

### Fixed
- An assistant run's page and report say where a call waits for your click (**Approve in the chat**) instead of reporting nothing to do; steps name documents by title.
- Automations: **Insert a step here** places the new step under the step before it and moves the steps below down; **Test again** repeats the chosen real steps and AI.
- The install script's end screen of a reinstall over kept data says "Installed: v0.x.y over the kept data" instead of "Upgraded: v? to v0.x.y".
- A media file's ✨ next to Title or Description says **Generate title** or **Generate description**, and alt text puts each language above its own full-width field.
- `separe-server upgrade` no longer stops after a healthy start when the new container answers its first command late.

### Plugins
- **SEO insights** (`seo-insights`) 2.15.0 → 2.15.1 ([changelog](https://github.com/separecms/separe/blob/v0.201.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.201.0](docs/releases/0.201.0.md)

## [0.200.0] - 2026-12-13

### Breaking
- **One CLI shape.** Fewer commands in four groups: `demo`, `agents`, `instance`, `deploy` and `pull` take over from a dozen others ([upgrade notes](docs/releases/0.200.0.md#upgrade-notes)).
- **One IP policy.** The client details setting `ip` (truncated, hashed or the new "not kept") decides how the activity log, the analytics request log, sessions and token use keep addresses; the analytics `ip`, the instance activity `ip` and the `maxIp` logging limit are gone ([upgrade notes](docs/releases/0.200.0.md#upgrade-notes)).
- **Module permissions read only their own area.** A token or custom role with only `analytics:read`, `email:read`, `automations:*` or another module permission reads content like an anonymous visitor; add `content:read` to read drafts, private datasets or the schema.

### Added
- The assistant reads PDFs with every model (as their text where the model does not read PDF files), retitles a conversation after its third turn, and answers your own agent over MCP with `ask_assistant`.
- AI assist in the editor shows suggestions with the assistant's field diff and applies only the fields you tick.
- Automations explain themselves: if and filter steps, and a trigger filter that does not match, list each check of the condition with the values it read. A test can run its AI steps on the model, and `run_automation { dryRun: true }` tests a flow over MCP.
- The automation builder has one step editor, the canvas, with actions on its lines: insert a step on a line, or remove the connection. The Steps and JSON tabs are gone (JSON is **Edit as JSON** in the ⋯ menu).
- CLI: every command's `--help` has the same page in both CLIs: a title, then Usage, Options, Examples and Target (what the command talks to).
- CLI: `demo` prints its summary in sections (Sign in, Demo content, Website, Tokens), and `init` shows each step of the setup with its status.
- **`separe deploy` and `separe pull`** send or fetch the schema, settings, automations and dictionary of a repository in one step, with one dry run.
- Image points: `options.points` on an image field puts numbered points on the picture, each linked to a document or a URL (a lookbook or a shoppable photo), with a Studio editor for mouse and keyboard, an AI suggestion and `imagePoints` in `separe/image`.
- AI fills a media file's title and description: **Generate title and description** on an image's page (with ✨ next to both fields, and in **Fill missing metadata**), and the agent action `describeImage` over MCP and HTTP.
- Plugin side sections of a media file's page join its one **Save changes** (`setPending` on asset panels).
- A media file opens as its own page (`/media/<assetId>`) with the preview and tabs on the left and the editable details on the right, one Save, ← / → through the list you came from and Back that keeps the library's filters and scroll position; image fields and pickers keep a quick look with **Open the full page**.
- AI in a file's details: an **AI** menu with **Fill missing metadata** and a ✨ per field (alt text per language, tags, focal point), with results to review before saving.
- Plugins place asset panels as tabs or side sections (`placement`, `order`, `permission`) and add AI actions to a file's ✨ menus (`assetAiActions`).
- Organization settings › Usage shows more: a tile per quota, a year of API requests, storage by kind, each project's storage and, for administrators, the AI spend this month per project.
- `GET /v1/organizations/:oid?usage=detail` and `get_organization { usage: true }` return the same in one read.
- Tasks › Needs you: one review inbox for AI work (proposals, held calls, requests, proposed instructions and memory), grouped by run, with a field diff for text, Portable Text, references and images, keyboard triage (`J` `K` `A` `R` `E`) and bulk decisions.
- Partial approve and edit before approve of an agent's proposal, and rejections with a reason the agent reads, offered as a proposed instruction; the same choices over HTTP and MCP (`decide_task` `fields`, `values`, `learn`).
- An AI run's page starts with a short report (what it changed, what waits for you, what failed) and shows its steps as one timeline: model calls with their cost, tool calls with what they worked on and what came back, held calls, and the runs it delegated to as a tree.
- An agent's page says in one line what it may do, and shows what it did: its runs of the last 7 days, the share that succeeded, their cost and its latest runs.
- The same timeline shows the AI runs of an automation run and the run under an assistant answer; agents read the report and the timeline with `list_ai_runs { id }`.
- Standing goals for custom agents: a goal such as "Every product has a description" with a check that finds the documents missing it, checked on a schedule, after publishing or uploads, or on demand. Each check is a dry run with a report; the fixes run as proposals that wait in Tasks.

### Changed
- The agent page in Settings › AI › Agents is one calm column: an existing agent's spend, state, owner and credential sit in a strip under the header, and the single tools and the limits per run fold away with a summary.
- The new agent form no longer shows "Give the agent a name" in red before you type; the error shows once you leave the field or press Create, which takes you to it.
- Detail pages (an agent, a run, an AI call, a conversation, an email, an activity event, a snapshot, a user) share one header style with the rest of the Studio: the title and its badges on one line, the description under them.
- Studio: the list header's + New creates the document and opens it in every layout and both looks.
- `separe dataset`, `backup` and `migration` run over HTTP from the `separe` package; image sizes are made after imports and restores by themselves.
- **One date and time format in the Studio.** Every date and time follows the browser's order of day and month and its 12- or 24-hour clock, including Insights, tables, Help and the trash.
- **One date and time input.** Dates are typed or picked on a calendar, times are typed, instead of the browser's mm/dd/yyyy controls.
- **Choose how addresses are kept without the Client details module.** The IP address setting (truncated, hashed or not kept) is available and applied at the server, organization and project levels while the module is off. Nothing else about the client is recorded until you turn the module on.
- **One home per setting.** A shorter Server admin menu, server setup and status on Health only, client details and ended preview links on Data retention, Client details and AI tabs in organization settings, and "Allowed to use the server's models" for a project's AI switch.
- Studio: shared components instead of copies: one "Nothing matches" state with Clear search, one "This link does not work" page, one Connect an agent picker, one date filter, one followers block, one role table and one tab strip for module screens (TES-824).
- Studio: module screens (Analytics, Activity, Translations) put the title above the tabs and Settings as the last tab; the notification bell groups notifications per thread (TES-824).
- Studio: fewer duplicates on Members, Tasks, Discussions and Media: Invitations is its own tab, no "0" counts, no empty filters, "All files" once (TES-825).
- Studio: the AI settings screens, the image editor and media versions show failed actions and failed loads with the shared error states.
- Studio: on Server admin › Search engines, a failed save shows above the Save button.
- **Less on every screen.** The welcome is one step, Account's Notifications and Profile are one choice per row and one form, the assistant keeps its numbers behind Details, and dashboard tiles, list views, Help and the AI pages lose their repeated controls.
- **Settings show people what they can use.** Without the admin role, a settings section is listed only when its work is allowed; nothing changes for admins.

### Fixed
- The magic link check no longer contradicts itself, session idle timeouts read in hours, Live traffic's duration fits, and paused backup schedules say Paused.
- Studio: field, type, permission, event and trigger names read as words everywhere, with one sentence-case rule; a read-only editor says so and hides Publish, the release picker and the AI panels.
- Studio: names are no longer cut short in list headers, form lists and the submission pane; wide tables offer a button to the next columns; numbers in tables stay on one line.
- Discussions: "unanswered" means no answer marked and no reply from anyone but the author.

### Plugins
- **AI Assets** (`ai-assets`) 2.7.1 → 2.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.200.0/plugins/ai-assets/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.14.0 → 2.15.0 ([changelog](https://github.com/separecms/separe/blob/v0.200.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.200.0](docs/releases/0.200.0.md)

## [0.154.0] - 2026-12-12

### Breaking
- The `message` of a CLI error (and of its `--json` form) is the sentence alone, without the `403 forbidden:` prefix; the code and the HTTP status are fields.

### Added
- Assistant: answers questions from the knowledge base and the Separe docs with linked sources, and says so when no source answers.
- Assistant: one chip per part of the context (the document, the selection, the screen), each removable; proposals show the words that changed and apply only the fields you keep.
- Assistant: a failed answer says what to do next (Send again, the settings that fix it); your own agent lists, reads, renames and deletes your conversations over MCP.
- Both CLIs lay their output out the same way: text wraps to the terminal (80 columns when piped) with a hanging indent, errors lead with the sentence and put the code on a muted line, tables have a header, and every change ends with one `✓` line.
- `--json` on `seed`, `users create`, `tokens create`, `tokens revoke --instance` and `typegen`; a command without JSON output refuses `--json` with a hint.

### Changed
- Studio: a quiet offline bar across the Studio; it refreshes the screen when the connection is back.
- Studio: failed saves, checks and runs show one compact note with the server's message, the code, the hint and Details with Copy.
- Studio: plugin crashes, plugin load errors and unknown sections of Settings, Server admin and organization settings use the shared state screens.

### Fixed
- A damaged image upload (a file cut short, a broken PNG) is refused with `422 invalid_image` and a hint on every upload path, instead of `500 internal_error`.
- Sign in: a wrong two-factor code empties the field and keeps the cursor in it; Tab goes from the password to **Forgot password?**, past the show-password button.
- Demo: the event page is on the main site only, so the Journal's SEO audit leaves it out; the policies have SEO titles and descriptions.

[Detailed notes for 0.154.0](docs/releases/0.154.0.md)

## [0.153.0] - 2026-12-12

### Added
- Tasks: approve or reject several tasks at once after a check that says what happens to each; agents get `decide_task` with `ids` and `dryRun`.
- Lists: Display has Group by and Properties (Tasks, Submissions, the Media list, Trash), and the AI runs and Submissions have a period, all kept in the URL.
- Submissions: All forms searches every form, the form's own fields are filters with counts, and email logs filter by template and recipient.
- A new person's first visit to a project opens a short welcome for their role (editor, developer or admin), an optional **Connect your agent** step that shows when the agent's first call arrives, and a five-stop tour of the Studio.
- What a person has seen is stored on the server, so it never repeats on another device; **Help › Welcome and tour** shows it again, and a project admin can show it to a member again from **Settings › Members**.
- The OAuth consent screen has **Not you? Sign out** (it comes back to the same request after you sign in), says when an unverified app registered itself, and preselects the choice you allowed an app last time.
- Password fields on the sign-in pages have a show-password button.
- In the demo, Preview and Presentation open the event and the policies on the Next.js example's own pages.

### Changed
- The sign-in pages, the setup wizard and the OAuth consent screen share one calm frame: the logo in a top bar, one card, the main action last.
- The consent screen fits a desktop window: who asks on the left, what it may do on the right as plain-language presets (Read only; Drafts, reviewed by a person; Drafts and publishing; Custom), and Allow access always in view.
- The wide Content table has the document list's keys: J and K move between the rows, Enter opens, Space peeks, X selects; in Calm, **New** opens the editor with the new document.
- The built-in project dashboard puts the editor first (Tasks for you, Recently edited) and no longer shows Quick links; arranged dashboards keep their own widgets.
- Calm: a media tile shows how many documents use it only on hover or keyboard focus.
- One calm design for the Studio's error and state screens: the whole Studio failing, a project that does not open, an unknown address, a crashed screen, no access and a module that is off, with Try again, an automatic retry and copyable support details.
- Every screen, list, panel and field that fails to load shows the same quiet in-screen state instead of a red box.
- The Studio loading shows the faded Separe mark and "Loading" instead of a bare spinner.

### Fixed
- Calm shows a page's whole description again instead of cutting it after one line.

[Detailed notes for 0.153.0](docs/releases/0.153.0.md)

## [0.152.0] - 2026-12-11

### Added
- AI in the editor's daily work: save an assistant chat as an AI action, continue an agent or automation run in the chat, and write a release's summary with AI.
- Delegate documents to an agent from a list selection, a task or a failed schedule; a chip in the document header links to the active run.
- The Calm look: a quieter Studio you switch on in the account menu's Appearance (Classic stays the default), with the tools of your role in the sidebar, everything else in a searchable More, and up to 7 pins.
- Pins: keep documents, views, Structure places and tools in your sidebar, stored on the server per person and project; agents pin over MCP and HTTP (`kind: "pin"` of the saved views).
- Settings and Server admin get a search field in the Calm look; Settings are grouped by task.
- Content in the Calm look: the content root shows Recently edited, a type list opens wide until a document opens, and the Structure folds into the breadcrumb.
- One toolbar for every Content list in Calm (Search, Filter, Display, the count, Copy link, ⋯), with the view, the search, the filters and the sort in the address.
- The Calm editor header keeps a few controls and one Document panels menu; the ⋯ next to Publish keeps the publishing actions.
- One list header for Tasks, Submissions, Activity, Media, the Trash, the AI runs and the email logs: search, Filter with chips, Display (sort, density, layout, Live, Refresh), a count and **Copy link to this view**; a selection swaps it for the bulk bar.
- Every filter, the search and the sort of those lists are in the address, with the names of the list's API route, so a link opens the same view and an agent asks for it with the same parameters.
- Tasks opens on **All**, every open task in one table; `GET …/tasks` and `list_tasks` search (`q`) and filter by document type, who asked and age; `GET …/ai/runs` and `list_ai_runs` search and sort by cost.
- Peek at a document with `Space` (or the eye button on a row) in the document list, Tasks, a release and the Calendar: its status, main fields and last edit, with Open and Publish, without leaving the list.
- Small changes show at once (a submission's status and assignee, board, page tree and Calendar moves, page renames, webhook switches) and go back with the reason when the server refuses them.
- One Undo for every reversible action: the message's **Undo** button or `⌘Z`.

### Changed
- The Studio names things the way people do: field titles in Tasks and on the organization home, permission labels and plain policy sentences for agent tokens, organization and project names in approval requests.
- A new project reads *Not set up* instead of *Healthy*, the organization home shows one row per document, and Server admin › Users has a Role column.

[Detailed notes for 0.152.0](docs/releases/0.152.0.md)

## [0.151.0] - 2026-12-11

### Added
- The account menu has **My profile**, one click to your name, email and what others see.
- The Next.js example renders all of the demo again: every field of the event, the product page's variants and rating, the *How did we do?* page and a Legal column in the footer.
- The example's byline, AI disclosure, social posts, galleries and labels have a cleaner look in light and dark, at every width.
- The command palette knows the screen: on an open document or selected rows, `⌘K` lists their actions first (Publish, Schedule, Add to release, Copy link, AI actions, Delegate to an agent, the bulk actions), and `→` previews a document.
- One set of keyboard shortcuts across the Studio: `?` shows them all, `⌘J` opens the assistant, `G` then a letter goes to a screen, and `J`, `K`, `X`, `F` and `/` work in lists.

### Fixed
- The editor hides a field group (tab) that has no fields in it.

[Detailed notes for 0.151.0](docs/releases/0.151.0.md)

## [0.150.0] - 2026-12-11

### Added
- The assistant chat shows each tool step as a compact card (reads grouped, input and output on a click), numbered citations, and questions suggested for the screen and your role.
- "Remember this?": the assistant offers to remember a preference, and you save it with a click, for you or (with the right role) for the project or the server; Undo and "Saved from a chat" included.
- Attach images, PDFs and text files to a message, and search your conversations.
- A detail for every AI persona. Click one in the list to see where it is available, its effort, tools and suggested questions, and what shapes its answers: the built-in guidance or your own text, and every instruction limited to it.

### Changed
- The assistant opens as a chat window in the bottom corner instead of a full-height panel; Expand still gives the tall panel.
- The minimized assistant snaps to the bottom-left or bottom-right corner, and the chat opens on that side.
- Creating and editing a persona is a dialog with plain-language help, toolsets as checkboxes, suggested questions as a list, a **How it answers** text and a live preview of the chat.

[Detailed notes for 0.150.0](docs/releases/0.150.0.md)

## [0.149.0] - 2026-12-10

### Added
- AI › Activity is now two pages, **Usage** and **Calls**, in Server admin › AI and in a project's Settings › AI: tiles against the period before, charts by hour, day or week, breakdowns with Show all, and one filter bar in the URL.
- The AI log takes more filters: period presets, provider, agent, cost and latency ranges, metadata search, `not.<dim>` and sorting; `GET …/ai/calls/facets` lists the values to filter by; the MCP tools take the same.
- Personas of the AI assistant. Pick how it answers under the message box (**Answer as: Separe**, Short, Detailed, Technical or your own); the choice is per conversation, and your last choice is your default. A persona never changes what the assistant may do.
- The AI assistant outside projects. **✦ Ask** opens on the project list, organization screens, Account and Server admin, on the server's model, with tools that follow your role: documentation for everyone, organization settings for their administrators, the server's settings for instance admins. Every change waits for your click on Run.

[Detailed notes for 0.149.0](docs/releases/0.149.0.md)

## [0.148.0] - 2026-12-10

### Fixed
- The OpenRouter model list loads fast (the public list, without the key), and a provider that stops answering mid-list is a clear error instead of a server error.

[Detailed notes for 0.148.0](docs/releases/0.148.0.md)

## [0.147.0] - 2026-12-10

### Added
- Evals test the assistant too, with new checks for proposals, calls that wait for a person and citations.
- The assistant offers a Run card only for calls the person may make, and a waiting dry run says so on its card.
- **Move and dock the minimized assistant.** Drag its floating button anywhere, or dock it next to Publish in the editor (on other screens, on the Ask button).
- **Unread replies.** A reply that ends while the chat is not on screen shows a number badge until you open the chat.
- The assistant knows which screen you are on: every message carries the screen, its filters and selection, and the open document; the transcript shows where each question was asked.
- The assistant answers short and matter-of-fact by default: the answer first, no preamble or emoji, longer only when you ask.
- **One command on the host for Docker servers:** the install script installs `/usr/local/bin/separe-server`. `sudo separe-server upgrade [--version vX.Y.Z]` runs the latest release's install script for the install, and every other `sudo separe-server <command>` runs in the container.
- **Roll back an upgrade with one command:** `sudo separe-server upgrade --rollback` (or the script's `--rollback`) restores the backup of the last upgrade with the previous image.
- Server admin › Updates, Health, `GET /v1/instance/updates`, `get_instance_status { part: "updates" }`, `separe-server doctor` and the script's end screen show `sudo separe-server upgrade --version vX.Y.Z`.
- **`npx separe example`** sets up the demo's website (the Next.js example) next to any server with the demo project: it downloads the example of the server's release, creates its tokens, writes `.env.local` and starts it on `localhost:3000`, where Preview shows it.

### Changed
- The seed output and Preview's "the website is not running" message in the demo project show the command.

### Fixed
- The minimized assistant no longer covers the editor's Publish button.
- The assistant no longer says a change waits for your click after only a dry run.
- The assistant opens on the latest message of a conversation.

[Detailed notes for 0.147.0](docs/releases/0.147.0.md)

## [0.146.0] - 2026-12-10

### Added
- **Slow requests at a glance (TES-766):** a **Slow** chip in Analytics › Requests (the project's slow threshold), a **Duration** filter with presets, p50, p95 and max per endpoint sortable by p95, and a click on Overview's latency chart opens that moment's slow requests.
- **Scanner traffic (TES-764):** probes for secret files and 404s of addresses Separe never serves are the `scanner` source, hidden with the Studio by default and kept out of **Errors**; the instance firewall preset **Secret-file probes** blocks them and bans after 3 hits, and any block rule can ban with `ban`.
- **Server admin › Health, redesigned:** the server's state at a glance (healthy, needs attention, has problems), then what needs attention, each with why it matters, the screen that fixes it, its guide and the commands to copy. Passed and skipped checks are collapsed and grouped by area.
- **Every health check has an `area`** and, when it warns or fails, `why`, `screen`, `links`, `call` and `commands`, in `separe-server doctor --json`, `GET /v1/instance/doctor` and MCP `get_instance_status { part: "health" }`.
- **`separe preview-links`**: make, list, extend and revoke preview links from a terminal or a script.
- **Server admin › Updates** names the real install folder of a server installed by the install script (`SEPARE_INSTALL_DIR` in `.env`).
- **The table, board and gallery views show who has a document open**, with the same avatars as the document lists.
- **Carets in rich text inside blocks**: a toggle's content, a column, a text field of a block. A block someone works in shows their avatar on its edge, and fields inside other fields show who is in them.
- **Server admin › Security › Sign-ins**: every sign-in attempt on the server, unknown accounts included, with the address, client, method, result, a chart, top lists, filters in the URL and the address's history.
- **Server admin › Security › Live traffic** (firewall module): firewall decisions, probes of secret paths, refused requests and bans as they happen; block a client from there, from Sign-ins or from Analytics, with a preview of what the block would match.
- Agents: `list_sign_ins`, `list_traffic`, `block_client` and `unblock_client`; on the host, `separe firewall block | unblock | bans`.

### Changed
- **The agent token dialog under Account › Connections chooses projects and permissions like the OAuth consent screen**, with the same layout and wording.

### Fixed
- **The administration stays out of search engines (TES-765):** the Studio, the APIs, MCP and sign-in always answer `X-Robots-Tag: noindex, nofollow` and are disallowed in a `/robots.txt` built from the route groups; public files are `noindex`; images and share cards stay indexable, with a **Hide media from search engines** switch in Server admin › Search engines.
- **The setup wizard says where this server's setup token really is**: the `.env` file, the environment, or the output of `npx`, systemd or Docker. A wrong token gets the same hint.
- **The type builder adds one field per pick and never reuses a name.** A double click on a field kind added it twice, and a new field titled like an existing one took that field's name. The unsaved-change count now matches the save review.

[Detailed notes for 0.146.0](docs/releases/0.146.0.md)

## [0.145.0] - 2026-12-10

### Changed
- **The screen that asks you to connect an app reads as one card.** Each permission says what it allows first, with its scope code after it, and the risky ones say why in words (such as "Makes changes live").
- The issues report reads only the documents that have issues, through an index (it read every document of the dataset: 10 ms at 50,000 documents, even with no issue).
- A database view with rollups finds each row's related documents once per dataset version, for its filter, order and columns, and later pages and requests reuse them.
- A published sitemap file is kept as its encoded bytes, as custom feeds are, instead of being encoded on every request.
- A write no longer makes the next read build the dataset's views and query indexes again: they follow the documents the write changed (a lookup by slug right after a publish at 50,000 documents: under 0.2 ms instead of about 11 ms).

### Fixed
- The field list of the type builder and of **Add document type** shows every title and API name whole: the title on the first line, the name under it, the kind as an icon and a short word.
- **A new field order alone saves.** Moving fields in the type builder (or `separe schema deploy`, `upsert_type`) no longer answers "No changes".
- The type builder shows long field kinds and field titles whole, and offers only the options a field kind has.

### Plugins
- **AI visibility** (`geo`) 2.14.1 → 2.15.0 ([changelog](https://github.com/separecms/separe/blob/v0.145.0/plugins/geo/CHANGELOG.md))

[Detailed notes for 0.145.0](docs/releases/0.145.0.md)

## [0.144.0] - 2026-12-09

### Added
- Preview links: share a draft or a content release with someone without an account, on a read-only page of the CMS, with an expiry, a label and a QR code.
- Settings › Preview links lists every link with its status and opens, where links are revoked, extended and copied again, with the default and longest expiry.
- The MCP tools `create_preview_link`, `list_preview_links`, `update_preview_link` and `revoke_preview_links`, and the permission `preview:share`.
- **Projects menu in the top bar.** On organization pages, **Projects** opens a list: All projects and each project of the organization, with search when there are many.

### Changed
- **Your role is in the account menu.** The menu shows your role on the current page: in the project, in the organization, and Server admin.
- **Leave organization is in a Danger zone.** It sits at the bottom of the organization's General settings; the sidebar starts with the way back and the organization's name.
- On SQLite, the search index merges its text segments after a run of 32 small writes or a pause of half a second, instead of after every write (about 15 % less CPU per created draft).
- A publish builds the dataset's public view for webhooks only when a hook reads through a reference (about 20 % less CPU per publish at 50,000 documents).
- Image sizes made ahead start after a pause in writes (two seconds, at most 30), so a run of publishes is not slowed by them.

### Fixed
- The images and links of the `@separecms/server` page on npm work.
- The SEO analysis counts a generated share card, table views show referenced titles, and automation notes name the automation.
- An MCP tool the credential may not use answers `tool_not_granted` with what to grant, not `unknown_tool`.
- Clearer copy in roles, glossary issues, the transfer preview, the CSV import and the install script.

### Plugins
- **Share images** (`og`) 2.14.0 → 2.14.1 ([changelog](https://github.com/separecms/separe/blob/v0.144.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.27.2 → 3.27.3 ([changelog](https://github.com/separecms/separe/blob/v0.144.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.144.0](docs/releases/0.144.0.md)

## [0.143.0] - 2026-12-09

### Added
- **Public beta.** Separe is public: the source on GitHub, the packages `separe`, `@separecms/server` and `create-separe` on npm, and the docs at separe.dev.

### Changed
- **Breaking changes are labelled.** From this release on, a change that needs something from you is listed under **Breaking** in the changelog, and its release page starts with **Upgrade notes**.
- **Update highlights name breaking changes first.** Server admin › Updates and `separe-server upgrade` list them before the security entries.

[Detailed notes for 0.143.0](docs/releases/0.143.0.md)

## [0.142.1] - 2026-12-08

### Fixed
- A second install on one machine gets its own image names, so a rebuild or `--purge` of one never takes the other's images.

[Detailed notes for 0.142.1](docs/releases/0.142.1.md)

## [0.142.0] - 2026-12-08

### Added
- A warning for imported dates without a time zone, and clearer answers when adding an owner or the instance admin as a member.

### Changed
- Slugs keep the letters of every script (Cyrillic, Greek, CJK, Arabic …); Latin diacritics still become ASCII.

### Fixed
- MCP clients built on the official MCP SDK connect with OAuth again: the `401` challenge offered a scope that registration refused.
- Undoing a promotion puts the target's redirects back, and the Studio's promote preview shows the redirects and the drafts left behind.

[Detailed notes for 0.142.0](docs/releases/0.142.0.md)

## [0.141.0] - 2026-12-08

### Added
- The install script backs up before every upgrade that changes the running version, also after a rollback, and its end screen names the backup, the previous image and `doctor`.
- Every install on a machine has its own log, result file and backups; a server restored from another server's archive no longer counts it as its own last backup.
- `doctor` is right in a Docker install on a computer, migrations read "Up to date: the baseline of <version>", and the Docker image no longer prints a Fontconfig error.
- Promote carries the managed redirects, a redirect from `/?p=123` matches only that query, and slugs take letters of any script.
- Markdown code and tables become blocks, and what stays text is reported as a `markdown_flattened` warning.
- A term import that writes nothing answers `422 terms_import_failed`, and a frozen dataset `409 dataset_frozen`.

### Changed
- `/mcp?toolsets=` with a name that is not a toolset is refused (`400 unknown_toolset`).
- A project or private dataset you cannot see answers like an unknown one, and refused requests from other organizations are anonymous in the project's activity log.
- Account details of members are for project admins, and only the instance admin changes an organization's slug.
- Clearer refusals: valid tokens on instance routes get 403, quota errors say what would pass the quota and what frees it.
- The editor speaks to editors: a preview that cannot load says the website is not running, a planned release says it is not scheduled yet, required markers match what blocks publishing, and History hides developer details.
- Fewer surprises while editing: jumping to a field no longer clips the editor header, a document outside the selected release opens as its draft, and Publish no longer flickers while you type.
- The document menu is the ⋯ button with labelled groups, and dates follow the browser's day order and clock.

### Fixed
- **First run.** The config loads in a `"type": "commonjs"` package, both CLIs read `.env.local` then `.env`, Connect your website explains `{path}`, and two servers on `localhost` keep their own sign-ins.
- **Agents.** No silent empty answers: an unknown toolset, an unknown id in `validate_documents` and an empty `publish` say so. One 401 shape on `/mcp`, a No browser path in the agent quickstart, and a schema dry run while the code owns the schema.

### Plugins
- **AI Assets** (`ai-assets`) 2.7.0 → 2.7.1 ([changelog](https://github.com/separecms/separe/blob/v0.141.0/plugins/ai-assets/CHANGELOG.md))
- **AI visibility** (`geo`) 2.14.0 → 2.14.1 ([changelog](https://github.com/separecms/separe/blob/v0.141.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.27.1 → 3.27.2 ([changelog](https://github.com/separecms/separe/blob/v0.141.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.141.0](docs/releases/0.141.0.md)

## [0.140.0] - 2026-12-08

### Changed
- Repeated blocks inside the server, the Studio and the Share images plugin now have one copy each; behaviour is unchanged.
- The database migrations up to 0.139 are folded into one baseline. A server of any release since 0.84 upgrades as before and keeps its data.

### Fixed
- The Studio's dependencies are updated to clear the open security advisories (DOMPurify among them).

### Plugins
- **Share images** (`og`) 2.13.1 → 2.14.0 ([changelog](https://github.com/separecms/separe/blob/v0.140.0/plugins/og/CHANGELOG.md))

[Detailed notes for 0.140.0](docs/releases/0.140.0.md)

## [0.139.0] - 2026-12-08

### Added
- The install script runs on your own computer too: `curl -fsSL https://separe.dev/install.sh | bash` starts Separe on `http://localhost:4400` with the Docker you have, on macOS, Windows with WSL 2 and Linux.
- Server installs work on any Linux with Docker Engine 28 or newer, and a short wizard asks where Separe runs, the port or domain, and the storage.

### Changed
- An MCP tool call no longer counts the dataset's documents first: `create_document` is three to five times faster in a large dataset.
- The benchmarks are measured again, on a workstation and a 4-core server, with a clearer Performance table in the README.

### Plugins
- **Share images** (`og`) 2.13.0 → 2.13.1 ([changelog](https://github.com/separecms/separe/blob/v0.139.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.27.0 → 3.27.1 ([changelog](https://github.com/separecms/separe/blob/v0.139.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.139.0](docs/releases/0.139.0.md)

## [0.138.0] - 2026-12-07

### Added
- The repository has issue forms, a pull request template, a support page and a code of conduct, and names one contact address
- Backups: the snapshot list says what each snapshot holds, who made it, its full size and what it added; the server's own snapshots are quieter and can be filtered out
- Each snapshot has its own page (Settings › Data › Backups › a snapshot) with its contents, sizes, facts, actions and activity; agents read the same with the new MCP tool `get_snapshot`

### Changed
- Source comments, test names and the contributing guide no longer carry notes about who decided what and when
- The maintainers' todo list and notes live in a private repository; the repository no longer carries `TODO.md` or `internal/`

### Plugins
- **Share images** (`og`) 2.12.0 → 2.13.0 ([changelog](https://github.com/separecms/separe/blob/v0.138.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.26.0 → 3.27.0 ([changelog](https://github.com/separecms/separe/blob/v0.138.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.138.0](docs/releases/0.138.0.md)

## [0.137.1] - 2026-12-07

### Fixed
- The Next.js example deploys the demo's Structure with its schema; the bench's write scenarios send the current action names
- `call_api` and `describe_api` suggest the right routes for a wrong path in a project whose id has no digit

[Detailed notes for 0.137.1](docs/releases/0.137.1.md)

## [0.137.0] - 2026-12-07

### Added
- The server says how much heap its datasets need, at start and in `separe-server doctor` (`memory`), with the `NODE_OPTIONS` to set before it runs out

### Changed
- A GROQ query is not refused because it was the one that built an index: `match` answers over 500,000 news articles instead of `422 query_too_expensive`.
- A `match` that the word index answers is not checked again on each document: a common word over 200,000 articles takes 35 ms instead of 985 ms.

### Fixed
- A restore of a large dataset into a new dataset fits in Node's default heap: 200,000 news articles in 39 s and 4.0 GB, where it needed an 8 GB heap (and failed on Postgres)

[Detailed notes for 0.137.0](docs/releases/0.137.0.md)

## [0.136.0] - 2026-12-07

### Changed
- Publishing with URLs on costs the documents it touches, not the dataset: 12–17 ms instead of 3–5 s at 200,000 routed articles
- Snapshots, exports, snapshot downloads, imports and restores work at any dataset size: they read and write each dataset line by line, never as one string.

[Detailed notes for 0.136.0](docs/releases/0.136.0.md)

## [0.135.0] - 2026-12-07

### Added
- Link a project token to a custom AI agent in the Studio, when you create the token or edit it.
- A delegation tree sends one email from its top-level run, and names the delegated run that blocked it.
- Deleting a person anonymizes their AI log rows, and the trace export sends each call once with several server processes.
- The project dashboard can be defined in code: `defineDashboard` from `separe/dashboard` in `separe.config.ts`, deployed with `separe schema deploy` and its diff.
- A dashboard deployed from code is read-only in the Studio (Managed in code); an admin hands it to live editing with Edit in the Studio, `separe schema owner live --dashboard` or `PUT …/owner`.
- Rich text: columns, block equations, buttons, breadcrumbs and toggle headings, in the Studio, the SDK renderers and Markdown
- Pasting a web page or a document with images adds each image as an image block where it stood

### Fixed
- Install script: six checks no longer depend on a race between `grep -q` and the command piped into it

### Plugins
- **AI Assets** (`ai-assets`) 2.6.0 → 2.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.135.0/plugins/ai-assets/CHANGELOG.md))
- **AI visibility** (`geo`) 2.13.0 → 2.14.0 ([changelog](https://github.com/separecms/separe/blob/v0.135.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.11.0 → 2.12.0 ([changelog](https://github.com/separecms/separe/blob/v0.135.0/plugins/og/CHANGELOG.md))

[Detailed notes for 0.135.0](docs/releases/0.135.0.md)

## [0.134.0] - 2026-12-07

### Added
- MCP `2026-07-28`: `subscriptions/listen` streams real change notifications (tool, prompt and resource lists, documents, the schema)
- MCP `2026-07-28`: own error codes outside the JSON-RPC reserved range; OAuth client registration accepts `application_type`

[Detailed notes for 0.134.0](docs/releases/0.134.0.md)

## [0.133.2] - 2026-12-07

### Changed
- Email: the connection check shows the sender as proven when the email log has an email the provider accepted from the From domain.

[Detailed notes for 0.133.2](docs/releases/0.133.2.md)

## [0.133.1] - 2026-12-07

### Changed
- Studio: the assistant panel opens under the top bar, long dialogs keep their buttons in view, and the editor header stays on one row next to a page tree.
- Studio: Revert is offered only for an agent run that wrote something; Analytics no longer warns about its own default filter.

[Detailed notes for 0.133.1](docs/releases/0.133.1.md)

## [0.133.0] - 2026-12-07

### Changed
- Studio: one Danger zone on Settings › General, the draft preview secret masked, schedules in words, pages above documents in ⌘K, sentence-case sidebar groups.
- Studio on a phone: the document title keeps its room in the editor header, the language table and the Trash item's actions fit the screen.
- Studio: outlined single-choice filters are joined segments everywhere; Add view lists each layout once.

[Detailed notes for 0.133.0](docs/releases/0.133.0.md)

## [0.132.3] - 2026-12-06

### Changed
- Dashboard: a View widget and the plugin widgets have one title row with their link, like every other card.

### Fixed
- Editor: the save indicator no longer says "Saved" while the text editor still holds the last second of typing; a save and Publish wait for it, and closing the tab warns.
- Studio: Settings pages keep their width when a scrollbar appears, and a long role name no longer cuts member names on a phone.

### Plugins
- **AI visibility** (`geo`) 2.12.0 → 2.13.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.3/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.10.0 → 2.11.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.3/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.25.0 → 3.26.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.3/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.13.0 → 2.14.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.3/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.132.3](docs/releases/0.132.3.md)

## [0.132.2] - 2026-12-06

### Fixed
- Studio: the project top bar no longer overlaps between 1024 and 1280 px, and long dialogs keep their buttons in view.

[Detailed notes for 0.132.2](docs/releases/0.132.2.md)

## [0.132.1] - 2026-12-06

### Changed
- Visual review of the project dashboard, calendar, activity, query and data screens: even dashboard rows, the editor's toolbar on phones, a busy calendar day that scrolls.
- CSV import errors name the field; a diff's zero counts are muted.

### Fixed
- Studio content screens: a clear button in the document list and page tree searches, the Publish button keeps to the right in a narrow editor footer, and tidier History, Trash and field inputs.
- Studio polish for pages and databases: the slash menu stays inside the window, page properties keep their names beside the values on phones, and an empty table says so above its new row.
- Notes and discussions match their neighbours: headers without icons, sentence-case side panel labels, a left-aligned notebook picker and category counts that say what they count.
- Studio visual review of media, the media chooser, taxonomies, languages and URLs, sites, translations and Presentation: tidier toolbars on phones, aligned lists and clearer states.
- Studio: visual review of Schema, automations, submissions and project email: steadier Add document type wizard, clearer labels, less duplication.
- AI screens are tidier: the run list keeps delegated runs under their parent, AI Activity uses one period for the whole page, and agent forms line up.
- Analytics, the firewall, backups and Help fix small layout faults: wrapped size cells, a false filter note, chip order, warning colour and cut-off sidebar titles.
- Project settings save the same way on every page: the Save row under the form, right-aligned, with Reset and the unsaved-changes guard.
- The dataset page goes back to the list like every other detail page; Connections and the AI assist line fit tablets and phones.
- Server admin and organization pages line up better: Sessions keeps its defaults beside Save, AI › Providers uses the full page width, and Usage no longer draws empty bars.
- Studio: a visual review of every screen at 1280, 768 and 375 px fixed about a hundred layout, wording and consistency issues.

[Detailed notes for 0.132.1](docs/releases/0.132.1.md)

## [0.132.0] - 2026-12-04

### Added
- AI agents delegate: a custom agent's run hands a bounded task to another custom agent with `delegate_to_agent` and reads its report; the delegated run never has more access than the run above it, and spends a slice of its budget.
- Organization agent templates: an organization defines custom agents once and its projects copy them; a template can lock the copies' instructions.
- Workflow recipes: install a researcher, a writer and a reviewer with an automation that runs them in turn, or an editor in chief that delegates to them.
- A project admin can arrange the project dashboard in the Studio. It has sections, widgets with widths on a 12-column grid, their settings and their own headings. Reset to default brings back the built-in dashboard.
- New dashboard widgets: View shows a shared saved view in its layout, Query shows a saved view as a number, a list, a table or a chart, and Text shows a note in Markdown. Quick links is a widget with its own links.
- Agents read and write the definition with `GET`/`PUT`/`PATCH`/`DELETE /v1/dashboards/project/<id>/definition` (dry runs, activity records) and list the widgets with `…/catalog`. The MCP tool `update_settings` with `section: "dashboard"` does the same.
- `separe-server seed --organization "<name>" --refresh` brings a seeded Demo site to the current demo content, with a dry run; accounts and members are never touched.
- Instance admins change many accounts at once (`PATCH /v1/instance/users`) and invite many addresses with a dry run; the last agent tools take the common argument names and paging.
- Notion-style pages get a Paste Markdown button; member names are no longer cut in Settings › Members on a phone.

### Changed
- The calendar's entry card is clearer: the status colour and icon, the day with how far it is from today, the time, and one main action.
- Docs: the plugin API, schema, CLI and SDK references and the Access control, Content modeling, Automations and Server AI guides are split into a page per topic.
- Docs: each old address keeps the overview, or an index that names every command, key, field type, extension point and export with its page.
- The MCP server speaks protocol 2026-07-28: no handshake, `server/discover`, a `resultType` and cache hints on results, the request headers, the Tasks extension for `start_ai_run`.
- Clients on 2025-11-25, 2025-06-18 and 2025-03-26 work as before.

### Plugins
- **AI visibility** (`geo`) 2.11.0 → 2.12.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.9.0 → 2.10.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.24.0 → 3.25.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.12.0 → 2.13.0 ([changelog](https://github.com/separecms/separe/blob/v0.132.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.132.0](docs/releases/0.132.0.md)

## [0.131.0] - 2026-12-04

### Changed
- Docs: the longest guides are split into a page per topic, with the overview kept at the old address.
- Docs: Automations and Server AI move to the guides, one Approvals page covers agent policies, agent runs and automation steps, and projects have their own guide.
- Help, `read_docs` and `/v1/docs/page` follow `docs/redirects.json` and serve a moved page for its old path.

### Plugins
- **SEO** (`seo`) 3.23.0 → 3.24.0 ([changelog](https://github.com/separecms/separe/blob/v0.131.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.131.0](docs/releases/0.131.0.md)

## [0.130.0] - 2026-12-04

### Changed
- One rule for writes: `PATCH` changes the fields you send (`null` puts one back to its default), `PUT` replaces the whole resource, and no route has both.
- `POST /v1/projects/:id/datasets { name, visibility? }` creates a dataset.
- MCP tools use one vocabulary of argument names: `lang` for a language, `pageId` for a page document, `from`/`to` for date ranges only.
- One retention resource: `GET /v1/projects/:id/retention` also answers revision history's settings and last clean-up; `POST …/history/prune` deletes old revisions.

### Plugins
- **SEO** (`seo`) 3.22.0 → 3.23.0 ([changelog](https://github.com/separecms/separe/blob/v0.130.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.130.0](docs/releases/0.130.0.md)

## [0.129.0] - 2026-12-04

### Added
- Names in parts, as in WordPress: first, middle and last name, nickname and the display choice; the account's name is the chosen combination (Account › Profile, Server admin › Users, a member's Quick edit, the API).
- Settings › Members: the role is a label; **⋯ › Change role…** (and the member's page) opens a dialog with each role's description.
- Settings › Members: a **Profile** column and filter (public or private on the websites), also in the API, `list_members` and the export.

[Detailed notes for 0.129.0](docs/releases/0.129.0.md)

## [0.128.0] - 2026-12-04

### Added
- Activity: the Who filter lists the people agents acted for, people first, with how many events agents made for them (Studio, API facets, MCP `list_activity { facets }`).
- Activity: every action type has its own plain sentence ("Deleted the webhook “Deploy”", "Removed eva@example.com from the project").
- Activity: one row per request (the Studio's events list) counts its total in 0.3 s instead of 2 to 10 s at 1,000,000 events.
- `call_api` reaches every `/v1/instance/…` route for an instance admin's agent credential, with the same checks, confirm, dry runs, approvals and audit as the Studio.
- `describe_api` lists the project's saved views, dashboards and plugin routes, and marks live streams `callable: false`; `call_api` refuses them at once (`stream_not_supported`).
- 32 MCP tools that only wrapped one route are gone: an instance admin's full list is 255 tools (was 287).
- A member's page: click a row in **Settings › Members** for the person's profile, contact details and account facts, with quick edits and the picture in place.
- **Export** the members (all, one role, or the selected ones) as CSV or JSON, with the profile fields you may see.
- One locked slug field everywhere in the Studio: **Edit** asks first, then Generate, Cancel and a free suggestion when the slug is taken.

### Fixed
- A held agent call in a project emails the people who may decide it; stored keys that are no field names stay editable in strict writes.
- The installer stops an image build that takes longer than `--build-timeout` (30 minutes by default) and says how to retry.
- Accurate descriptions and hints (`SEPARE_RUN_AS`, `SEPARE_GEOIP_DB`, `admin.tokens`, `origin_not_allowed`); the Postgres change trigger is `separe_changes`.
- The demo seed is quiet: it sends no email and leaves no notifications for accounts that existed before.

[Detailed notes for 0.128.0](docs/releases/0.128.0.md)

## [0.127.2] - 2026-12-04

### Fixed
- Emails to example and test addresses (`example.com`, `.test`) are not handed to a real provider: a demo on a real server does not read "Emails are failing".

[Detailed notes for 0.127.2](docs/releases/0.127.2.md)

## [0.127.1] - 2026-12-03

### Fixed
- Menus are as wide as their items: no wrapped labels under a narrow button.
- `seed --organization <name>` is applied (it seeded the plain demo).

[Detailed notes for 0.127.1](docs/releases/0.127.1.md)

## [0.127.0] - 2026-12-03

### Added
- `separe-server seed --organization <name>`: the demo in a new organization, next to real projects.

[Detailed notes for 0.127.0](docs/releases/0.127.0.md)

## [0.126.0] - 2026-12-03

### Changed
- Notion-style pages format text from a card under the selection; the fixed toolbar is gone.
- Notes and Discussions: clearer filter rows.

[Detailed notes for 0.126.0](docs/releases/0.126.0.md)

## [0.125.0] - 2026-12-03

### Added
- Boards: reorder the columns by dragging, wider columns in the colour of their option.
- Rich text gets Notion's basic blocks: to-do lists, dividers, callouts, toggles, a table of contents, audio and file blocks, with Markdown forms for agents.
- A block handle (+ and a grip) moves, duplicates and turns blocks into others; the slash menu follows Notion's order with Page and Link to page.
- Image, gallery, video, audio and file blocks start with a media chooser (upload, library, link); a cancelled choice adds nothing.

[Detailed notes for 0.125.0](docs/releases/0.125.0.md)

## [0.124.0] - 2026-12-03

### Added
- Paste an image or a file from the clipboard into rich text; videos and other files become blocks too.
- A Notion-style page lists its media under the text.

### Changed
- Notion-style pages are wider, and the Studio no longer shows a second scrollbar on long screens.

[Detailed notes for 0.124.0](docs/releases/0.124.0.md)

## [0.123.0] - 2026-12-03

### Added
- One axis of toolsets: every MCP tool is in exactly one toolset (`content`, `pages`, `data`, `releases`, `media`, `schema`, `i18n`, `collaboration`, `forms`, `automations`, `email`, `analytics`, `ai`, `admin`, `instance`, `organizations` or a plugin's name), with a title, and each one loads on its own in the assistant and in a custom agent.
- A name that is not a toolset is never silent: the server instructions and `get_project_context` report it with the closest toolset, and a custom agent with one is refused (`422 unknown_toolset`).
- Connect an agent offers the toolsets for the MCP URL; the agent editor picks them by title, marks names that are not toolsets and warns when an agent's toolsets add more tools than a run is offered.

### Security
- An agent connection keeps its limits above the project: no server access when it is limited to some projects, and its dataset and type scopes hold in organization reads.

### Plugins
- **AI visibility** (`geo`) 2.10.0 → 2.11.0 ([changelog](https://github.com/separecms/separe/blob/v0.123.0/plugins/geo/CHANGELOG.md))

[Detailed notes for 0.123.0](docs/releases/0.123.0.md)

## [0.122.2] - 2026-12-03

### Fixed
- A schema deploy that changes only `ai`, `translationSync` or `profile` on a type is saved, `doctor --only geoip` works, and hints name routes and Studio paths that exist.

[Detailed notes for 0.122.2](docs/releases/0.122.2.md)

## [0.122.1] - 2026-12-03

### Changed
- The documentation was reviewed page by page against the code of 0.122: several hundred corrections, and code blocks that are wrapped, labelled and runnable.

[Detailed notes for 0.122.1](docs/releases/0.122.1.md)

## [0.122.0] - 2026-12-03

### Added
- The Studio assistant and custom agents get `call_api`: every read, and writes only in the policy groups of their toolsets (`403 route_not_in_toolsets` names the toolset to add). The glossary, type headers, alert acknowledgements and other routes without a tool are in their reach again.
- MCP: the core tool `call_tool { name, arguments }` runs any tool you may use by its name, for clients that call only listed tools. `describe: true` gives its inputSchema.
- Approvals outside projects: an agent's held call that acts on no project waits in Organization settings › Approvals or Server admin › Approvals, with an email to the people who decide it (TES-694).
- "Ask me before admin changes" is offered on the consent screen also when the server has no project yet.
- **News and shop structured data.** The SEO plugin's presets `NewsArticle`, `LiveBlogPosting` and `ProductGroup` (variants, ratings and reviews), paywalled-content markup, and checks for each in `seo_audit`.
- **Google News sitemap** per site and language (the articles of the last two days), listed in robots.txt and checked by `seo_sitemap_check`.

### Changed
- A strict write by an agent refuses a field the schema does not have (`422 field_not_in_schema`, with the nearest field name), so a mistyped field name never stays in a document.

### Security
- An agent connection limited to some projects of an organization reads only those projects' data in the organization (activity, overview, members, usage), and organization-wide settings and changes answer `403 limited_to_projects`.

### Plugins
- **SEO** (`seo`) 3.21.0 → 3.22.0 ([changelog](https://github.com/separecms/separe/blob/v0.122.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.122.0](docs/releases/0.122.0.md)

## [0.121.0] - 2026-12-02

### Added
- GROQ-lite has `path()` (`*[_id in path("drafts.**")]`), and an edit that sets the values a document already holds writes nothing.
- MCP documents: `get_document` answers one version by default and a page as text (`format: "text"`), `get_document_urls { preview }`, the visibility action, saved views as the `views` toolset; `read_page`, `get_preview_urls`, `set_document_visibility`, `create_synced_block` and `set_database_header` are gone.
- One dry-run rule for imports (`dryRun: true` previews, the import needs `confirm: true`); CSV imports go through `POST …/data/upsert`.
- **Agents for a person.** Events of a personal access token or an OAuth connection name the person it acted for, in the list, on the page, in filters and exports.

### Changed
- **The MCP server instructions carry a short content model** (clients keep 4,096 characters); `get_schema` has every type with its fields, also on large schemas.
- **Fewer media tools, one way each.** `update_assets` edits one asset or many, `replace_asset` also restores a version or edits an image, `update_asset_folder` changes folders; the bulk update moves and tags files.
- Small answers by default: `get_project_context` is a start (a third of its size), `get_settings`, `get_instance_status`, `get_dataset`, the plugin catalog and `describe_api` summarize and give the rest on request, the server instructions fit the 4,096 characters Claude Code keeps, and answers are compact JSON.
- One tool per job: `list_activity`, `get_organization`, `get_server_backups`, `get_instance_status` and `update_dataset` each replace several tools, the member and role tools serve the project and its organization (`scope`), and project custom roles and CORS origins have tools.
- Every list names who wrote something, an agent credential without admin no longer reads an organization's activity log, and a module whose required module is off is off.
- Automations over MCP: fewer tools (validation is `upsert_automation` with `dryRun: true`; deleting, secrets and alert acknowledgements go through `call_api`), smaller answers, and `call_api` judges automation and submission routes in the same policy groups as their tools.
- Forms: `update_form` and `PATCH …/forms/:type` change fields one way, with the whole `fields` list; `get_form` lists each setting once.
- Errors of forms, submissions, automations, email, webhooks and tasks say what to do next.
- One path per thing: `PATCH …/automations/:id { enabled }` switches an automation, email settings are at `…/email` at every level, and lists of tasks and email answer short by default.
- **AI, analytics and search tools take an id or a flag instead of a twin.** One instruction, agent, run, call, query or request is the list tool with an id; the knowledge search is `search_documents { knowledge: true }`; the facets and the endpoint table are `query_analytics { groupBy }` (14 fewer MCP tools).
- **Small answers by default:** the analytics overview, a query in depth and the prompt preview answer a summary (`detail` or `text` for the rest), and the calendar, comments, discussions, notes, conversations and the request log answer pages of 20 (the calendar 50).
- Fewer, clearer plugin tools: `seo_audit` audits a document or the whole site, `geo_llms_txt` reads the llms.txt, its configuration or a section test, and `geo_page` returns a page as Markdown or JSON-LD (SEO 7 → 5 tools, AI visibility 11 → 7).
- `get_project_context` lists each tool once in `toolsets.available`, under its named toolset (releases, media, knowledge, a plugin) or its policy group.
- Plugin options have one write path, the settings pages (`update_plugin_settings`); `PUT /v1/projects/:pid/plugins/:name { options }` is gone and plugins can check options on every write (`checkOptions`).
- **A clearer Activity.** An event's page reads top to bottom: what happened in plain words, the error's message and what to do, the facts grouped once, the JSON with Copy and Export.
- The list shows one row per request (the others folded under it) and human sentences: the route a `call_api` called, the message of a failure, field names from the schema.

### Removed
- Sixteen MCP tools that only forwarded to one route or repeated another tool; redirects have one write tool, `update_redirects`.

### Fixed
- The MCP redirect tools now refuse a frozen dataset, and a tool of a module that is off answers `404 module_disabled` instead of "unknown tool".
- A dry-run `DELETE` of a private file deleted it, and signed links of discussion attachments in Other files answered `404`.
- A small site on Postgres no longer answers `indexing` after a schema change; the instance and organization levels of the AI tools work for an instance admin's token; a tool of a module that is off says so.

### Plugins
- **AI Assets** (`ai-assets`) 2.5.0 → 2.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.121.0/plugins/ai-assets/CHANGELOG.md))
- **AI visibility** (`geo`) 2.9.0 → 2.10.0 ([changelog](https://github.com/separecms/separe/blob/v0.121.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.8.1 → 2.9.0 ([changelog](https://github.com/separecms/separe/blob/v0.121.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.20.0 → 3.21.0 ([changelog](https://github.com/separecms/separe/blob/v0.121.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.11.0 → 2.12.0 ([changelog](https://github.com/separecms/separe/blob/v0.121.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.121.0](docs/releases/0.121.0.md)

## [0.120.1] - 2026-12-02

### Changed
- MCP: a dry run of a document write leaves the documents out (`returnDocuments: true` on the tools that write content returns them); history rows say whether they are about the draft or the published version.
- A restore, import or field rename run with the server CLI validates with the server's plugins, so the issues report no longer lists "unknown type" for plugin types.
- An agent that restores a revision a person wrote does not mark the document as AI content.

[Detailed notes for 0.120.1](docs/releases/0.120.1.md)

## [0.120.0] - 2026-12-02

### Added
- Client details, an optional module (off by default): browser, system, device type, country and a truncated or hashed IP address of form submissions, activity entries, sessions and token use, with the screen size a website sends. The full IP address is never stored; the server caps the IP mode and the retention, organizations and projects choose within.
- The new sign-in notice goes out for a new device only, account emails drop the raw User-Agent row, and the deployment guide shows how to add a free country database (DB-IP Lite) for locations.

[Detailed notes for 0.120.0](docs/releases/0.120.0.md)

## [0.119.0] - 2026-12-02

### Added
- "Ask before admin changes" holds changes only: an agent reads instance, organization and admin data without waiting for a person.
- The `separe` CLI writes content: `separe documents create|patch|publish|unpublish|delete` from a JSON or NDJSON file or standard input, with `--dry-run` and `--json`, and `separe media upload <file…>`, which prints the asset ids.
- Image URLs without `fit` enlarge a small image again, as on Sanity (`fit=clip`); `fit=max` refuses. The loader, `srcset()` and the sizes made ahead still stop at the image's width.
- Private image thumbnails (form uploads, comment attachments, private document files) never answer `503` under load: identical requests share a transform, AVIF becomes WebP, and a late size is the stored file, never cached.
- Sizes made ahead survive a restart, cover the qualities and cropped shapes a site declares (`settings.media.warm.qualities`, `aspectRatios`), and `separe seed` leaves the demo's images warm.

### Changed
- Server backups of an S3 bucket on the same server (the install script's `--with storage`) put a full copy of the media in the archive by default, and the Backups page, `get_server_backups` and `separe doctor` warn while the media have no copy off the server.

[Detailed notes for 0.119.0](docs/releases/0.119.0.md)

## [0.118.0] - 2026-12-02

### Added
- Image sizes are made before the first visitor: on upload and publish, the server makes the sizes websites ask for (the width ladder as AVIF and WebP) in the background, behind visitors. `separe media warm`, MCP `warm_images` and `POST /p/:projectId/v1/assets/:dataset/warm` warm a document, images or a whole dataset on demand.
- A new AVIF size is answered with its WebP at once while the AVIF is made in the background, and the pool grows for a short burst: a page asking for 45 new sizes loads about 4 times faster, and a warmed page answers from the cache.
- One width ladder (`IMAGE_WIDTHS` in `separe/image`, next/image's default widths): `separeImageLoader` and the new `builder.srcset()` ask for these widths only, never wider than the image.

[Detailed notes for 0.118.0](docs/releases/0.118.0.md)

## [0.117.1] - 2026-12-02

### Fixed
- A running server sees content written by another process (the CLI in local mode, a second server) at once, on SQLite and Postgres: it reloads the datasets they changed, and a write built from a version they replaced is refused instead of overwriting it.
- Local `backup restore`, `dataset import`, `dataset promote`, `migration run` and `migration rename-field` run next to the server again, for example with `docker compose exec separe separe-server …`.

[Detailed notes for 0.117.1](docs/releases/0.117.1.md)

## [0.117.0] - 2026-12-02

### Added
- Local `backup restore`, `dataset import`, `dataset promote` and `migration run` refuse while a server runs on the same database (`server_running`): the server kept serving the content they replaced.
- A publish names the fields where the live version changes (`published` in the result), so a dry run shows edits by others in the draft.
- Fixes found while wiring a Next.js static export: `og:locale` with a territory, a `cache` option of the SEO and GEO helpers, hints that name the HTTP route, and the Structure count of `schema diff`.

### Fixed
- A page with many new image sizes no longer shows broken images on a small server. A size that is not ready in 20 seconds is answered with the stored file (`Cache-Control: no-store`) instead of `503 overloaded`, and the size is still made for the next visitor.
- New image sizes are about 8 times faster: AVIF is encoded at a lower effort. Requests for the same size share one transform, and the pool has at least 2 slots.
- Without `fit`, image URLs never enlarge a small image (`?w=2000` of a 1000 px image gives 1000 px).

### Plugins
- **AI visibility** (`geo`) 2.8.0 → 2.9.0 ([changelog](https://github.com/separecms/separe/blob/v0.117.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.19.0 → 3.20.0 ([changelog](https://github.com/separecms/separe/blob/v0.117.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.117.0](docs/releases/0.117.0.md)

## [0.116.1] - 2026-12-02

### Fixed
- `separe-server api` without `--url` reaches plugin routes and accepts documents with plugin field types (TES-703)
- After a server restore, the restored archive counts as a successful backup. `doctor` and the Backups page no longer report "The last server backup failed: Interrupted".
- Docs: a step-by-step restore on a new Docker server, with the archive mounted into the container.

[Detailed notes for 0.116.1](docs/releases/0.116.1.md)

## [0.116.0] - 2026-12-01

### Added
- The client retries reads that failed on the way: a dropped connection or a 502, 503 or 504 no longer fails a page or a website build (TES-704).

### Plugins
- **AI visibility** (`geo`) 2.7.0 → 2.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.116.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.18.0 → 3.19.0 ([changelog](https://github.com/separecms/separe/blob/v0.116.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.116.0](docs/releases/0.116.0.md)

## [0.115.0] - 2026-12-01

### Added
- `separe-server project create` and `project list`: make the first project from the server's command line, locally or with `--url` and an organization token.
- A token without the grant of a private form type gets `403 private_type_not_granted` with the fix, instead of a misleading `404`; a `developer` token reads the form's definition.
- After `create_project`, the result tells the agent to call `tools/list` again to load the project tools.
- **The homepage is always in the sitemap.** A language root without a front page document is listed, once, with `hreflang`; the SEO plugin adds the plain paths of its app routes (`seoSite.pages[]`).
- **Llms.txt and titles read the SEO site defaults.** GEO's H1 and summary fall back to the SEO site name and description, and a colon separator reads "About: Acme".
- **CLI errors show their details.** A `422 validation_failed` lists each issue (`seo.kind: … (not_in_list) · Allowed: organization, person`); `separe api --json` prints the whole error.

### Changed
- Studio: Media's folders are a full-height pane next to the app navigation, built like the Content pane (collapse, resize, the same width).

### Plugins
- **AI visibility** (`geo`) 2.6.0 → 2.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.115.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.17.0 → 3.18.0 ([changelog](https://github.com/separecms/separe/blob/v0.115.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.115.0](docs/releases/0.115.0.md)

## [0.114.0] - 2026-12-01

### Added
- Tasks › Requests says what a held agent call would do: the call in one line, how strong it is, what happens on approval and its arguments as labelled values (TES-699).
- Long text fields of automation steps, such as the body of Send email, are text boxes that keep line breaks.

[Detailed notes for 0.114.0](docs/releases/0.114.0.md)

## [0.113.0] - 2026-12-01

### Added
- The email connection check and test emails answer named steps (connection, encryption, login, key, permissions, sender), for the server, organizations and projects; the headline agrees with them, and a sending-only Resend key reads as the working key it is.
- A project's Settings › Email has a Transport card like the server's and the organization's: the transport in use with Send test email and Check connection; a changed provider is checked before it is saved.
- "Confirm it's you" offers **Don't ask again for 1 hour**: after the password or a two-factor code, the same session makes sensitive changes without asking again until the time is up. Changes to passwords, two-factor authentication, sign-in settings, instance-wide credentials and the backup secret key always ask.
- Server admin › Sessions sets how long it lasts (5 to 480 minutes, default 60) or turns it off; agents use the `sessions` settings section (`stepUpMinutes`).

### Fixed
- A `pattern` rule can use at most twice its CPU limit, also on a loaded server.

[Detailed notes for 0.113.0](docs/releases/0.113.0.md)

## [0.112.0] - 2026-12-01

### Added
- Account and security emails end with a Details block: when (in your time zone and UTC), the account, who did it and through what, and for your own requests the device, IP address, location and user agent.
- A new security notice, "New sign-in to your Separe account", when someone signs in from a device or a network the account has not used before.

[Detailed notes for 0.112.0](docs/releases/0.112.0.md)

## [0.111.0] - 2026-12-01

### Changed
- Account uses the same sidebar and page width as Server admin, and Connections shows each connected app as a card of labelled facts.

[Detailed notes for 0.111.0](docs/releases/0.111.0.md)

## [0.110.0] - 2026-12-01

### Added
- Server admin › Email and Organization › Email: the tests moved to the Transport card and work on the transport in use, also an inherited one.
- An organization without its own transport shows that the server's is used, not an empty form.

[Detailed notes for 0.110.0](docs/releases/0.110.0.md)

## [0.109.5] - 2026-12-01

### Fixed
- An agent connected to a server without projects sees `create_project` and can make the first project.

[Detailed notes for 0.109.5](docs/releases/0.109.5.md)

## [0.109.4] - 2026-12-01

### Fixed
- An agent can be connected over OAuth on a server that has no project yet, and create the first one.

[Detailed notes for 0.109.4](docs/releases/0.109.4.md)

## [0.109.3] - 2026-12-01

### Fixed
- Claude Code and other native clients that sign in on `http://localhost:<port>` can connect over OAuth.

[Detailed notes for 0.109.3](docs/releases/0.109.3.md)

## [0.109.2] - 2026-12-01

### Added
- The installer takes `--with postgres`: Postgres in Compose without the S3 server.
- `separe-server doctor` and the "Unknown command" answers of every command name `separe-server`.

[Detailed notes for 0.109.2](docs/releases/0.109.2.md)

## [0.109.1] - 2026-12-01

### Changed
- The server CLI names itself as it was started: under `separe-server`, help, usage lines and hints say `separe-server <command>`.
- `separe-server backup server verify` without an id verifies the newest archive.
- On a server without projects, `search status` says so and `plugins list` lists the installed plugins with their server-wide switch.

[Detailed notes for 0.109.1](docs/releases/0.109.1.md)

## [0.109.0] - 2026-12-01

### Added
- **Authors in the type builder.** Schema › *type* › Settings › Publishing › **Authors** picks the field that holds a document's people, or leaves it on Automatic and says which field that is.
- **SEO flags pages without an author.** On types with authors, the SEO analysis, `seo_audit` and the site audit (`missing_author`) warn when nobody has the role author.
- **A note for readers with a schedule or a bulk publish.** The Schedule dialog and the bulk Publish dialog offer an optional "What changed?" note for already published documents of types with a corrections log; the API and MCP take it as `correction`.

### Changed
- An image field checks its `hotspot` and `crop` like a gallery's images: fractions from 0 to 1, and a crop must leave some area (`invalid_hotspot_crop`).

### Fixed
- A menu opened again right after you chose one of its items stays open, and the focus stays where you put it.

### Plugins
- **AI visibility** (`geo`) 2.5.0 → 2.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.109.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.16.0 → 3.17.0 ([changelog](https://github.com/separecms/separe/blob/v0.109.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.109.0](docs/releases/0.109.0.md)

## [0.108.0] - 2026-11-30

### Added
- Embargoes: `options.embargo` names a datetime field, and a document whose embargo time is ahead cannot be published before it, on any path (`409 embargoed`, with a hint to schedule).
- The Studio shows the embargo in the editor (Publish disabled, **Schedule for the embargo time**), as an **Embargoed** badge in lists and as an **Embargo** entry in the calendar.
- Corrections and updates log: `options.corrections` gives a type dated notes for readers; the Studio asks "What changed?" when a published document is published again.
- Agents add a note with the MCP tool `add_correction` (or the action `separe.action.document.correction`); the SEO plugin puts corrections into the Article's JSON-LD.
- Bylines: a `byline` field type lists several people with roles (author, photos, editing, contributor); SEO, GEO, feeds and author archives read every author.
- The demo's blog posts have a byline, and *Scouting the summit venue* is co-authored, with a photos credit.
- **A focal point and crop for each image of a gallery.** `options.hotspot: true` on a `gallery` field or block gives every image the image field's **Hotspot & crop**, with the media library's default when an image has none; tiles are cut around the point like the website cuts them.

### Changed
- A Studio session's activity stamp no longer empties the whole admin read cache.
- The analytics query detail hides logged parameters by the one redactor of the logs.
- The magic link has one switch: Server admin › Sign-in methods (`PUT /v1/instance/modules` refuses it).
- Private types, datasets and documents are marked with a crossed-out eye; the padlock now means only a locked document type.
- **Feeds deliver an image's crop** (its own, else the library's default), also when the image needs no resizing.

### Fixed
- Reference and link pickers find every document by its title, not only the 200 most recently edited ones.

### Plugins
- **AI visibility** (`geo`) 2.4.0 → 2.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.108.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.15.0 → 3.16.0 ([changelog](https://github.com/separecms/separe/blob/v0.108.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.108.0](docs/releases/0.108.0.md)

## [0.107.0] - 2026-11-30

### Added
- **A type's kind in the type builder.** Settings start with **Kind** (Collection, Notion-style page, Page tree, One per site, Website form), changed through the server's dry run and review like any schema change.
- **The agent guide explains the kinds.** `get_schema { format: "guide" }` opens with each kind's keys and an example, generated from the wizard's own code, and schema check issues carry a `code` and a `hint`.

### Changed
- **Add document type** says on its first step when a schema is managed in code, and its Website form kind offers a **Linked document** field.

[Detailed notes for 0.107.0](docs/releases/0.107.0.md)

## [0.106.0] - 2026-11-30

### Added
- **Forms link the document the page shows.** A `reference` field in `defineForm`, `create_form` and the Studio's form editor (`to`: one type or several; `multiple` for a list) names a published document, such as the listing of a viewing request. Separe checks each id on submit and never confirms a draft or a private document.
- **Lock a document type.** `options.locked: true` in the schema, or **Lock** in the Studio, makes a type's documents read-only for everyone, admins and agents included (`409 document_type_locked`); a project admin unlocks it, also for an hour or a day. The **Type locks** module, on by default.
- The Demo site's **Policies** are a locked type, shown on the website under `/legal/<slug>`.

[Detailed notes for 0.106.0](docs/releases/0.106.0.md)

## [0.105.0] - 2026-11-30

### Changed
- **One write path per settings section (TES-677).** `PATCH /v1/projects/:pid` refuses the sections with their own route (firewall, plugins, languages, sites) and names the route in the hint.
- **Sites have one write (TES-677).** `PUT /v1/projects/:pid/sites` changes the sites with their languages, routing and front page, with the URL impact and 308s that language changes have.
- **Plugins and modules switch the same way at every level, and two MCP tools manage the firewall lists (TES-677).** `PUT /v1/projects/:pid/plugins` and `PUT /v1/projects/:pid/modules` take the body of the instance and organization routes, the organization and project PATCH refuse the switches, and `update_settings` has a `plugins` section at every scope; `get_firewall` reads the list sources and `update_firewall_lists` chooses, checks and applies them.
- **One cron reading.** `@daily`, `@weekly` and `@monthly` in backup schedules mean standard cron (00:00 UTC); saved backup schedules keep their 03:00 UTC time.
- Signed file links, HTTP retries, archive keys and the run workers of agents and automations each run on one shared implementation; links and backups made earlier keep working.
- Invitation, password-reset and email-change links carry their ticket in the URL fragment (`#ticket=`), like sign-in links.
- The AI log and automations record the person behind a personal agent token.
- A token's last-used stamp no longer empties the admin read cache.
- The invitation and reset-link checks are `POST`s with the ticket in the body.
- The Studio draws relative dates, status badges, avatars, search boxes, the emoji picker, live lists, email transport forms, email logs, approval queues, token dialogs and the role editor with one shared component each.
- Status badges have one tinted look on every screen; the account and organization email logs are paged tables like a project's email log.
- **Docs say each thing once.** The data directory layout, when to set `SEPARE_PUBLIC_URL`, organization roles, environment variable details and HTTP routes each have one owning page; guides link to it.

### Fixed
- Analytics compaction, alert evaluation and the content snapshot are jobs of the analytics module and do nothing while it is off.

### Security
- Resend delivery events are refused when the stored signing secret is malformed, instead of being checked against an empty key.
- The activity log redacts OAuth client credentials (`tsc_`, `tss_`), JWTs and the secret field names the request log redacts.

### Plugins
- **AI Assets** (`ai-assets`) 2.4.0 → 2.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.105.0/plugins/ai-assets/CHANGELOG.md))
- **AI visibility** (`geo`) 2.3.1 → 2.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.105.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.14.0 → 3.15.0 ([changelog](https://github.com/separecms/separe/blob/v0.105.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.105.0](docs/releases/0.105.0.md)

## [0.104.2] - 2026-11-29

### Fixed
- A caller without a sign-in gets `401 unauthorized` from every write and read that needs a permission, not `403` from some of them.
- Changing or removing one project member answers like the bulk change: `409 last_owner`, `404 not_member`.

[Detailed notes for 0.104.2](docs/releases/0.104.2.md)

## [0.104.1] - 2026-11-29

### Fixed
- Leaving a form with unsaved changes through the browser's Back or Forward, the command palette or a section switch asks first, like a link does.

[Detailed notes for 0.104.1](docs/releases/0.104.1.md)

## [0.104.0] - 2026-11-29

### Changed
- The Studio assistant's `search_documents` and `search_knowledge`, and MCP `search_knowledge`, use the project's search engine and take `q` (TES-675).

### Fixed
- An upsert matches a document only where the unique rule would call it a duplicate: the same language and site, never a template (TES-669).
- `ifMatch`, comment anchors and presence take one strict field path, locale keys such as `title.pt-BR` included (TES-670).
- A scheduled snapshot runs once when several server processes share one database.
- Comment, discussion, page mention and note emails are never sent to an invalid address or the local `@separe` owner.
- `separe-server tokens create --project` and `users create` follow the rules of the API and write to the activity log.
- **Settings forms and the builders keep unsaved changes.** Following a link in the Studio with unsaved changes asks first; Cmd/Ctrl+S saves.
- **Document pickers find every document.** The Query builder, saved-view filters and automation tests search on the server instead of in the 200 newest documents.

### Security
- Snapshot passphrases are stretched with scrypt and a random salt; earlier encrypted snapshots still restore.
- AI provider calls check the address at connect time and refuse every form of a link-local address.
- The activity log's IP hash is always keyed by the instance secret.

[Detailed notes for 0.104.0](docs/releases/0.104.0.md)

## [0.103.0] - 2026-11-29

### Added
- One search of every project and dataset you may read: `GET|POST /v1/search` and the MCP tool `search_everywhere`, grouped per project and dataset, with your own access in each.
- Search takes date ranges: `updatedFrom`/`updatedTo` for the last change, and `dateField` with `dateFrom`/`dateTo` for any date or datetime field.

### Changed
- The release and automation schedulers notice a lease left by a stopped process on the same host and take it over at once, instead of waiting for it to expire.
- Contributors: the server's duplicated helpers have one home each (draft ids, SQL identifiers, leases, JSON columns, stored credentials, signatures, IP privacy), and unused exports are gone.
- Sizes read the same on every Studio screen (binary units up to TB), and secrets shown once use one warning panel.
- One way to do each thing on the API, MCP and CLI. Analytics exports go through `…/analytics/export`, `update_assets { folder }` moves files (`move_assets` is gone), the magic link is switched only as a sign-in method, `separe doctor --url` runs the remote checks, and `tokens create` takes `--organizations`.

### Fixed
- A click on the website in Presentation, or a jump from the issues list, focuses the field's own input again, not its Comment button.
- The rich text editor loads with the document form, so the fields below it no longer jump down a moment after the form appears.
- **Docs and agent skills match the current server.** Notification settings go through `call_api`, the CLI's target order and doctor checks are right, and stale version notes, tool counts and roadmap items are gone.
- A failed copy says so, and three more screens show an error's hint in the toast.
- The comment and discussion people lists never give an agent or a project token an email address, not even as a name.

[Detailed notes for 0.103.0](docs/releases/0.103.0.md)

## [0.102.1] - 2026-11-29

### Changed
- Contributors: `scripts/gates.sh` uses the performance cores, runs six test files at once, ignores the release version in its cache keys, and re-runs a file on Postgres only when SQL it reaches changed.
- `analytics.db` and `firewall-shared.db` get append-only schema steps with a version, like the admin database, so later releases change them without losing rows.

### Security
- Anonymous live streams together hold at most 90% of `SEPARE_LIVE_MAX_CONNECTIONS`, so members, tokens and presence always keep slots.

[Detailed notes for 0.102.1](docs/releases/0.102.1.md)

## [0.102.0] - 2026-11-28

### Added
- **Delete forever** for deleted notes and discussions in the Trash, for whoever may restore them; agents use `purge_deleted_document { kind }`.
- **Project health** and **Backups** on the project dashboard (project admins), **Disk and storage** on the instance dashboard (the superadmin).

### Changed
- The forms screen is **Submissions** everywhere: the Studio route `…/submissions/<form>`, the automation triggers `submission.status` and `submission.assigned`, the step `submission.update`, the dashboard widget `submissions` and the notification `submissions.assigned`.

[Detailed notes for 0.102.0](docs/releases/0.102.0.md)

## [0.101.0] - 2026-11-28

### Added
- One organization, simpler Studio: no organization switcher or All organizations, the organization's sections in Server admin, Account opens on Profile.
- Clearer names: Connections for MCP clients (Settings › API, Account, the organization), Submissions for website forms, one row of Translations tabs.
- Server admin › Database is one page with sizes by area and by table, and Maintenance; no table browser or row preview.

### Changed
- Comments: the editor's side panel is the one place of a document's comments, and every type except forms has them while the module is on (`options.comments: false` opts out).
- One Trash: deleted comments, notes and discussions are tabs of the Trash screen; Server admin › Collaboration and Settings › Collaboration are gone, with fixed defaults.
- Discussions are on by default.
- **Dashboards are fixed and role-aware**: each dashboard shows the widgets your permissions, modules and plugins allow, in a set order, with nothing to arrange. A project admin sets the project's **Quick links** from their card.
- A Notion-style page's properties are always **fields of its type**; pages have no properties of their own, and **+ New property** shows only with `schema:write`.
- A type's document list shows **view tabs** once it has a second view (**Add view** is in the list's menu), and the **Form** layout of views is the **Record** layout.
- **One archive import**: `POST /p/:projectId/v1/import/:dataset`, the MCP tool `import_archive` and `separe dataset import` take Separe and Sanity exports and NDJSON into one dataset through the write pipeline, with a plan first; the archive's schema and settings need admin. `import_documents`, `POST /v1/projects/:projectId/import` and the store-replacing import are removed.
- Fewer and clearer names: `separe database migrations`, `separe dataset import` for Notion exports, `separe seed --fetch-media`; a person's email notifications and a type's default template go through `call_api`; `separe/manage` is removed (scripts use `separe api` or `fetch`).
- Organization email transports and the address search of map fields are instance settings in Server admin (`SEPARE_EMAIL_ORGANIZATIONS` and `SEPARE_GEOCODE_URL` are removed).
- The [HTTP API reference](docs/reference/http-api.md) and the [MCP tools reference](docs/reference/mcp-tools.md) are an index page each, with one page per area (18 for HTTP, 13 for MCP) in Help, `/llms.txt` and on the website.
- **Settings › AI has four tabs**: Settings, Instructions (the effective prompt opens from it), Agents (each custom agent's page has its evals) and Activity (the usage chart on top of one list of runs, calls and conversations). Server admin › AI has one Activity report with a project filter.
- **Fewer MCP tools**: `get_instance_status` reads the server's health, setup, storage, site address, database maintenance and modules in one call; the AI tools fold into `get_ai_usage`, `get_ai_instruction`, `upsert_ai_agent`, `list_ai_runs`, `get_ai_run` and the instance `ai` settings section.
- **One write path for plugin options**: the settings pages, `update_plugin_settings { scope: "project" | "instance" }`; `set_plugin_options` and `PUT /v1/instance/plugins/:name/options` are removed.

### Plugins
- **AI Assets** (`ai-assets`) 2.3.0 → 2.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.101.0/plugins/ai-assets/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.10.1 → 2.11.0 ([changelog](https://github.com/separecms/separe/blob/v0.101.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.101.0](docs/releases/0.101.0.md)

## [0.100.0] - 2026-11-27

### Added
- **Custom feeds**: one document type exported as XML, JSON or CSV with the elements or columns you name, each mapped to a field path (`price.amount`, `gallery[]`, `author->name`, `_url`). For partner feeds, data exports, catalogues and spreadsheets, at `/feeds/<name>.xml`, `.json` and `.csv` on each website and language.
- Defined in **Settings › Feeds › Custom feeds** (with a live preview), over the API and MCP (`custom` in the feed settings, a dry run returns the first items), or in the schema with `options.customFeeds`.
- Feeds: per-site title, description and type switches in Settings › Feeds; authors without a page link to their website.
- Docs: the nginx and Netlify rewrite examples for sitemaps and feeds work as written.

[Detailed notes for 0.100.0](docs/releases/0.100.0.md)

## [0.99.0] - 2026-11-27

### Added
- **Feeds** (a new module): RSS 2.0, Atom 1.0 and JSON Feed 1.1 of the website, site-wide, per type, per taxonomy term and per author, per site and language. Types opt in in **Settings › Feeds** or with `options.feed` in the schema; the full text is a switch per feed.
- **WebSub**: with a hub set, feeds name it and every publish pings it in the background.
- The website serves its feeds (`separeFeed()` and `separeFeedAlternates()` for Next.js, or one rewrite), and the Next.js example has `/feed.xml`, `/blog/feed.atom`, `/feed.json` and autodiscovery links.

[Detailed notes for 0.99.0](docs/releases/0.99.0.md)

## [0.98.0] - 2026-11-27

### Added
- **SEO › Sitemap › Served from**: the website (default) or Separe (sitemaps.org cross-submit, robots.txt lists Separe's URL), and the public `…/sitemap/pages` file list for `generateSitemaps`.

### Changed
- A sitemap is computed once per change for every file, and files split at 50 MB too; the JSON form returns one file.

### Fixed
- A reply stopped mid-way (the browser closed) no longer breaks the conversation in the assistant panel.
- **The sitemap index points at the website** (`<site URL>/sitemap.xml?page=n`, or `?base=` such as `/sitemap/<n>.xml`), with each file's `lastmod`; `?host=` gives each language domain its own sitemap; archives get a `lastmod`.

### Plugins
- **SEO** (`seo`) 3.13.0 → 3.14.0 ([changelog](https://github.com/separecms/separe/blob/v0.98.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.98.0](docs/releases/0.98.0.md)

## [0.97.0] - 2026-11-26

### Changed
- **Updates are versions with their notes.** Server admin › Updates, `check_updates`, `separe-server upgrade` and `doctor` show each newer release with its highlights and security fixes, without breaking flags.

### Removed
- **Server admin › AI takes `providers`, `models`, `purposes` and `secrets` only**; a top-level `provider`, `model`, `baseUrl`, `effort` or `apiKey` answers `422 invalid_llm_settings` with the shape in the hint.
- `settings.media.keepImageMetadata` (`settings.media.metadata` chooses what stays in uploaded photos) and the firewall name `ai-crawlers` (presets `ai-training` and `ai-search`).
- The `separe-upgrade` client skill. Agents read the [upgrade guide](docs/self-hosting/deployment.md#upgrading).

[Detailed notes for 0.97.0](docs/releases/0.97.0.md)

## [0.96.0] - 2026-11-26

### Changed
- Comments, notes and discussions page with `page` and `pageSize` like every other list (HTTP and MCP).
- One document title everywhere (the type's preview title included), and the AI instance tools leave the MCP list while the AI module is off.

### Fixed
- Snapshot restores, archive imports and promotions write new revisions: they no longer overwrite an old history entry or bring back a `_rev` clients saw before (TES-610).
- GROQ: objects compare by value whatever the key order, repeated types in `_type in [...]` no longer duplicate results, `[0..-1]` and `[-2..-1]` slice from the end, and `dateTime()` is `null` for days like February 30 (TES-613–616).
- Dates refuse days the calendar does not have, history erase matches ids exactly, typegen renames schema types that clash with its built-ins, and a Trash restore as a draft says when the published version stayed in History (TES-613, TES-617, TES-618, TES-620).
- **Form retries with one `Idempotency-Key` never store two submissions**, also while a captcha or upload is slow (`409 idempotency_in_progress`).

### Security
- **Recovering an account cuts off the agents a thief may have connected.** A password reset, an admin's new password, Sign out everywhere and (by default) a password change now revoke the person's personal agent tokens and OAuth connections too, and say how many in the answer, the security notice and the activity log.
- **Every new personal agent token, OAuth connection and token made from a person's session sends them a security notice**, recovery lists the project, organization and instance tokens they created, and a request in flight cannot mint a credential after a recovery.

[Detailed notes for 0.96.0](docs/releases/0.96.0.md)

## [0.95.0] - 2026-11-26

### Added
- **Modules & plugins** has one layout at every level (Server admin, organization, project): tabs Modules and Plugins with counts, search, status and category filters, and compact rows grouped by category with Details.
- Turning a module or a plugin off asks first, at every level: the confirmation says what stops and lists what stops with it.
- Modules have a `category`, a one-line `summary`, an `offSummary`, `requires` and `docs` in `GET /v1/instance/modules` and `list_modules`; the magic link and the reachability probe are switched on their own pages (TES-629).

### Fixed
- **`insert` before or after a missing `_key` fails** with `400 invalid_path` instead of putting the items at the start of the array.

### Security
- **Anonymous queries have a time budget per network.** Uncached GROQ queries without a token spend 10 s per IPv4 address or IPv6 /64 (at least 2 ms each), refilled at 100 ms a second; past it, `429 query_rate_limited`. Their results live in their own quarter of the query cache, so unique queries cannot flush it.
- **`visibility: "public"` on queries**, sent by the Next.js helpers with their `serverToken`: a site's server reads the public view without the anonymous budget. Masked email addresses stay masked for everyone but project admins, and share-card styles can no longer load a URL from document text.
- **A stolen instance admin session can no longer add an administrator or take over an account.** New or promoted instance admins, instance tokens, instance-wide agent credentials, and another account's password, address, reset link or two-factor reset now ask "Confirm it's you"; every instance admin gets a notice of a new instance admin or instance-wide credential.
- **Failed sign-ins are limited per network across accounts**, checked before the password hash (known browsers still sign in), and removing someone from an organization keeps every project's owner.

### Plugins
- **Share images** (`og`) 2.8.0 → 2.8.1 ([changelog](https://github.com/separecms/separe/blob/v0.95.0/plugins/og/CHANGELOG.md))

[Detailed notes for 0.95.0](docs/releases/0.95.0.md)

## [0.94.1] - 2026-11-25

### Fixed
- **A project with automations off no longer stops other projects' automations.** Waiting runs continue when the module is on again; schedules and date-relative triggers that come due meanwhile are skipped.
- **Cron schedules no longer skip a week or a month after a daylight saving change.**
- Queries that filter the type by a parameter (`*[_type == $type]`) are revalidated when content changes; `||` and `!` around `_type` mark a query untyped.
- A plain `set` on a nested localized field (`"seo.metaTitle": "…"`) changes the default language only and keeps the other translations.

### Security
- **Crafted uploads and pages no longer stall the server.** PDF, image credit (XMP), SVG style, pasted form HTML, embed page and Markdown parsing now take time in proportion to their input; one small PDF posted to a public form could block every project for minutes.
- **Per-address limits count an IPv6 /64 as one client** (form submissions, anonymous live streams, OAuth client registration, sign-in, password reset and ticket checks), as search and magic links already did.

### Plugins
- **AI visibility** (`geo`) 2.3.0 → 2.3.1 ([changelog](https://github.com/separecms/separe/blob/v0.94.1/plugins/geo/CHANGELOG.md))

[Detailed notes for 0.94.1](docs/releases/0.94.1.md)

## [0.94.0] - 2026-11-25

### Added
- **See each other's carets.** In rich text you see where the others are writing, with their name, and what they selected; document lists show who is in each document; Notion-style pages show who is in the title and the body.

### Changed
- **Long texts save only what changed.** A long rich-text field is saved paragraph by paragraph (one changed paragraph of 200: about 360 bytes instead of 50 KB), and several server processes on Postgres see each other's presence at once.

[Detailed notes for 0.94.0](docs/releases/0.94.0.md)

## [0.93.0] - 2026-11-25

### Added
- AI disclosure (EU AI Act Article 50(4)): every document an AI agent wrote or changed carries an `_ai` stamp (created or changed by AI, when, and when a person reviewed it), shown in the editor's **AI** badge, in `get_document` and in GROQ.
- `ai: { requireHumanReview: true }` on a type publishes AI-written content only after a person reviewed it, on every publish path (`409 human_review_required`).
- `separe/ai-disclosure` turns the stamp into a label and a sentence for the website; the SEO plugin adds `digitalSourceType` to the JSON-LD.
- Your own AI preferences (Account › AI): "Answer in Slovak" applies to every AI you drive, for you only. Agents and the assistant can only propose instructions; nothing applies until a person accepts it.
- AI evals: eval cases of custom agents run as dry runs with deterministic checks and an opt-in LLM judge, with a cost estimate first; **Run evals** in the instruction editor compares the saved and the edited instruction. Thumbs on answers and runs.
- Cost and prompt-cache use per agent (Settings › AI › Usage), and an optional OpenTelemetry trace export of the AI log (OTLP/HTTP JSON, no content).
- **Long runs and results fit the model.** Compaction against the model's context window, stored long results with `read_result`, cache-hit ratios per agent in Settings › AI › Usage.
- **Runs live over SSE, MCP tasks for `start_ai_run`, and tokens that act as an agent** ([Tokens that act as an agent](docs/guides/custom-agents.md#tokens-that-act-as-an-agent)).
- Signed incoming hooks: an `incoming` trigger can require the sender's HMAC-SHA256 signature (Shopify, GitHub, Stripe, Standard Webhooks, Separe or your own header), with a signing secret shown once, a timestamp window and replay protection.
- New automation step `inbox.update` assigns and triages form submissions (lead routing to a listing's agent); `ai.action` writes alt text to an image field or an asset; AI translations are checked against the glossary.
- Dry runs estimate what their AI steps would cost, from the model's price and the input size; translation jobs too. The SEO plugin gets `JobPosting`, `RealEstateListing` and `RealEstateAgent` presets.
- **Unsync a synced block.** The Studio's **Unsync** and MCP `unsync_block` copy the original's text into the page.
- **Type builder switches** for mentions of pages and people and for synced blocks in a page's body.
- Real-time collaboration (TES-434): see who else has a document open and in which field, watch their edits and agents' edits arrive live, and edit the same document at the same time without losing anything: different fields never conflict, the same text and rich text merge, a real conflict keeps the later edit and offers "Use theirs".
- `ifMatch` guards single fields of an edit (`409 field_conflict` with the current values); `get_document` answers with `fieldHashes` and `presence`, and live events name the changed fields.

### Changed
- **Formulas** read a named formula or rollup once (no copies), `now()` in a formula is the project's time zone, and a page mention notification keeps the block's text from the time of the mention ([migration](docs/releases/0.93.0.md#changed)).

### Security
- **One untrusted-input rule for every AI surface.** After an assistant conversation or an agent run reads outsiders' content, sending data out and publishing wait for a person ([Untrusted content](docs/guides/custom-agents.md#untrusted-content)).

### Plugins
- **SEO** (`seo`) 3.12.0 → 3.13.0 ([changelog](https://github.com/separecms/separe/blob/v0.93.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.10.0 → 2.10.1 ([changelog](https://github.com/separecms/separe/blob/v0.93.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.93.0](docs/releases/0.93.0.md)

## [0.92.0] - 2026-11-24

### Added
- The AI assistant reaches everything Separe does that you may use: notes, comments and your notifications, discussions, tasks, releases, forms, calendar, media, settings and more. It loads those tools when a question needs them (`load_tools`).
- Changes other than document edits (publish, a comment, a note, a release, a setting) wait in the chat as a card until you click **Run**; they run once, with your access, or never after **Cancel**.
- The AI assistant is one click away on every project screen (**✦ Ask** in the top bar) and works as a persistent chat: minimize it to a floating button, make it wider, and it stays open with its conversation across navigation and reloads.
- A cited image or file opens on its Media page instead of "not in the desk".
- Notes are pages like the handbook's: a cover image, an emoji icon and the note's own properties (**Add property**), in the Studio, the notes API and the MCP note tools.
- A note's cover is as private as its text: a personal note's cover is its author's alone on every path.

[Detailed notes for 0.92.0](docs/releases/0.92.0.md)

## [0.91.0] - 2026-11-24

### Added
- **The Effective prompt previews custom agents' runs**, with the same compiler as the run.
- Settings for Comments, Discussions and Notes: Server admin › Collaboration (attachment size, count and kinds, reactions, default email delivery) and Settings › Collaboration (comments per type, who starts discussions, the notes defaults).
- Agents change them with `update_settings` (section `collaboration`, scope instance or project) and `set_type_comments`; the project part travels in the settings file.

### Changed
- **SEO insights is off in new projects**; projects that saved its switch keep it ([migration](docs/releases/0.91.0.md#changed)).

### Fixed
- **Note emails keep the note out of the subject**, and the email log shows their body only to admins who may read the note.

### Plugins
- **SEO insights** (`seo-insights`) 2.9.0 → 2.10.0 ([changelog](https://github.com/separecms/separe/blob/v0.91.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.91.0](docs/releases/0.91.0.md)

## [0.90.0] - 2026-11-24

### Added
- **Filter members by role on the server** (`GET /v1/projects/:pid/members?role=`, MCP `list_members` `role`), so Settings › Members finds everyone with a role, beyond the loaded page.

### Changed
- **Pending migrations are a warning**, "Restart the server to apply N migrations", in `separe doctor` and Server admin › Health; `separe-server upgrade` reports a squashed baseline it stamps the database to, with the runner's own status.

### Fixed
- A full vacuum or index rebuild now lets changes that were already on their way finish before it locks the database.
- **A person @mentioned on a note becomes a subscriber**, and one mentioned in a discussion follows it; commenting on a note subscribes the commenter.

[Detailed notes for 0.90.0](docs/releases/0.90.0.md)

## [0.89.0] - 2026-11-23

### Added
- **Discussions**, a forum for each project's team (the optional `discussions` module): titles and replies, categories, pin, lock and the answer, mentions, files and reactions, follow, unread and Waiting for me, notifications and emails.
- Six MCP tools in the toolset `discussions`, the routes `/v1/projects/:projectId/discussions`, and the permissions `discussions:read` and `discussions:write`; snapshots and server backups hold the discussions, exports do not.
- **Notes** (a new module, off by default). Notebooks and notes written in the page editor, personal to their author or shared with the project, pinned, linked to documents, with subscribers, reminders, versions and a discussion below each note.
- **The `notes` toolset and API** for agents: `list_notes`, `get_note`, `write_note`, `update_note`, `delete_note`, `list_notebooks`, `create_notebook`, `subscribe_note`, `set_note_reminder`.
- **Media › Other files.** Comment attachments, form uploads and files of private documents in one list, with filters (also "files of this person"), previews, a ZIP download, **Copy to library** and **Delete** by each source's rule; for people with the new `files:manage` permission.
- **Orphaned files and storage by source.** A daily background scan finds private files nothing uses, with a conservative one-step cleanup; the storage quota counts every source, shown by source in Media › Storage, the organization's Usage and the new **Server admin › Storage**.
- **A file source registry** for Discussions, Notes and plugins (`fileSources` in `definePlugin`), and the MCP toolset `media.files`.

[Detailed notes for 0.89.0](docs/releases/0.89.0.md)

## [0.88.1] - 2026-11-23

### Fixed
- **Test connection** no longer fails for reasoning models whose reply runs past the test's token limit.

[Detailed notes for 0.88.1](docs/releases/0.88.1.md)

## [0.88.0] - 2026-11-23

### Added
- **The AI assistant proposes schema changes.** Ask for a field, a type, a rename or a removal in words; a card shows the diff, the documents it affects and the server's check, with **Apply** on a live schema or the `defineType` code and the deploy command when the schema is managed in code.
- **Comment attachments and formatting.** Paste a screenshot, drop or pick files (10 per comment, 25 MB each), write bold, lists, links and code, react with emoji; files are private, follow the comment's Trash and travel with snapshots.
- **Comments where they belong.** Quoted words are highlighted in the editor, blocks and sections show a marker, every object block and section has **Comment** in its menu, and a **Discussion** tab and an optional discussion below the content show every thread.
- **Waiting for me.** The bell, the Discussion tab and `list_comments { awaiting: "me" }` list the threads that wait for your answer.
- **Comments in exports, on request.** `--with-comments`, `comments=1` or the Studio's switch add the comments with their files and reactions to a dataset export; an import puts them back.
- **Sitemap settings per site.** In a multisite project each site can list other types, use other priorities and change frequencies, and set its own image entries and page size; the project's settings stay the default (SEO › Audit › Sitemap, `seo_configure { site }`).

### Changed
- **Faster gates for contributors.** `scripts/gates.sh` re-runs only the unit test files an edit can affect, runs independent gates in parallel and rebuilds the Studio only when its own inputs change.

### Plugins
- **SEO** (`seo`) 3.11.0 → 3.12.0 ([changelog](https://github.com/separecms/separe/blob/v0.88.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.88.0](docs/releases/0.88.0.md)

## [0.87.0] - 2026-11-23

### Added
- **Custom AI agents** (the `agents` module): agents with their own instructions, tools, role, autonomy and budget that work in the background, resume after a restart, hold risky calls in Tasks, and can be paused at four levels and undone.
- The `ai.agent` automation step (also on a schedule), the runs page, saved AI actions as MCP prompts, and `ai.run.*` webhooks and emails.

### Changed
- `list_ai_runs` and `get_ai_run` are in the toolset `ai.runs` and show a member their own runs.
- Saved keys and secrets show their first and last four characters (`sk-o…9550`), so similar keys are easier to tell apart.

### Removed
- **File mode.** Content as JSON files in a site repository (`separe dev --root`) is gone; Separe runs on SQLite or Postgres only. The release notes say how to move a file-mode site with 0.86.

### Security
- Held calls need an approver who could make them; the ask-first list and the floor hold at every autonomy level, also for releases, discards and automations.

[Detailed notes for 0.87.0](docs/releases/0.87.0.md)

## [0.86.0] - 2026-11-23

### Changed
- Opening a media folder shows the files of its subfolders too; **Include subfolders** is on by default.

### Fixed
- Animated GIFs and WebPs stay animated at every image URL: transform parameters, presets and `auto=format` serve the uploaded file.
- The media library marks animated images with a **GIF** badge, plays them on hover, and the preview has **Play/Pause**.

[Detailed notes for 0.86.0](docs/releases/0.86.0.md)

## [0.85.0] - 2026-11-23

### Changed
- **Rich-text diff in history** (TES-482): History compares rich text block by block (added, removed, changed and moved blocks) with the words that changed, formatting and links; agents read the same diff as compact text with `get_revision_diff`.
- **Restore one field or one block** from an old revision into the draft: **Restore field** and **Restore block** in the Studio, `fields` and `block` on the restore action, and the MCP tool `restore_revision`.
- The Studio logo leads one level up: All organizations when you belong to several organizations (or as the superadmin), your organization's home otherwise.
- **Notion importer** (TES-482): `separe-server import notion Export.zip`, the MCP tool `import_notion` and `POST …/import/:dataset/notion` bring a Notion export (Markdown & CSV) in: pages as a page tree, databases as Notion-style types with their columns as fields, links as mentions, files to the media library. A dry run with a mapping report first; importing again updates the same documents.
- **Mentions of people** (TES-482): type `@` in a page and pick a person. The mention stores the user id only, shows the current name as a chip, and notifies the person once: under the bell and by email (**Page mentions** in Account › Notifications).
- Only people who may read the page are offered and notified; anonymous readers get the mention without the id. Agents write `@[Name](user:<id>)`, read it in `read_page`, and list who may be mentioned with `list_mentionable_people`.
- **Rollups and formulas** (TES-482): computed properties for Notion-style pages and every document type. A `rollup` calculates over the documents of a relation (count, sum, earliest, percent checked, …), a `formula` is a GROQ-lite expression over the document's own fields; neither stores anything.
- They are columns, filters and sorts in every view, properties in the page editor and `read_page`, and read-only optional values in typegen; checked at schema save with stable codes and hints, and tried before saving with **Preview** and `preview_computed_field`.
- **Synced blocks** (TES-482): one piece of content (support contacts, a disclaimer) shows in many pages and is edited once, as in Notion. The page stores only the original's id; every reader resolves it with their own access, so a private original never reaches the website.

[Detailed notes for 0.85.0](docs/releases/0.85.0.md)

## [0.84.0] - 2026-11-23

### Added
- **Upgrades keep your data:** database migrations are append-only from 0.84.0, and every release is tested on upgrading a database of the previous one ([Database migrations](docs/self-hosting/deployment.md#database-migrations)).
- **`separe-server migrate status`** lists the applied and pending migrations; a failing migration stops the start with `migration_failed` and is rolled back; a database made by 0.82 or older is refused instead of being taken as current.

### Changed
- **`install.sh --behind-proxy --domain <name>`** installs Separe on a server whose own web server (Caddy, nginx) already holds ports 80 and 443: no Caddy of Separe's own, Separe on `127.0.0.1:<port>`, a printed Caddy and nginx block, and a check of the domain through that web server, which the script never changes.
- Organization roles: custom roles an organization defines once (Organization settings › Roles), offered in every project of the organization, with the same limits as project custom roles.
- Bulk role changes with a preview: several people in Settings › Members, one role across an organization's projects (Set role in projects…), and Add to project with role… in Server admin › Users; all-or-nothing per project.
- Bulk invitations: paste up to 100 addresses into a project's or an organization's Invite, with a preview per address, in one request.
- **Organization settings** use the same layout as Server admin: a full-height sidebar with the organization and your role, the way back to its projects, the grouped sections and **Collapse**.
- **Page and database templates** (TES-482): New ▾ with a preview of each template, Save as template, a default per type and per view, child pages, placeholders (`@me`, `@today`, `@now`, `$parent`) and a weekly repeat through automations.
- Templates are always private and in no query, view, tree, search result or website answer; agents use them with `list_templates`, `create_document { template }`, `create_template` and `set_default_template`.
- Plugins can ship custom blocks and page-builder sections end to end: picker thumbnails, variants and presets on the type, a Studio preview for section cards (`arrayItemPreviews`), and React components for the website (`<Sections>` and `blockComponents` in `separe/react`).
- "Add to field": a plugin's page lists its blocks and sections and adds one to a field after a dry run, also over HTTP and with the MCP tool `add_field_member`.
- New guide, [Custom blocks and sections](docs/extending/custom-blocks-and-sections.md), with the example plugin `examples/plugins/blocks-kit`.
- The Studio's top bar keeps the levels apart: the organization's **Projects** and **Settings** on the left, Help and **Server admin** (renamed from *Admin*) on the right, the same outside and inside a project.
- **Organization settings** are one click away for every member (**Settings** in the top bar, and the switcher's menu with **Members** and **All organizations**), under a normal page header.
- The visibility action explains itself to tokens: a private document a token was not granted is a `404` with a hint, and making a document private fails up front with `403 visibility_hides_document` when the caller could not read it afterwards.
- `separe-server storage move` carries the media folder tree between hosted and file mode, in both directions.

### Plugins
- **AI Assets** (`ai-assets`) 2.2.0 → 2.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.84.0/plugins/ai-assets/CHANGELOG.md))
- **Share images** (`og`) 2.7.1 → 2.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.84.0/plugins/og/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.8.0 → 2.9.0 ([changelog](https://github.com/separecms/separe/blob/v0.84.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.84.0](docs/releases/0.84.0.md)

## [0.83.0] - 2026-11-22

### Changed
- **Instructions in the Studio** at every level: Admin › AI › Instructions, Organization settings › AI instructions and Settings › AI › Instructions (with datasets and agents), showing what is inherited, locked, replaced, switched off or over budget; an editor checked with a live dry run, versions with a line diff and restore (TES-551).
- **Settings › AI › Effective prompt** shows what a model receives on each surface, part by part with its source and version, the cached prefix, the context of the newest message and what is left out and why; **Settings › AI › Agents** has the built-in assistant and actions agents (TES-551).
- Saved instructions are **Actions** in the Studio, and the assistant panel shows each answer's run steps (TES-551).
- **Instructions**, one layered model for "how to write and work here", replace the assistant persona, the house rules and AI context: levels instance, organization, project, dataset and agent; activations `always`, `auto` (by type, field or locale) and `on_request` (Agent Skills); lock, replace, versions, a 24,000-character budget and settings as code (TES-551).
- **One prompt compiler for every AI surface**: the assistant, AI actions, saved AI actions, automation steps, AI translation, plugins' `ctx.llm` and MCP agents get the same instructions in a fixed, cache-friendly order, with a preview that names the source of every part (TES-551).
- **The assistant runs on the agent runtime**: each turn is a run of the built-in `assistant` agent with durable steps, its tools come from the MCP tool registry, and every AI proposal is stored in one place, so a restart never loses one (TES-551).
- Dashboard **Customize** is a real edit mode: a tinted canvas of solid tiles that show each widget live, drag and drop by a handle (keyboard and screen readers included), Undo after removing, and a bar that keeps Cancel and Save on one line.

### Plugins
- **AI Assets** (`ai-assets`) 2.1.0 → 2.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.83.0/plugins/ai-assets/CHANGELOG.md))

[Detailed notes for 0.83.0](docs/releases/0.83.0.md)

## [0.82.0] - 2026-11-22

### Added
- **Folders in the media library.** Nested, virtual folders per dataset, with a tree, drag and drop, "Move to…", and MCP tools for agents.

### Changed
- Real photos and videos from Pexels for the Demo site: `separe-server demo media fetch` downloads and checks 28 photos and 7 videos (77 MB) into a cache outside the repository, with a PNG cut-out, WebP, AVIF and an animated GIF derived from them; the seed uses the cache when it is there (TES-550).
- The media library for agents and editors: bulk credit, licence and tags on up to 500 files (`update_assets`, the selection bar's **Credits**) and bulk deletes with the reference checks (`delete_assets`) (TES-542).
- Webhooks hear the media library: `asset.created`, `asset.updated`, `asset.replaced` and `asset.deleted`, one delivery per bulk call or replace, with the usual signing and filters (TES-544).
- A **Versions** tab on the asset detail lists the earlier files of a replaced file and restores one with a dry run, also over MCP (`restore_asset_version`) and HTTP (TES-545).
- Transcripts of audio and video: **Transcribe** on audio and video fields and the MCP tool `transcribe_asset`, through the project's OpenAI or OpenAI-compatible model; editable timed lines, captions in the player, search and WebVTT for `<track>` (TES-457).
- AI tags for images in the AI Assets plugin: suggestions an editor accepts, or applied at once, also for every new upload when a project turns it on (TES-549).
- **Settings › AI › AI may send files of private datasets** (off by default) now governs every AI feature that sends a file: alt text, AI focal points, image edits, AI tags and transcripts. Private files never leave the server.
- A basic image editor on the asset detail: rotate, flip, crop (free or 1:1, 4:3, 3:2, 16:9, 4:5, 9:16) and scale down, with a preview, saved as the file's next version through replace; also over MCP (`edit_image`) and HTTP (TES-547).
- AI Assets: **Edit with AI** in the image's AI tab, a preview you accept, saved as the image's next version (TES-547).
- Named image presets: `?preset=card` asks for a size set once in Settings › Media › Image presets, and "presets only" lets a small server refuse every other public parameter (TES-543).
- Near-duplicate warnings: an upload that looks like an image already in the library is named in the upload result, the asset detail and a library filter, with `list_similar_assets` for agents (TES-548).

### Plugins
- **AI Assets** (`ai-assets`) 2.0.0 → 2.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.82.0/plugins/ai-assets/CHANGELOG.md))

[Detailed notes for 0.82.0](docs/releases/0.82.0.md)

## [0.81.4] - 2026-11-22

### Changed
- The Studio assistant never loads an image from its answers, so a prompt injection cannot send data out through an image URL.
- Deleting a person deletes their assistant conversations at once, not after the AI log's retention.

[Detailed notes for 0.81.4](docs/releases/0.81.4.md)

## [0.81.3] - 2026-11-22

### Changed
- Check from outside on a server without a domain says IPv6 is not tested because the site address is an IPv4 address, instead of asking for an AAAA record for an IP address.
- The install script's `--purge` also deletes the images it pulled (Caddy and the `--with` extras) when nothing else uses them.

[Detailed notes for 0.81.3](docs/releases/0.81.3.md)

## [0.81.2] - 2026-11-22

### Changed
- Check from outside no longer shows a working IPv6 address as unreachable when the probe itself has no IPv6 (separe.dev's probe runs where IPv6 does not leave the machine).
- Check from outside asks `https://separe.dev/api/reach/` by default, the website's own address of the probe, without a redirect first (TES-399).

[Detailed notes for 0.81.2](docs/releases/0.81.2.md)

## [0.81.1] - 2026-11-22

### Changed
- **The analytics overview is fast over long ranges.** Over an instance of 10 busy projects (51 million requests) a year takes 0.5 s instead of 12.7 s, and one project's year 52 ms instead of 1 s.

[Detailed notes for 0.81.1](docs/releases/0.81.1.md)

## [0.81.0] - 2026-11-22

### Added
- **Benchmarks for the activity log and analytics** (`bench/activity.ts`, `bench/analytics.ts`).

### Changed
- **The activity log's filter bar and filtered totals are fast at a million events.** On SQLite the filter bar takes 1.8 s instead of 30 s and a filtered total about 0.1 s instead of 1.2 to 2.8 s; on Postgres 0.6 s instead of 1 s and 5 to 21 ms instead of 50 to 66 ms.
- The demo's Journal front page uses the Embed section, in the seed and the Next.js example.
- **Faster `separe-server` help and errors.** `separe-server --help`, `--version`, a command's `--help` and an unknown command answer in well under 0.1 s: the server's modules load only for a command that runs.

### Security
- **`separe/next`, `separe/next/live` and `separe/next/revalidate` are server-only.** The package exports them under the `react-server` condition; elsewhere each helper throws `SepareServerOnlyError` with the fix when it is used, so the real code never reaches a browser bundle. No new dependency ([Next.js](docs/guides/frameworks/nextjs.md#server-only-entry-points)).

[Detailed notes for 0.81.0](docs/releases/0.81.0.md)

## [0.80.0] - 2026-11-21

### Added
- **A widget catalogue for every dashboard.** The instance dashboard on All organizations (server health, backups, updates, disk and storage, organizations), the organization dashboard (members and invitations, usage per project) and the project dashboard (my drafts, quick links, this week in the calendar, tasks for you, API errors, project health, backups, content traffic, and SEO score, search insights and AI visibility from their plugins). Agents read every widget with `get_widget_data` ([Dashboards](docs/guides/dashboards.md#the-widgets)).
- **Customize your dashboards.** Add, remove, move and resize widgets and change their settings on the project, organization and instance dashboards; admins save a default, Reset returns to it. Agents do the same and read every widget's data (`get_dashboard`, `update_dashboard`, `get_widget_data`), and plugins add widgets on the same contract ([Dashboards](docs/guides/dashboards.md)).
- **The settings file carries form settings, AI settings, data retention and shared saved views**, never a secret.
- **This page in view filters.** `"@page"` is the page a linked view sits in, so one view shows the tasks of whichever project page links it; reference filters offer **This page** ([guide](docs/guides/notion-style-pages.md#this-page-and-the-blocks-own-filters)).
- **Linked views with their own filters and sort**, as in Notion: **Filter** and **Sort** in the block's header change the block, not the view.

### Changed
- A large import, restore or promotion no longer stops the server: the validation pass that follows runs in short chunks. At 50,000 documents on Postgres the longest wait is 56 ms instead of 16.7 s, and the pass takes 1.6 s.
- Imports, restores and promotions move the files of documents whose visibility they change, as edits do. A commit of more than 32,766 edits works on SQLite, and U+0000 is refused in names, ids, emails and labels.
- The baseline adds `dashboard_layouts` on both engines; recreate or reseed the demo and the test server. A plugin's `studio.dashboardWidgets` entry needs a server `dashboardWidgets` definition ([migration](docs/releases/0.80.0.md#changed)).
- **`separe-server migration run --url` freezes the dataset** while it writes, as a migration on the server does, and unfreezes it on failure and Ctrl+C.

### Security
- A page deleted and created again as another type in one write left its children with the visibility they had inherited from it.

### Plugins
- **AI visibility** (`geo`) 2.2.0 → 2.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.80.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.10.0 → 3.11.0 ([changelog](https://github.com/separecms/separe/blob/v0.80.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.7.1 → 2.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.80.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.80.0](docs/releases/0.80.0.md)

## [0.79.0] - 2026-11-21

### Added
- Database maintenance in Admin › Database › Maintenance, `separe-server database …` and MCP: optimize, analyze, integrity checks, incremental and full vacuum, rebuilding indexes, and Postgres `VACUUM FULL`, one action at a time per server, with estimates, the last run and an activity log entry.
- **Check from outside** on Admin › Site address: a probe on the internet fetches the server's check token over IPv4 and IPv6, so a cloud firewall or a stray `AAAA` record shows up before Let's Encrypt fails. Only on a click; the probe stores nothing.
- Any Separe server can be that probe (the new **Reachability probe** module, off by default).
- On Linux, installs without a domain give the IPv6 address its own certificate: Caddy runs on the host's network with `docker-compose.host-tls.yml`.
- **Full-text search.** Ranked, typo-tolerant search as you type, per language, with field weights, filters, facets and highlights: in ⌘K and the desk, for websites (`client.search`, `separe/search`), and for agents (`search_documents`). Built in on SQLite and Postgres ([Search](docs/guides/search.md)).
- Agents see who a page names: `read_page`, `query_view` and the rows of a view add `people` for person properties, under the profile rules (never an email; project tokens only what a public profile shows).
- The media library, the AI conversations and the backup history page with `page` / `pageSize` / `sort` / `order` like every other list.
- Fixes: `PATCH /v1/projects/:pid` checks everything before it saves anything and takes the site checks of `PUT …/sites`; quick taps on phone pickers; a signed-out visit to a new server goes straight to setup.

### Changed
- The baseline adds the search index tables on both engines; recreate or reseed the demo and the test server ([migration](docs/releases/0.79.0.md#changed)).

[Detailed notes for 0.79.0](docs/releases/0.79.0.md)

## [0.78.0] - 2026-11-21

### Added
- A Migrating section in the docs: one plan for every source (prepare, migrate with an agent, the CLI or a script, verify, cut over) and a page each for WordPress, Sanity, Notion, Markdown and static site generators, and other CMSes and spreadsheets.
- Sign in with a link sent by email (magic link): single use, 15 minutes, only in the browser that asked, with two-factor authentication when the account has it.
- Admin › Sign-in methods: email and password and the magic link, each with a switch; sign-in with links only once nobody can be locked out, and `separe-server sign-in on password` as the way back.
- "Confirm it's you": one step-up confirmation for every sensitive change (the password, a two-factor code, a link by email or a recent sign-in), so an account without a password can restore a backup from the Studio.

[Detailed notes for 0.78.0](docs/releases/0.78.0.md)

## [0.77.0] - 2026-11-20

### Added
- **Comments travel with snapshots and Copy to another server.** A restore brings back the comments of the documents it restores; exports never hold them ([guide](docs/guides/comments.md#backups-restores-and-copies)).
- **Delete forever** in the comments panel's Trash tab for project admins, and open-thread counts on calendar entries and timeline rows.
- One-click unsubscribe on every email a person can turn off, and a daily digest that collects mentions, replies, approvals and Inbox assignments into one email a day.
- New emails: a webhook failing for 24 hours, an approval reminder a day before it times out, a Separe release with security fixes, and on install-script servers a certificate about to expire or a site address that no longer points at the server.
- Organization settings › Email lists the organization's own mail (invitations and notices) for its administrators, also over HTTP and MCP.
- Linked views: a page shows a view of another database in its text (a table, a board, a calendar…), read with the reader's own access, with Open to the full view.

### Changed
- **A deleted account's comments stay**, shown as "Former member", without email, mention or notification.
- The database header (cover and description) belongs to the type, the same in every view, as in Notion; `set_database_header` and `GET`/`PATCH …/types/:type/header` read and change it.

[Detailed notes for 0.77.0](docs/releases/0.77.0.md)

## [0.76.0] - 2026-11-20

### Added
- **Comments** (a new optional module, off by default). Private threads on a document, a field or a block, with replies, `@mentions` of people who can read it, resolve and reopen, and a comment Trash ([guide](docs/guides/comments.md)).
- **Notifications for comments.** A bell in the project bar with your mentions and replies, comment emails you can turn off in Account › Notifications, and open-thread counts in the document list.
- **Agents review by commenting.** MCP tools to list, add, edit, resolve, trash and restore comments, as the person an agent acts for.
- Every email Separe sends is listed in the new Emails reference, with the conventions new notifications follow; subjects, links and recipients were reviewed and fixed.
- New emails people expected: an approval waiting in Tasks, a failed scheduled publish, a token that expires within 7 days, the server disk almost full, and an organization quota near its limit.
- Account › Notifications (and `get_my_notifications` / `update_my_notifications` for your own agent) turns each kind of email about your work off or on.
- Dataset freeze: a read-only switch per dataset (Studio, API, MCP) that every write path respects; Promote, restore, Copy to another server and migrations freeze what they rewrite while they run.
- Project settings as code: `separe project settings pull|diff|push` and the MCP tools `export_project_settings` / `import_project_settings`, one reviewable file with a project's settings, plugin options, roles and webhooks, never a secret.
- `ctx.jobs` for plugins: durable background jobs with retries and backoff, recurring jobs and cancel, run as the caller that scheduled them.
- Calendar, timeline, map, chart and form layouts for every type's views: drag documents to another day or along a timeline (a draft edit), pins on a map, counts and sums as bars or a line, and a form that creates documents.
- The database header: **Add cover** and **Add description** on each view, edited in place.
- `upsert_view` and `query_view` take the new layouts; `query_view` answers a chart's grouped numbers and a calendar's or timeline's documents in a range of days.

[Detailed notes for 0.76.0](docs/releases/0.76.0.md)

## [0.75.0] - 2026-11-20

### Added
- Bulk actions in the document list: select documents, then publish, unpublish, add to a release, set a field, run a saved AI instruction or move them to the Trash, with a check that shows what changes and what is skipped and why.
- `POST /p/:projectId/v1/data/bulk/:dataset` and the MCP tool `run_bulk_action`: one action on up to 500 documents, a per-document dry run and per-document results.

### Changed
- Owner decisions on the TES-450 review (TES-532): published URLs of a public dataset are the same for every caller, organization tokens get a rate limit, and the GEO plugin is called "AI visibility" in the Studio.
- Plugin tools with a read permission run read-only, and the agent policies hold the ones that may write; a forced asset delete needs write access to every type that uses the asset.
- The field option `translatable` is removed (use `options.translate`).

### Plugins
- **AI visibility** (`geo`) 2.1.1 → 2.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.75.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.7.0 → 2.7.1 ([changelog](https://github.com/separecms/separe/blob/v0.75.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.9.1 → 3.10.0 ([changelog](https://github.com/separecms/separe/blob/v0.75.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.75.0](docs/releases/0.75.0.md)

## [0.74.0] - 2026-11-20

### Changed
- An admin OAuth connection no longer holds admin changes for approval by default. **Ask me before admin changes** on the consent screen turns it on.

### Fixed
- Review of backups, modules, updates, the server CLI, the install script and Docker (TES-450): a command-line restore lists its archives again, the Docker restore commands work, expired firewall bans are deleted while the module is off, and email retries keep their headers.
- The end-to-end review of the web area (SEO, share images, GEO, redirects and routing, the SDK, the client CLI) closed permission gaps and fixed broken details.

### Security
- The email log masks the recipients of messages the caller may not read, and pushes to a project's backup store can no longer fill the server's disk.
- **Agent approvals cannot be skipped** through organization routes over HTTP or through `call_api` upserts, CSV imports, clean-ups, calendar moves, project deletion and OAuth grant revocation.
- **Tasks and the activity log follow the reader's access**: held tool calls by dataset and type, and no stored email addresses for `activity:read` tokens without `admin` in exports, the live stream, facets and archives.
- Content review (TES-450): forms, translation jobs, the Structure and asset deletes no longer show or break private documents, form settings or people's emails for callers who may not read them.
- Page trees: a move that breaks `maxDepth` is refused for draft-only writers too.

### Plugins
- **GEO / AI SEO** (`geo`) 2.1.0 → 2.1.1 ([changelog](https://github.com/separecms/separe/blob/v0.74.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.9.0 → 3.9.1 ([changelog](https://github.com/separecms/separe/blob/v0.74.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.7.0 → 2.7.1 ([changelog](https://github.com/separecms/separe/blob/v0.74.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.74.0](docs/releases/0.74.0.md)

## [0.73.0] - 2026-11-20

### Added
- **`SEPARE_DATABASE_CA`**, the Postgres CA certificate as text, and **`SEPARE_TRUSTED_PROXIES=fly` / `digitalocean`**, which read the visitor's address from `Fly-Client-IP` and `do-connecting-ip`.

### Changed
- **The Docker image builds and runs on every hosting platform** (TES-529): any builder (no BuildKit features), no `VOLUME`, the platform's `PORT`, and a volume mounted as `root` is given to the server's own user. Railway and DigitalOcean App Platform build from the repository again.

[Detailed notes for 0.73.0](docs/releases/0.73.0.md)

## [0.72.0] - 2026-11-20

### Added
- **Hosting platform guides.** Easypanel, CapRover, Fly.io, Render, Railway and DigitalOcean App Platform, next to refreshed Coolify and Dokploy pages, with an overview of what each platform supports ([Hosting platforms](docs/self-hosting/platforms/README.md)).
- **`schedule.failed` and `profile.updated` webhooks**, and failed schedules wait in Tasks for the person who scheduled them.

### Changed
- **MCP tools refuse arguments they do not have** (TES-526): `400 invalid_arguments` names them and lists the tool's own, instead of ignoring them.
- **Revision history's days and kept revisions change only on Settings › Data retention** (`PATCH …/retention`, new `historyKeepLast`); `PATCH /v1/projects/:pid` keeps them (TES-527).
- The desk's document list loads about a quarter of the code it did on its first paint, and the Notion-style flat page sidebar uses the document list's rows (TES-527).
- Removing a site with `force` moves its per-site singletons to the Trash (adding the site back restores them); translation sync copies `_sites`; an edit with an empty patch writes nothing.

### Security
- **Tokens with an agent policy write over MCP only**, so the HTTP API cannot skip an approval, and "Ask before publishing" also holds asset metadata edits ([migration](docs/releases/0.72.0.md#changed)).

[Detailed notes for 0.72.0](docs/releases/0.72.0.md)

## [0.71.0] - 2026-11-20

### Added
- **List and Gallery views** (TES-522): compact rows with a few properties, and cards with a cover image and a card size. `upsert_view` takes `layout: "list" | "gallery"`, `cover` and `cardSize`.

### Changed
- **Every type's document list is its saved views** (C14): view tabs, **+ Add view**, filters, sort and properties in the desk pane, compact title-first rows while the pane is narrow, and **Open full width** for the view itself.
- One type scope for roles, tokens and agent credentials: `types: { read, write }` replaces `allowedTypes`, `readTypes` and `privateTypes` (breaking for API and MCP clients).
- One read rule: every reader asks `canRead` / `canReadType`; the Studio edits the scope with one read and write choice per type.
- **The analytics request log filters with the one grammar of analytics and activity** (TES-517 B17): its duration, query, request id and error code are dimensions (`ms=200..`, `fingerprint`, `requestId`, `error`), and who sent a request is `actor` and `actorKind`, as in the activity log.
- **A project's log retention changes only on Settings › Data retention** (`PATCH …/retention`, MCP section `retention`); the activity, analytics, email and AI settings show the days and keep them.
- One table in the Studio: every list of records uses the shared table, with checkbox selection (Shift-click for a range) where a list has bulk actions.
- The firewall's recent events and the email suppressions are paged tables like the other logs; the hand-built "nothing here" boxes are the one empty state.

### Fixed
- Automation run logs and an existing analytics request log are cleaned up while their module is off.
- The Next.js example no longer shows a page's JSON-LD twice. The SEO guide now says to render JSON-LD inside an element, not directly in `<body>`.
- The SEO page says "SEO" once, and its tab strip shows on phones that more tabs follow.

### Plugins
- **SEO** (`seo`) 3.8.0 → 3.9.0 ([changelog](https://github.com/separecms/separe/blob/v0.71.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.71.0](docs/releases/0.71.0.md)

## [0.70.0] - 2026-11-19

### Added
- One **SEO** page in the sidebar (Insights) with the tabs Audit, Search insights, AI visibility and Share images; the four plugins stay plugins, and any plugin tool can be a tab of another (`parent`).
- Plugin options are set per project; Admin keeps only a plugin's API keys, providers and server limits (`instanceOnlyOptions`), and the server's defaults come from the `separe.config.*` entry.
- Saved AI instructions and AI context are part of the AI module: the ✨ menus list them, Settings › AI keeps the brand voice and glossary, agents use `list_ai_instructions`, `upsert_ai_instruction`, `run_ai_instruction` and `delete_ai_instruction`, automations the step `ai.instruction`. The AI Assist plugin is gone.
- Settings › AI › Usage is the one AI usage view: saved instructions show as their own feature, plugins by name.
- Schema conditions work as in Sanity: `hidden`, `readOnly` and `validation.required` take `true` or a condition; `conditions`, `requiredIf` and `readOnlyIf` are gone.
- Translation memory and XLIFF are removed; AI translations follow the project glossary.
- File mode answers the whole content store contract, and one section of its guide lists what it does not support.

### Changed
- **One archive format.** The dataset export takes a selection (`ids`, a GROQ-lite `query`, `references`) and replaces the items JSON; its documents import into a dataset through the write pipeline ([migration](docs/releases/0.70.0.md#changed)).
- **Calendar** entries are coloured by status; saved calendar views are gone; iCal feeds are listed and revoked in the Subscribe dialog.
- **No form or automation templates.** New form and New automation start empty; agents adapt the examples in the `separe-admin` and `separe-automations` skills.
- **Analytics has four tabs** (Overview, Requests, Queries, Usage). Requests groups by any dimension and has a Live switch; alert rules are in the analytics settings. Debug capture and request replay are removed: headers and bodies are never stored.
- **Deploy hooks are webhooks.** Presets for Vercel, Netlify, Cloudflare Pages and GitHub Actions, and a wait for more changes (`debounceSeconds`); the `deploy-hooks` plugin is gone. "Deploy to another server" is now **Copy to another server**.
- **Backup targets** are local, S3, SFTP, FTP/FTPS, rclone, another Separe server and git (file mode). WebDAV and SMB are rclone recipes.

### Plugins
- **AI Assets** (`ai-assets`) 1.6.0 → 2.0.0 ([changelog](https://github.com/separecms/separe/blob/v0.70.0/plugins/ai-assets/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 2.0.0 → 2.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.70.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.6.0 → 2.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.70.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.7.0 → 3.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.70.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.6.0 → 2.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.70.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.70.0](docs/releases/0.70.0.md)

## [0.69.0] - 2026-11-19

### Added
- Admin › AI › Use for: the assistant and translation can each have their own models next to the default chain (`purposes`).
- **Breaking:** instance routes live under `/v1/instance/`, MCP tools follow one naming rule (16 renamed), and each SDK helper has one entry point.
- `separe api <METHOD> <path>` calls any HTTP route from the CLI; the commands that only called one route are gone.
- **`separe-server modules list | on | off`**, to switch a module on the server itself, for example the firewall after a lockout.

### Changed
- **Breaking:** the DeepL translation provider is gone. Translation jobs run with the server's AI or an agent over MCP; the default is AI when the project can use it ([migration](docs/releases/0.69.0.md#changed)).
- Activity is recorded where the change is made: an agent over MCP leaves the same events as the HTTP API.
- Analytics and the activity log share one filter grammar.
- **Breaking:** a database made by Separe 0.68 or older cannot be upgraded; start with a new one ([migration](docs/releases/0.69.0.md#changed)).
- **The database schema is one file per engine.** The 108 numbered migration files became `000_baseline.sql` for SQLite and for Postgres, with the same schema as before.
- **Breaking:** Settings with a home in the Studio have no environment variable. The LLM, email, sessions, modules, plugins, the base domain, cache defaults and the Meta token are set in the Studio, over the API or by an agent ([migration](docs/releases/0.69.0.md#changed)).
- **Breaking:** One switch for modules and plugins. Every level stores and takes `{ "<name>": true | false }`; the `{ "enabled": [...] }` lists are gone ([migration](docs/releases/0.69.0.md#changed)).
- **Breaking:** project settings keep languages only in `settings.i18n`; the keys `locales`, `defaultLocale` and `fallbacks` are gone, and a site's languages are `sites[].i18n` ([migration](docs/releases/0.69.0.md#changed)).
- **One Data retention page.** Settings › Data retention lists every log of a project with how long it is kept, and the days are edited there.
- **Breaking:** the setup wizard asks only for the token, the account and the site address; `GET /v1/instance/setup` has one step and a checklist ([migration](docs/releases/0.69.0.md#changed)).
- **One Connect an agent dialog and one command palette** everywhere in the Studio; the token dialog asks what a token is for.

### Plugins
- **AI Assets** (`ai-assets`) 1.5.0 → 1.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.69.0/plugins/ai-assets/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.8.0 → 2.0.0 ([changelog](https://github.com/separecms/separe/blob/v0.69.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.5.0 → 2.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.69.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.6.0 → 3.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.69.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.5.0 → 2.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.69.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.69.0](docs/releases/0.69.0.md)

## [0.68.0] - 2026-11-18

### Changed
- **A smaller MCP surface.** The default tool list is 30 tools and 40 KB (was 37 and 55 KB); 249 built-in tools instead of 286. One tool with a flag or a `scope` replaces on/off pairs and project/instance twins.
- **Breaking:** one settings model for agents. `get_settings` / `update_settings` take `scope` (project, organization, instance) and replace 17 settings tools; the `locales` section and `PUT …/locales` are gone ([migration](docs/releases/0.68.0.md#changed)).
- **Breaking:** one paging contract. Lists always answer one page (`page`, `pageSize`, `sort`, `order`, `total`); `limit`, `offset` and cursors are gone where paging exists; twin and alias routes are removed ([migration](docs/releases/0.68.0.md#changed)).
- Presentation, email providers and server backups are part of the core, not modules: eight modules are left.
- The three example plugins moved to `examples/plugins/`; the plugin API has one version and three fewer extension points.
- **Breaking:** code that upgraded data of older versions on read is gone; a database created by an earlier version must be seeded again ([migration](docs/releases/0.68.0.md#changed)).
- **Saved views live in one place:** one table, one route set (`/v1/views/:kind`) and one MCP tool trio for database views, calendar views and the saved filters of the activity log and analytics.
- API rate limits are sliding windows, and a live activity stream drops a reader that stops reading.
- **A simpler Studio.** Project Settings has 12 sections instead of 21, modules and plugins are one page at every level, and the editor header is one row on phones.
- **Inspect and one Filter.** JSON and How to get open from the document menu (Inspect), and a document list has search, one Filter button and New.
- **Breaking:** old Studio addresses from before 0.35 no longer redirect, and the email log, activity settings and map settings have new addresses ([migration](docs/releases/0.68.0.md#changed)).

### Removed
- **The import of documents deleted before 0.40 into the Trash.** The content write pipeline was restructured inside, with no change for users ([details](docs/releases/0.68.0.md#removed)).

### Plugins
- **AI Assets** (`ai-assets`) 1.4.0 → 1.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/ai-assets/CHANGELOG.md))
- **AI Assist** (`ai-assist`) 1.3.0 → 1.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/ai-assist/CHANGELOG.md))
- **Deploy hooks** (`deploy-hooks`) 1.7.0 → 1.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.7.0 → 1.8.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.4.0 → 2.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.5.0 → 3.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.4.1 → 2.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.68.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.68.0](docs/releases/0.68.0.md)

## [0.67.1] - 2026-11-18

### Changed
- A project always opens on its Dashboard, also after sign-in and from a bare project link.

[Detailed notes for 0.67.1](docs/releases/0.67.1.md)

## [0.67.0] - 2026-11-18

### Changed
- **A deleted document leaves its schedules and open releases.** Pending schedules are cancelled, and publishing a release no longer creates the document again. A restore from the Trash puts it back into the releases that are still open.
- **The organization and project dashboards are simpler.** One order of importance, every number shown once, two columns on a desktop and one on a phone.

### Fixed
- **A plain value set on a localized field keeps the other languages.** `set: { "title": "Hello" }` changes the default locale only.

[Detailed notes for 0.67.0](docs/releases/0.67.0.md)

## [0.66.1] - 2026-11-18

### Changed
- The demo's pages can be made private one by one, like its posts.

### Fixed
- **The edit action guards concurrent edits and changes one draft.** `ifRevisionId` works on drafts, and a `query` in its patch no longer reaches other documents.
- Malformed queries, params and transaction ids in writes answer `400` with a hint instead of `500`.

### Security
- **Reports and history stay inside your read scope.** The translation matrix, locale coverage, the issues report and old revisions no longer show private documents or types a role cannot read.

[Detailed notes for 0.66.1](docs/releases/0.66.1.md)

## [0.66.0] - 2026-11-18

### Changed
- Document lists mark the documents that hold data the schema does not describe.

[Detailed notes for 0.66.0](docs/releases/0.66.0.md)

## [0.65.2] - 2026-11-18

### Changed
- A data clean-up also cleans published versions that were already invalid, as long as it adds no new error.
- Input focus rings in the document editor show in full again instead of being cut off at the sides.

[Detailed notes for 0.65.2](docs/releases/0.65.2.md)

## [0.65.1] - 2026-11-18

### Changed
- A country field with an unknown stored code keeps its own input again ("Unknown code", replaceable in place).
- The demo shows the data integrity check: one post keeps two fields from an older schema (TES-514).

[Detailed notes for 0.65.1](docs/releases/0.65.1.md)

## [0.65.0] - 2026-11-18

### Added
- **Data integrity check (TES-514).** Separe shows what stored documents hold that the schema no longer describes: unknown fields, wrong types, list items of removed types, options that are gone, documents of a removed type and missing references. In the document editor, the Schema screen, Admin › Health, `separe doctor`, the CLI, the API and over MCP.
- **Clean up on request, with a dry run.** Remove or move an unknown value in the editor, or clean up a whole type per kind. Every change is a history entry; nothing is removed on its own.

### Changed
- The review before a schema save, and `separe schema diff`, say how many stored documents the change leaves with data the schema does not describe.
- **The type builder has a new layout.** One compact header with the tabs Fields, Settings, Preview and Code; a dense list of fields grouped by tab; a field's settings open in a panel only when you select one.
- A read-only builder (a schema managed in code, a plugin's type) shows every value as text, and a bar at the bottom counts the unsaved changes of an editable one.
- **Admin › Users › a user has tabs** (Overview, Profile, Access, Security, Sessions, Danger zone) under a compact header with the key facts and an Actions menu; the open tab is in the address.
- **The profile editor explains who sees each field**: "Everyone (websites)", "Your team", "Only you and admins", with "Who sees this?" above the grouped fields; Account › Profile and Admin › Users share it.
- **Breaking:** the basic profile fields `locale` (Language) and `timeZone` (Time zone) are removed. Add a custom profile field where a project needs one.

[Detailed notes for 0.65.0](docs/releases/0.65.0.md)

## [0.64.1] - 2026-11-18

### Added
- Files that could not follow their document's visibility are retried on their own, and Admin › Health and `separe doctor` show them: a library file of a private document no longer stays public unnoticed.
- A storage that does not answer no longer blocks the later file moves of a dataset.
- A step-by-step guide to move an existing Postgres database to the `C` collation; `separe doctor` names a database that is not on it.

[Detailed notes for 0.64.1](docs/releases/0.64.1.md)

## [0.64.0] - 2026-11-17

### Added
- **Mentions and links to documents in rich text.** Type `@` to mention a page, a post or an author with its live title, or link a phrase to a document or to one block of it ([Connected pages](docs/guides/notion-style-pages.md#connected-pages)).
- **Backlinks and two-way relations.** Every document lists what links to it, and a reference field with `inverse` shows on the other document too, without storing anything twice.
- **Publishing calendar** (a new optional module, off by default). Scheduled publishes, releases, planned drafts and published content by day, as a month, a week or a list, with filters, colours and saved views ([guide](docs/guides/calendar.md)).
- **Plan on the calendar.** Drag an entry to another day to reschedule it, plan a draft on an empty day, and see the days with nothing planned.
- **Calendar for agents and calendar apps.** MCP tools with a dry run, and a private iCal feed per person that you revoke in Account.

### Changed
- **The `marks` and `annotations` settings of `block` are refused.** Nothing read them; link kinds are set with `options.links` ([migration](docs/releases/0.64.0.md#changed)).

### Fixed
- **Relations stay fast on large datasets.** A column, a sort or a filter on the other side of a relation no longer fails with `query_too_expensive` once a type holds a few thousand documents.

### Security
- **Calendar feeds end with your other sessions:** sign out everywhere, a password change or reset, 2FA and an administrator ending the sessions revoke them.
- **The public schema no longer names private types as link targets.** `schema.json` and `llms.txt` listed them in `options.links.internal.to`.

### Plugins
- **GEO / AI SEO** (`geo`) 1.6.0 → 1.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.64.0/plugins/geo/CHANGELOG.md))
- **SEO** (`seo`) 3.4.1 → 3.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.64.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.64.0](docs/releases/0.64.0.md)

## [0.63.0] - 2026-11-17

### Added
- **Admin › Users filters by project and organization.** Searchable filters that take several projects or organizations, kept in the address so a filtered list can be shared, and an **Organizations** column that counts and names each person's organizations.
- **Postgres in development and in the gates.** `npm run dev:pg` develops on Postgres, `npm run test:pg` and `scripts/gates.sh --postgres` run the unit tests and the Studio specs on it.

### Changed
- **Two new indexes** for large instances, and a new Compose Postgres volume is created with the `C` collation.
- **The agent skills follow the last releases.** New projects start live, trusted proxies, webhook headers, plugin settings screens and licenses, the Inbox work queue, "How to get this content", the CSV import for migrations, the `rename_field` conflict rule and the breaking changes of 0.55 to 0.62 for upgrades; each skill states the version it is written for.
- **Breaking:** Pages inherit visibility from their parent pages. A private page makes the pages below it private, unless a page has its own setting ([migration](docs/releases/0.63.0.md#changed)).
- **Files follow their document.** Private files become library files when their document becomes public; library files only private documents use become private.

### Fixed
- **A least-privilege Postgres role could not connect**, and the Trash, Activity and Profiles lists asked the database once per row ([details](docs/releases/0.63.0.md#fixed)).
- **A release with a version whose file had moved could not be published**, and every POST of the instance waited while any file move was running ([details](docs/releases/0.63.0.md#fixed)).

### Security
- **A page that only exists in a release, under a private page, was readable without the grant** in the release's perspective and lists ([details](docs/releases/0.63.0.md#security)).

[Detailed notes for 0.63.0](docs/releases/0.63.0.md)

## [0.62.0] - 2026-11-17

### Added
- **Type builder: drag between groups, type options, nested renames.** Fields move between lists by drag or keyboard, the type's options are edited in plain words, and saved fields inside groups and lists rename with their values.
- **Reusable groups can be included.** `include: ['seoFields']` on a document type spreads a group's fields into the type; a change to the group reaches every type that includes it.
- **Two people cannot overwrite each other's type.** The builder warns when the saved type changed under an open draft and offers reload or merge; agents pass `ifVersion` to `upsert_type`.
- **User profiles (a new module, off by default).** Everyone in the Studio gets a profile with a picture, display name, title, bio, pronouns, links, language and time zone, and chooses who sees each field: the website, the team, or only themselves. Turn it on with `SEPARE_MODULES=profiles` or in Admin › Modules.
- **Custom profile fields and author pages.** A project adds its own profile fields in the schema or the type builder, with every field type. Author documents link to their person, so websites show public profiles and author archives: `profile->` in GROQ, the profile routes, MCP tools and Next.js helpers.

### Changed
- **The engine is under the AGPL only.** The MIT `separe` package no longer ships the query engine, schema validation or the type generator; it is a third smaller.
- **Breaking:** `separe/local` is now `@separecms/server/local`, and `separe typegen` in a website reads the schema deployed on the server ([migration](docs/releases/0.62.0.md#changed)).

### Fixed
- **`rename_field` never merges two fields.** A rename onto a name that is already in use is refused before anything is written; before, the old field's values were dropped where both were set.

### Plugins
- **GEO / AI SEO** (`geo`) 1.5.0 → 1.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.62.0/plugins/geo/CHANGELOG.md))

[Detailed notes for 0.62.0](docs/releases/0.62.0.md)

## [0.61.0] - 2026-11-17

### Added
- **The Inbox is a work queue.** Assign submissions to a team member (they get an email), set a follow-up date, write internal notes and filter **Assigned to me** or **Follow-up due**; the new automation trigger `inbox.assigned`.
- **Smarter views and CSV.** View filters take **Me**, dates relative to today (`within` this week, last 30 days) and OR groups, and anyone can keep personal views. Export any view or type as CSV and import CSV files with a column mapping, a check of every row and updates by a unique field (upsert, also over HTTP, MCP and as the automation step `content.upsert`).
- **Run automations from ⌘K.** Manual automations start from the command palette, with their inputs.

[Detailed notes for 0.61.0](docs/releases/0.61.0.md)

## [0.60.0] - 2026-11-17

### Added
- **Decide what is logged.** Activity categories, agents' reads and the request log's reads and agents per project, within instance logging limits (Admin › Activity › Limits).
- **Saved filters and more filters** in Activity and Analytics: IP address, the kinds of tokens, automations, plugins and "admin as user", on the Studio, HTTP and MCP.
- **How to get this content.** Every document, list, database view and taxonomy in the Studio shows how a website or an agent reads it: the GROQ, the URL, the token it needs and copy-ready code for the SDK, Next.js and MCP.
- **See as another user.** An admin uses the Studio exactly as a chosen person sees it, read-only by default, time-limited and recorded in the activity log ([Access control](docs/guides/access-control.md#see-as-another-user)).
- **Stay signed in after a site address change.** The **Open** link carries a one-time sign-in for the new address.
- **Type builder in the Studio.** Edit a type's fields visually: a searchable palette, drag and keyboard reorder, nesting, settings in plain words, a live form preview, undo, safe renames and a review before saving.
- **Taxonomies and reusable field groups in a few clicks**, and, with the AI module on, **AI proposals** for a new type or more fields, reviewed in the builder.

### Changed
- The demo seed has two or three people for every role of the Demo site, the Demo organization and Acme Agency, with portraits, posts, reviews and German drafts under their own names, a disabled account and two open invitations ([The demo project](docs/getting-started/demo.md#logins-and-tokens)).
- **Emails look right in Outlook, Gmail and Apple Mail**, in dark mode and on 320 px phones; analytics alerts get the same layout ([Email › The email layout](docs/self-hosting/email.md#the-email-layout)).
- **Admin › Tokens says what an instance token is,** what its two scopes do and which token fits which job, with a link to the guide.
- A member's actions in **Settings › Members** are in one **⋯** menu (See as this user, Remove from project).
- **Breaking:** a Next.js site behind a proxy that passes the public host only in `X-Forwarded-Host` sets `trustForwardedHost: true` ([migration](docs/releases/0.60.0.md#changed)).
- Upgrades (install script and `separe-server upgrade`) back up the databases with a server backup archive.

### Fixed
- Write routes that recorded nothing (translation, redirects, views, structure, languages, dictionary, schema owner, forms, plugins per project, instance firewall bans, OAuth consent, backups) and data exports (form submissions, analytics, snapshot downloads) are now activity events.
- **Dataset promotion, imports with notify and Inbox status changes reach live updates and the activity log**, and SES accepts sender names with accents.
- **Schema regexes no longer time out on a busy server.** The 25 ms limit counts CPU time, and simple patterns run without a clock.
- The SEO analysis reads only the analysed language and the visible sections, `missing_translation` follows the languages of the document's sites, and the page-tree picker stars the primary page.
- The site address check works behind Coolify, Dokploy and other proxies that redirect to HTTPS, and the wizard offers the skip options.

### Security
- **The Next.js proxy picks the site by `Host`.** `createSepareProxy()` trusted `X-Forwarded-Host`, which any visitor can set to get another site's pages; `trustForwardedHost: true` reads it behind a proxy you run.

### Plugins
- **SEO** (`seo`) 3.4.0 → 3.4.1 ([changelog](https://github.com/separecms/separe/blob/v0.60.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.4.0 → 2.4.1 ([changelog](https://github.com/separecms/separe/blob/v0.60.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.60.0](docs/releases/0.60.0.md)

## [0.59.0] - 2026-11-17

### Added
- **Instance tokens.** Service credentials for the whole server without a person: `read` reads every project's content, `ops` reads health, metrics and backups (Admin › Security › Tokens).
- **Closed-source plugins and a commercial license.** A plugin that uses only the plugin API can have any license, and a commercial license is available when the AGPL does not fit ([License](docs/getting-started/license.md)).
- **Plugin settings explain themselves.** Every screen says what the plugin does, where its results show and links its guide; settings get plain words, "Why it matters", recommended values and the right inputs (picture cards, sliders with units, colour pickers showing the colour in use, font specimens, grouped type lists).
- **Live previews on settings pages.** Share images shows a sample card with your unsaved template, colours and fonts, on the server-wide page too.
- Signed URLs of private images take image transform parameters, and the MCP tool `get_asset` returns a signed URL for a private file.

### Changed
- **The demo's SEO audit shows a strong, believable result.** Every page, post and topic of the Demo site has a meta title, a meta description and a focus keyphrase, in English and German where the content is translated, and the main pages and posts have enough text for the analysis. The main site's audit goes from an average of 57 with no good pages to 94 with 36 of 38 good; a few pages keep honest suggestions.
- **Breaking:** Separe is now under the AGPL, with an MIT client. The server, the Studio and the first-party plugins are `AGPL-3.0-only`; the `separe` package, `create-separe`, the client skills and the Next.js example stay MIT ([migration](docs/releases/0.59.0.md#changed)).
- **Destructive CLI commands need `--yes` (breaking).** `backup delete`, `backup prune`, `history prune`, `dataset import --mode replace`, `dataset promote --delete-missing` and the other commands that delete or overwrite data ask on a terminal, and stop with exit code 1 without one. Cron jobs and CI steps add `--yes`.
- **The CLI checks every flag.** An unknown flag is an error that names the closest flag, a command group without a subcommand exits 1, and help and messages name commands `separe <command>`.
- **Breaking:** Trusted proxies. `SEPARE_TRUSTED_PROXIES` replaces `SEPARE_TRUST_PROXY`; forwarded headers are ignored unless the proxy is listed ([migration](docs/releases/0.59.0.md#changed)).
- **New projects start editable in the Studio.** Projects created in the Studio, over the API, by an agent or with `separe init` are edited live; a website that keeps its schema in code just runs `separe schema deploy`, and the first deploy makes the code the owner (no `--takeover` while nothing was modeled live).
- **A new, blank document starts quiet.** It no longer shows "Required" on every empty field; a field shows its error once you edit it, and all errors show when you click Publish or open Validation.

### Fixed
- Colour settings showed `#ff8800` as an example instead of the colour actually used.
- One queued deploy per dataset, share cards that wait for their image, GEO answers 304 first and rate-limits forged crawler hits, `getDocuments` with any number of ids, `upgrade` on Windows.
- **Private images show everywhere in the Studio.** Galleries, page covers, previews, lists, the page tree and pickers load images of private documents through short-lived signed URLs, sized for the thumbnail.
- **Release notes keep working links.** Links in the detailed notes and the changelogs point at the right page, and a release with a broken link stops before it writes anything.
- **Form submissions** appear in Activity (without title, IP or user agent) and in live updates, and a rate-limited post is refused before its upload is read.
- **Large clean-ups no longer stall the server.** History retention works in pages, and erasing many submissions reads their transactions once.
- **Studio follow-ups from the 0.55 review:** names instead of ids in Backups history and activity sentences, field titles in the Validation panel, honest Updates before the first release, "Your role cannot open …" for hidden screens, Members at 375 px, one date format in the Trash, and a 25 % smaller form chunk.

### Security
- Signed URLs of private files are bound to the asset's own id, a write with thousands of values for one slow schema regex no longer holds the server, and a server that still sets the removed `SEPARE_TRUST_PROXY` says so at start and in `separe-server doctor`.
- **Automation secrets go only to their hosts**, a run-as owner who leaves pauses the automation, and webhook headers are encrypted and write-only.
- **Schema regexes run with a time limit**, so a careless pattern cannot stall the server on a form submission or a write (`regex_timeout`).
- The Help pages no longer serve the project's `TODO.md`; AI-generated attributes cannot write to the object prototype.

### Plugins
- **AI Assets** (`ai-assets`) 1.3.0 → 1.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/ai-assets/CHANGELOG.md))
- **AI Assist** (`ai-assist`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/ai-assist/CHANGELOG.md))
- **Automation steps (example)** (`automation-step-example`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/automation-step-example/CHANGELOG.md))
- **Color palette** (`color-palette`) 1.3.0 → 1.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/color-palette/CHANGELOG.md))
- **Deploy hooks** (`deploy-hooks`) 1.6.0 → 1.7.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.4.0 → 1.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.3.0 → 2.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/og/CHANGELOG.md))
- **Reading time** (`reading-time`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/reading-time/CHANGELOG.md))
- **SEO** (`seo`) 3.3.0 → 3.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.3.0 → 2.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.59.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.59.0](docs/releases/0.59.0.md)

## [0.58.0] - 2026-11-17

### Added
- **Plugins declare their settings pages** in the manifest (`settings`: instance or project pages, fields or titled sections of the options schema, or a custom Studio component), with Reset, "Set in code" locks, masked secrets, a save bar and an unsaved-changes guard; every bundled plugin declares its pages.
- **Agents read and change plugin settings one page at a time:** `get_plugin_settings` and `update_plugin_settings` in projects, `get_plugin` and `set_plugin_options` with `page` for the server.

### Changed
- **A plugin's settings have their own screens, apart from its detail page.** Once a plugin is on, Admin lists it under **Plugin settings** in the sidebar (server-wide values), and each project lists it under **Settings › Plugin settings** (the project's values).

### Plugins
- **AI Assets** (`ai-assets`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/ai-assets/CHANGELOG.md))
- **AI Assist** (`ai-assist`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/ai-assist/CHANGELOG.md))
- **Automation steps (example)** (`automation-step-example`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/automation-step-example/CHANGELOG.md))
- **Color palette** (`color-palette`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/color-palette/CHANGELOG.md))
- **Deploy hooks** (`deploy-hooks`) 1.5.0 → 1.6.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.3.0 → 1.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.2.0 → 2.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/og/CHANGELOG.md))
- **Reading time** (`reading-time`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/reading-time/CHANGELOG.md))
- **SEO** (`seo`) 3.2.0 → 3.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.2.0 → 2.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.58.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.58.0](docs/releases/0.58.0.md)

## [0.57.0] - 2026-11-17

### Added
- **Private documents.** With `perDocumentVisibility` on a type, single documents are public or private: an internal post among public ones, or a shared page in a private knowledge base ([guide](docs/guides/access-control.md#private-documents)).
- **Edit webhooks in the Studio.** Change a webhook's URL, events (release events too), filter, projection and headers; the delivery log shows the receiver's answer.

### Fixed
- Email retries go to the real recipients, a lost incoming hook key can be replaced, a disabled webhook's deliveries wait, and webhook delivery logs are kept 30 days.

### Security
- **Automations keep secrets and private documents in.** A redirect to another host drops credential headers, triggers skip documents the run-as credential cannot read, and a document's activity no longer shows editors' emails and IPs to every reader.

### Plugins
- **Share images** (`og`) 2.1.0 → 2.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.57.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.1.0 → 3.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.57.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.57.0](docs/releases/0.57.0.md)

## [0.56.0] - 2026-11-17

### Added
- **`scripts/mcp-smoke.mjs`** walks a real agent's work over MCP against a seeded server, OAuth included.

### Changed
- **The install script says when Separe is not public yet.** Without a public release it stops before it changes anything ([install script](docs/self-hosting/install-script.md#troubleshooting)).
- **Agents find the knowledge base on the default MCP URL:** projects with page trees or Notion-style pages list the page, search and view tools with the core set, and `read_page` returns a page's icon, cover and properties.

### Fixed
- The Docker image builds again, so `docker compose build` and the install script work on 0.55.

### Security
- **"Ask before publishing" holds page and term moves:** `move_page`, `sync_page_structure`, `upsert_terms`, `move_term` and `refresh_embeds` wait for a person when the agent may publish.

[Detailed notes for 0.56.0](docs/releases/0.56.0.md)

## [0.55.0] - 2026-11-17

### Added
- **`api.context(c, { permission: 'public' })`** gives website-facing plugin routes the delivery API's access rules.

### Changed
- **The changelog is short:** a few lines per release, breaking changes marked; the details of each release moved to [Releases](docs/releases/README.md).
- **Breaking:** documents nest at most 64 levels, `/data/actions` and `/data/validate` take at most 1000 items, and names such as `constructor` are refused ([migration](docs/releases/0.55.0.md#changed)).
- **Faster `x in $list` filters, document history and analytics retention,** and several processes can start on one SQLite database.
- **Breaking:** an unknown CLI command exits with code `1` and suggests the right one; `--help` never runs the command ([migration](docs/releases/0.55.0.md#changed)).
- **Clearer Studio pages and copy:** a dictionary key opens on its own page, and a project without document types leads to **Add document type**.

### Fixed
- **The demo website opens every page at the top,** not half-way down.
- **`<SepareLive/>` from `defineLive()` gives live updates again** (broken since 0.44).

### Security
- **MCP approvals hold:** `dryRun` no longer skips confirmation, "Ask before publishing" covers every way to publish, and activity events hide unreadable documents.
- **Patches cannot reach `Object.prototype`,** and the items import checks the caller before it reads the upload.
- **Queries cannot overflow the stack or fill memory,** and erasing history redacts transactions of ids with `_`.
- **Deploy hooks go through the outbound guard,** plugin records respect dataset and type scopes, and Share images ignores unknown languages.
- **The Studio links only to safe URLs from content,** returns only to its own pages after sign-in, and loads plugin modules only from this server.

### Plugins
- **Deploy hooks** (`deploy-hooks`) 1.4.0 → 1.5.0 ([changelog](https://github.com/separecms/separe/blob/v0.55.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.55.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 2.0.0 → 2.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.55.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 3.0.0 → 3.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.55.0/plugins/seo/CHANGELOG.md))

[Detailed notes for 0.55.0](docs/releases/0.55.0.md)

## [0.54.0] - 2026-11-16

### Added
- **Notion-style pages:** a document type can open as pages with a cover, an emoji icon, properties per type and per page, and the text full width.
- **Database views:** saved table and board views with filters, sorting, grouping and sub-pages, in the Studio, over HTTP and MCP (`query_view`).
- **Audio field** (`type: 'audio'`) with a cover, chapters and an accessible player in the Studio; `separe/audio` renders it on websites.
- **Add document type:** the Schema screen builds a new type step by step, without code.
- **Admin › Database:** read-only statistics of every table and database file, with secrets redacted (also `get_instance_database`).
- **The demo shows every feature:** seven website forms with submissions, sixteen page builder sections, and the Next.js example as the demo's website.

### Changed
- **AI and forms are modules**, on by default, with the same three-level switch as the other modules.
- **The project sidebar is in sections**, and plugin tools pick their section; activity, email, AI calls, runs, translation jobs and the Trash open on pages of their own.
- **Syntax highlighting everywhere code is shown**, in one set of brand colours.
- **Breaking:** the SEO and Share images options `types` and `excludeTypes` become one `appliesTo` list; private types never get SEO or share images ([migration](docs/releases/0.54.0.md#changed)).
- **Breaking:** the demo is English and German, and has no leads; reseed it ([migration](docs/releases/0.54.0.md#changed)).

### Removed
- **Breaking:** the use-case example projects and the Astro, SvelteKit, Nuxt and plain HTML examples; the framework guides keep the code ([migration](docs/releases/0.54.0.md#removed)).

### Fixed
- Multi-select form fields, user fields in database views and long names in Admin › Backups.

### Plugins
- **AI Assets** (`ai-assets`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.54.0/plugins/ai-assets/CHANGELOG.md))
- **Deploy hooks** (`deploy-hooks`) 1.3.0 → 1.4.0 ([changelog](https://github.com/separecms/separe/blob/v0.54.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.54.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 1.2.0 → 2.0.0 ([changelog](https://github.com/separecms/separe/blob/v0.54.0/plugins/og/CHANGELOG.md))
- **SEO** (`seo`) 2.1.0 → 3.0.0 ([changelog](https://github.com/separecms/separe/blob/v0.54.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.1.0 → 2.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.54.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.54.0](docs/releases/0.54.0.md)

## [0.53.0] - 2026-11-16

### Changed
- **Admin › Users** opens a user on a page of its own instead of a side sheet.
- **Breaking:** the server package is `@separecms/server` (was `@separe/server`) and the Studio module for plugins is `@separecms/studio` ([migration](docs/releases/0.53.0.md#changed)).
- **New screenshots** in the docs and README, in the Cobalt Room theme.

### Plugins
- **AI Assets** (`ai-assets`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/ai-assets/CHANGELOG.md))
- **AI Assist** (`ai-assist`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/ai-assist/CHANGELOG.md))
- **Color palette** (`color-palette`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/color-palette/CHANGELOG.md))
- **Deploy hooks** (`deploy-hooks`) 1.2.0 → 1.3.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.0.1 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/og/CHANGELOG.md))
- **Reading time** (`reading-time`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/reading-time/CHANGELOG.md))
- **SEO** (`seo`) 2.0.0 → 2.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 2.0.0 → 2.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.53.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.53.0](docs/releases/0.53.0.md)

## [0.52.0] - 2026-11-15

### Added
- **Delete project** in Settings › General: type the project ID to confirm.

### Changed
- **Project admins can delete their project.** Deleting needs a person: agents and tokens get `403 human_required` and are told to archive instead.

### Security
- **Only instance admins change their own email address;** everyone else asks an instance admin (`403 instance_admin_required`).

[Detailed notes for 0.52.0](docs/releases/0.52.0.md)

## [0.51.0] - 2026-11-15

### Added
- **One agent connection for all your organizations:** `npx separe mcp configure` gives one `separe` server per Separe server, for every organization you choose.
- **A repository's default project:** `/mcp?project=<id>` makes a project the connection's default.
- **Organization settings › Agent access** lists every agent connection that reaches the organization, with **Revoke**.
- **Account is a personal dashboard** with your organizations, projects, sessions and agent connections.

### Changed
- **Connect an agent** first offers connecting with your account; new agent tokens preselect read and drafts permissions.
- **Breaking:** personal agent tokens and multi-project OAuth grants are no longer limited to one organization ([migration](docs/releases/0.51.0.md#changed)).

### Security
- **Each organization controls cross-organization connections:** its administrators see and revoke them, and can turn personal agent access off.

[Detailed notes for 0.51.0](docs/releases/0.51.0.md)

## [0.50.0] - 2026-11-15

### Added
- **Country field** (`type: 'country'`): an ISO 3166-1 code, with names and flags in the Studio and `separe/countries` for websites.
- **Share images:** any Google Fonts family for the cards, downloaded once so cards render offline.

### Changed
- **The Share images page is redesigned** for clarity: settings grouped by what they change, a reset per value and a live preview.
- **Sign-in history is a table** in Account and Admin › Users.

### Fixed
- The share image preview follows every unsaved setting, not only the theme.

### Plugins
- **Share images** (`og`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.50.0/plugins/og/CHANGELOG.md))

[Detailed notes for 0.50.0](docs/releases/0.50.0.md)

## [0.49.0] - 2026-11-15

### Added
- **Four more use-case demo projects:** a shop, events, listings and a help centre (`seed --projects`).

### Changed
- **Projects are listed one per row** with the full name, health, your role and the number of members.
- The use-case seed renders its images about twice as fast.

### Fixed
- `separe-server seed --projects` on an instance with projects no longer creates a second Demo site.

[Detailed notes for 0.49.0](docs/releases/0.49.0.md)

## [0.48.0] - 2026-11-15

### Added
- **SFTP, FTP/FTPS, WebDAV and SMB backup targets**, for project snapshots and server backups; rclone ships in the Docker image.

### Changed
- **One target implementation and one dialog** for project snapshots and server backups.
- **Targets saved as `sftp`, `rsync` or `webdav` before 0.17** are upgraded to the new types when the server starts.

### Fixed
- Password managers no longer fill your sign-in into a backup target's access key fields.
- Tests and gates no longer fill the temp folder.

### Security
- **Backup credentials reach rclone only through its environment**, and a project admin's target must name a public host.

[Detailed notes for 0.48.0](docs/releases/0.48.0.md)

## [0.47.0] - 2026-11-15

### Added
- **Restore a server backup from the Studio:** a review of the archive first, then a restore with a safety backup, also on the next start.
- **Transfer a project** from its own Settings › General.

### Changed
- **Restores check the version and roll back:** an archive from a newer Separe is refused, and a failed restore puts the previous files back.
- **The demo has one organization** with the use-case projects next to the Demo site.

### Fixed
- **Server backups failed in the Docker image** (Node.js 24.22 refused the SQLite copy).

[Detailed notes for 0.47.0](docs/releases/0.47.0.md)

## [0.46.0] - 2026-11-15

### Added
- **Server backups,** an optional module: scheduled archives of the whole server with retention, verification and targets, in Admin › Services › Backups and over MCP.
- **The backups hub** shows every project's own backups in one place.
- **Guides for Coolify and Dokploy.**
- **Use-case demo projects:** four realistic projects next to the Demo site (`seed --projects`).

### Fixed
- The AI log lists calls made in the same millisecond in the order they happened.

[Detailed notes for 0.46.0](docs/releases/0.46.0.md)

## [0.45.0] - 2026-11-15

### Added
- **Remember me, an idle timeout and a session maximum** for sign-ins.
- **The Studio explains a session ending,** asks before an idle timeout, and keeps unsaved edits to restore after the next sign-in.

### Changed
- **Sign-ins without Remember me end with the browser;** sessions older than 90 days end at the first request after the upgrade.
- **Admin › Site address is read-only first,** and changes ask for your password and two-factor code.

### Fixed
- The plugin version gate passes during a release.

[Detailed notes for 0.45.0](docs/releases/0.45.0.md)

## [0.44.0] - 2026-11-15

### Added
- **Share images:** a built-in plugin renders a share card per document from a template, in code or in the Studio.
- **SEO insights 2.0:** clicks, impressions, position and top queries per document from Google Search Console.
- **Project hosts:** each project's API can answer on its own host, as in Sanity (`<projectId>.api.example.com`).
- **A JSON tab on every document** shows it exactly as the API returns it.
- **SEO per language** in field-level localized types, and a primary item in arrays of references.
- **Every plugin has its own version and changelog,** shown in Admin › Plugins.
- **The Reading time plugin** with a badge, a validator and an MCP tool.

### Changed
- **Breaking:** arrays of references list each document once; a repeat fails with `duplicate_reference` unless `unique: false` ([migration](docs/releases/0.44.0.md#changed)).
- **Breaking:** `localized` has no effect in document-level types; each document holds one language ([migration](docs/releases/0.44.0.md#changed)).
- **Breaking:** SEO insights is a product plugin; its validator, score tool and search preview move to the SEO plugin ([migration](docs/releases/0.44.0.md#changed)).

### Fixed
- The editor shows which language you are editing again, and a change to a type's `options` deploys.

### Plugins
- **Automation steps (example)** (`automation-step-example`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/automation-step-example/CHANGELOG.md))
- **Color palette** (`color-palette`) 1.0.0 → 1.1.0 ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/color-palette/CHANGELOG.md))
- **Deploy hooks** (`deploy-hooks`) 1.1.0 → 1.2.0 ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/deploy-hooks/CHANGELOG.md))
- **GEO / AI SEO** (`geo`) 1.0.0 → 1.0.1 ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/geo/CHANGELOG.md))
- **Share images** (`og`) 1.0.0, first release ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/og/CHANGELOG.md))
- **Reading time** (`reading-time`) 1.0.0, first release ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/reading-time/CHANGELOG.md))
- **SEO** (`seo`) 1.0.0 → 2.0.0 ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/seo/CHANGELOG.md))
- **SEO insights** (`seo-insights`) 1.0.0 → 2.0.0 ([changelog](https://github.com/separecms/separe/blob/v0.44.0/plugins/seo-insights/CHANGELOG.md))

[Detailed notes for 0.44.0](docs/releases/0.44.0.md)

## [0.43.0] - 2026-11-15

### Added
- **Organization home and All organizations:** a home per organization with its projects, members and health; also `get_organization_overview`.
- **Featured image per document type** (`featuredImage: true`), like WordPress.
- **Page trees grow up:** a tree picker for references, trees of any size, translatable trees and creating a page from the picker.
- **Collapse any desk pane by hand;** the editor always keeps room for its form.
- **Long assistant conversations are summarized** instead of cut off.
- **The demo project page** in the docs lists everything the seed creates.

### Changed
- **Assistant proposals are stored with their conversation** and survive a restart until they expire.
- **A simple demo login:** `demo@example.com` with the password `demo`.
- **Breaking:** the demo's `page` type uses the built-in tree `parent` ([migration](docs/releases/0.43.0.md#changed)).
- **Breaking:** embeds store the `og:image` size as `thumbnailWidth` and `thumbnailHeight`; run `separe embeds refresh` ([migration](docs/releases/0.43.0.md#changed)).

### Fixed
- The editor no longer slides off screen with three list panes open, and `separe storage move` into an empty Postgres database works again.

[Detailed notes for 0.43.0](docs/releases/0.43.0.md)

## [0.42.0] - 2026-11-14

### Added
- **Install without a domain:** the install script gets a certificate for the server's IP address, and proves reachability before it starts.
- **The site address is a setting** in Admin › Site address, the CLI and MCP, with certificates on demand.
- **The first-run wizard has seven steps,** from the setup token to email and the site address.
- **Email tests tell a blocked port from a refused login.**

### Changed
- **`SEPARE_PUBLIC_URL` is optional** and locks the address when set.
- **Breaking:** `SEPARE_DOMAIN` is no longer used; installs from 0.41 keep working until you remove `SEPARE_PUBLIC_URL` ([migration](docs/releases/0.42.0.md#changed)).

### Fixed
- The installer no longer stops when it upgrades a directory without `docker-compose.yml`.

[Detailed notes for 0.42.0](docs/releases/0.42.0.md)

## [0.41.0] - 2026-11-14

### Added
- **One-command server install** on Ubuntu or Debian, and upgrades by running it again.
- **Video blocks in Portable Text,** and syntax highlighting in code block previews.
- **Holes in map areas,** and inserting points into lines and areas.

### Changed
- **Social embeds checked against the live services;** a network that refuses the server gives a link card instead of an error.
- **Every docs page is rewritten to be easy to scan.**
- **Map holes are validated** (`invalid_geometry`).

[Detailed notes for 0.41.0](docs/releases/0.41.0.md)

## [0.40.0] - 2026-11-14

### Added
- **Code field** like `@sanity/code-input`, with highlighting, line numbers and `<Code>` in `separe/react`.
- **Points, lines and areas on the map field,** with bounds per field and a MapLibre map style in Settings › Maps.
- **Social embeds** from ten networks, stored as snapshots, with `separe/embed` and a consent helper for websites.
- **Trash:** deleted documents and media files can be restored, like Sanity's trash plugin, also over MCP.
- **Video field** for uploads, YouTube, Vimeo and Mux, with `separe/video` and `<Video>`.

### Changed
- **The Studio's map uses MapLibre GL** vector maps instead of Leaflet raster tiles.
- **Deleting a document or a media file moves it to the Trash** instead of removing it at once.
- Files of public datasets are served with `Access-Control-Allow-Origin: *`.

[Detailed notes for 0.40.0](docs/releases/0.40.0.md)

## [0.39.0] - 2026-11-14

### Added
- A project's own model set
- Test a project's models
- Budgets per day, week or month
- Admin › AI › Projects › a project
- Docs: step-by-step server guides per provider under `docs/self-hosting/providers/`: an overview (which provider for whom,…
- Docs: Run Separe locally (`docs/self-hosting/local.md`): npm, Docker Desktop, file mode in the website's repository…
- Docs: Add Separe to an existing website (`docs/getting-started/existing-website.md`): when it fits, running Separe next…

### Changed
- **Breaking:** `settings.ai.models` is a list of model entries `{ provider, model, … }` instead of… ([migration](docs/releases/0.39.0.md#changed))

[Detailed notes for 0.39.0](docs/releases/0.39.0.md) (6 more entries)

## [0.38.0] - 2026-11-14

### Added
- CLI: the Separe mark in half blocks, generated from the mark's geometry, opens `separe`,…
- Docs: The command line, a task-oriented guide to both CLIs (install, which one to…

### Changed
- Brand: the Cobalt Room direction (chosen 2026-11-13) replaces wine and brass everywhere
- Studio: the theme is Cobalt Room in light and dark: white, chalk and ink…
- CLI: help is laid out for the terminal's width (100 columns when piped, at…
- Tagline: "The headless CMS for every editor, AI agent and developer.", as on the…
- CLI: the palette is Cobalt Room (sky on dark terminals, cobalt on light ones,…
- The browser page after `separe login` and the server's OAuth error pages show the…

[Detailed notes for 0.38.0](docs/releases/0.38.0.md) (1 more entries)

## [0.37.0] - 2026-11-14

### Added
- Studio: ⌘K on the pages outside a project (Projects, Admin, Help, Account), with a…
- Admin › Users: a user's sheet edits the name and email (the change is…
- Admin › Users: project roles in the sheet: change the role per project (built-in…
- Admin › Users: organizations in the sheet with the organization role: change, remove, Add…
- Sign-in history
- Active sessions

### Changed
- **Breaking:** After upgrading, AI features work only for instance admins until an instance admin turns… ([migration](docs/releases/0.37.0.md#changed))
- **Breaking:** Without an LLM, AI actions, AI steps and plugins' `ctx.llm` answer `409 llm_not_configured` instead… ([migration](docs/releases/0.37.0.md#changed))

[Detailed notes for 0.37.0](docs/releases/0.37.0.md) (31 more entries)

## [0.36.0] - 2026-11-14

### Changed
- Studio › Activity: the events are one grid, newest first, like a timeline: When…
- The event detail names the person who created the API token behind an event…

### Fixed
- Activity events recorded before 0.34 read with the same sentences as new ones ("Deleted…

[Detailed notes for 0.36.0](docs/releases/0.36.0.md)

## [0.35.0] - 2026-11-14

### Added
- Activity: an `archiveEnabled` setting (default `true`) for projects, organizations and the instance
- Activity: `GET …/activity/settings` answers `backupTargets`, where that level's archive files are copied: the project's…

### Changed
- `separe-server documents validate` validates with the server's own admin context instead of a made-up…
- Studio: the project's Settings › Activity lists the archive copies from the settings answer…

### Fixed
- AI visibility › llms.txt: the header's Summary and Notes are multi-line fields again (at…
- Studio: typing while the editor reloads a document after a change from elsewhere (another…

[Detailed notes for 0.35.0](docs/releases/0.35.0.md)

## [0.34.0] - 2026-11-13

### Added
- Activity log
- Coalesced edits
- One event per bulk write and per MCP call
- Routes
- Permission `activity:read`
- Retention and the archive

### Changed
- **Breaking:** The audit log became the activity log (migration `6000_activity.sql`, SQLite and Postgres; existing entries… ([migration](docs/releases/0.34.0.md#changed))

### Removed
- **Breaking:** `SEPARE_AUDIT_RETENTION_DAYS`: retention is the activity settings now (default 90 days, then the archive) ([migration](docs/releases/0.34.0.md#removed))

[Detailed notes for 0.34.0](docs/releases/0.34.0.md) (31 more entries)

## [0.33.0] - 2026-11-13

### Added
- Manage the site llms.txt (GEO plugin)
- Blocks
- Header per site and language
- Per-page control from the preview
- Several languages in one file
- Checks
- History

### Changed
- **Breaking:** GEO: the option `sections` is replaced by `blocks` (sections are `{ "_type": "geoSection", …… ([migration](docs/releases/0.33.0.md#changed))

[Detailed notes for 0.33.0](docs/releases/0.33.0.md) (8 more entries)

## [0.32.0] - 2026-11-13

### Added
- Where requests come from
- Filters on every analytics read
- Filterable rollups
- Paging on every list
- `GET …/analytics/facets`
- `GET …/analytics/explore`
- `GET …/analytics/live`
- `GET …/analytics/usage`

[Detailed notes for 0.32.0](docs/releases/0.32.0.md) (55 more entries)

## [0.31.1] - 2026-11-13

### Fixed
- The server accepts up to 64 KB of request headers (Node's default is 16…

[Detailed notes for 0.31.1](docs/releases/0.31.1.md)

## [0.31.0] - 2026-11-13

### Added
- Custom plugin icons
- Every plugin has its own icon
- Analytics › Queries, rebuilt for technical people
- Query detail page
- Recommendations
- MCP `get_query_stats`

### Changed
- **Breaking:** SEO options ([migration](docs/releases/0.31.0.md#changed))

### Security
- Request bodies and headers are only stored while an admin has debug capture on,…

[Detailed notes for 0.31.0](docs/releases/0.31.0.md) (35 more entries)

## [0.30.0] - 2026-11-13

### Added
- Built-in `gallery`, `code` and `table` field types

### Changed
- **Breaking:** `gallery` is a field type again ([migration](docs/releases/0.30.0.md#changed))
- **Breaking:** SDK ([migration](docs/releases/0.30.0.md#changed))
- **Breaking:** SEO plugin options ([migration](docs/releases/0.30.0.md#changed))
- **Breaking:** GEO plugin options ([migration](docs/releases/0.30.0.md#changed))
- **Breaking:** AI Assets moves onto the media points ([migration](docs/releases/0.30.0.md#changed))
- **Breaking:** MCP `get_project_context`: `scope` has the keys of `GET /v1/projects/:projectId` ([migration](docs/releases/0.30.0.md#changed))

### Security
- Analytics CSV exports are spreadsheet-safe

[Detailed notes for 0.30.0](docs/releases/0.30.0.md) (51 more entries)

## [0.29.1] - 2026-11-12

### Added
- Highlights of 0.29.1
- SEO: "Leave out these types"

### Fixed
- Studio: the editor footer stays on one row

[Detailed notes for 0.29.1](docs/releases/0.29.1.md)

## [0.29.0] - 2026-11-12

### Added
- Highlights of 0.29
- Publishing dates per document type
- Minor changes
- `options.schedule: false`
- Studio: published date next to Publish
- Studio: Document info
- Studio: date filters in document lists
- Creation dates on import

[Detailed notes for 0.29.0](docs/releases/0.29.0.md) (6 more entries)

## [0.28.0] - 2026-11-12

### Added
- Highlights of 0.28
- Block previews in rich text
- Block toolbar
- Studio plugin key `portableTextBlocks`
- `options.insertMenu` on arrays
- Docs: custom blocks end to end (schema, Studio preview, website component) in Content modeling,…
- Studio: writing mode for long texts in Portable Text fields
- Studio: Markdown shortcuts while typing in Portable Text fields (`#`–`####`, `>`, `-`/`*`, `1.`, `bold`,…

[Detailed notes for 0.28.0](docs/releases/0.28.0.md) (3 more entries)

## [0.27.2] - 2026-11-12

### Fixed
- Studio: the colour field is one compact row: the hex input with its swatch…

[Detailed notes for 0.27.2](docs/releases/0.27.2.md)

## [0.27.1] - 2026-11-12

### Changed
- Docs: every page was checked against the 0.27 code and corrected: the generated secret…
- The `examples/astro-site`, `sveltekit-site` and `nuxt-site` queries resolve image alt text with `separe::imageAlt()`, so alt…

### Fixed
- MCP: `import_items` declares `confirm` in its input schema; any tool that needs `confirm: true`…
- Automations: a step's `timeoutSeconds` is validated as 1–600, matching what the engine runs (it…
- The plugin catalog reports `organization` as the source when an organization turned a plugin…
- Settings › API › Agents: "Open review queue" and "Approval requests" open Tasks
- The audit log redacts organization token values (`tsg_`)
- `separe backup targets add --kind` help lists only the target kinds that exist (`local`,…

[Detailed notes for 0.27.1](docs/releases/0.27.1.md) (1 more entries)

## [0.27.0] - 2026-11-12

### Added
- Highlights of 0.27
- Visual query builder

### Changed
- SEO › Sitemap: the URL table gives the URL most of the width and…
- AI visibility › Crawlers is reorganized top to bottom: the policy per kind of…
- Code blocks in the Studio (llms.txt, robots.txt, snippets) have a header row with the…
- Media: tag chips in the asset details stand apart from the input, and the…

### Fixed
- A test now checks that every plugin's Studio and server code parses, so a…
- AI Assets: the bulk alt text list uses the core alt text rule

[Detailed notes for 0.27.0](docs/releases/0.27.0.md) (3 more entries)

## [0.26.0] - 2026-11-12

### Added
- Highlights of 0.26
- Export and import items as JSON

[Detailed notes for 0.26.0](docs/releases/0.26.0.md)

## [0.25.0] - 2026-11-12

### Added
- Highlights of 0.25
- Studio: Media › Storage, a storage overview next to the grid and list views…
- `GET /p/:projectId/v1/assets/:dataset/stats` (`content:read`): `totals`, `byKind`, `growth` per month with running totals (`months`, 1–60, default…
- MCP: `get_media_stats` (read-only) answers "what takes the most space", "what is unused" and "which…
- Media library filter Missing alt text: `?alt=missing|present` on `GET /p/:projectId/v1/assets/:dataset` and `alt` on MCP…
- Docs: Storage overview in the media guide, the HTTP API and MCP references and…

### Changed
- The demo is English only
- Localization stays fully tested: the unit tests and the end-to-end suite add Slovak and…

[Detailed notes for 0.25.0](docs/releases/0.25.0.md) (4 more entries)

## [0.24.0] - 2026-11-12

### Added
- Highlights of 0.24: media, done properly
- `separe::imageAlt(image, $lang)`
- `seed --media`
- The Next.js example renders the page builder's video section (`file.asset->{ url, mimeType }`, a…

### Changed
- **Breaking:** Plain image URLs are optimized by default ([migration](docs/releases/0.24.0.md#changed))
- **Breaking:** Large uploads are stored downscaled ([migration](docs/releases/0.24.0.md#changed))
- **Breaking:** `settings.media.keepImageMetadata` is replaced by `settings.media.metadata` ([migration](docs/releases/0.24.0.md#changed))
- **Breaking:** Validation: a `required` `alt` sub-field of an image that has no alt text, its… ([migration](docs/releases/0.24.0.md#changed))

[Detailed notes for 0.24.0](docs/releases/0.24.0.md) (26 more entries)

## [0.23.0] - 2026-11-12

### Added
- Highlights of 0.23: small, finished pieces rather than new subsystems
- Website firewall for any framework
- Forms: `notifyIncludeData` and `notifyWebhook` are settings of a form in `PATCH /v1/projects/:projectId/forms/:type`, `POST /v1/projects/:projectId/forms`,…
- Studio: a Register strings only (write-only) preset in the new token dialog (Settings ›…
- Demo: `npm run seed` registers four strings as the example website would (`source` `auto`…

### Changed
- `withSepareFirewall` (`separe/next`) is now built on `createSiteFirewall`; its behaviour and exports are unchanged

### Fixed
- Forms: `create_form` / `POST /v1/projects/:projectId/forms` validates the form's settings (for example a malformed notification…
- `separe doctor` (check `project_email`) run without a server now judges a project on Inherit…

[Detailed notes for 0.23.0](docs/releases/0.23.0.md)

## [0.22.0] - 2026-11-12

### Changed
- **Breaking:** Presentation is off by default ([migration](docs/releases/0.22.0.md#changed))
- **Breaking:** Skills restructured ([migration](docs/releases/0.22.0.md#changed))

### Security
- Command palette
- Presentation off
- Assets of private datasets are no longer public by URL
- Organization administrators are not instance admins: their SMTP hosts must be public mail servers,…
- While `SEPARE_EMAIL_URL` or `SEPARE_EMAIL_FROM` decides the server's email, organization transports are locked too (`409…
- Pointing an organization's SMTP host elsewhere without the password again removes the stored password

[Detailed notes for 0.22.0](docs/releases/0.22.0.md) (43 more entries)

## [0.21.0] - 2026-11-12

### Changed
- **Breaking:** Migration note (installing Separe) ([migration](docs/releases/0.21.0.md#changed))
- **Breaking:** `separe skills install` without names now installs the client skills only (the skills a… ([migration](docs/releases/0.21.0.md#changed))

### Security
- Plugin instance secrets and the Admin › AI key are sealed with `SEPARE_SECRET_KEY` (`400…
- An Admin › AI base URL may be a private or loopback host (local…
- The catalog no longer exposes the server's absolute paths to signed-in users
- Docker hardening
- Pinned images
- Smaller runtime image

[Detailed notes for 0.21.0](docs/releases/0.21.0.md) (51 more entries)

## [0.20.0] - 2026-11-11

### Added
- Highlights of 0.20: AI Assist, sharper AI bot control, and organizations hardened

### Changed
- **Breaking:** The `ai-crawlers` preset and list are replaced by `ai-training` and `ai-search` ([migration](docs/releases/0.20.0.md#changed))

### Security
- Storage quota reservations
- Form attachments count toward storage
- Form retention in read-only projects
- `wait_for_changes` follows access changes
- Project-prefixed CDN cache tags
- Agent policies on organization tokens

[Detailed notes for 0.20.0](docs/releases/0.20.0.md) (17 more entries)

## [0.19.0] - 2026-11-11

### Added
- Highlights of 0.19: server email and bot lists, managed in the Studio
- Server email in Admin › Email
- Test connection
- HTTP API
- Account-email log
- MCP

### Security
- SMTP hosts that are, or resolve to, link-local addresses (`169.254.0.0/16`, `fe80::/10`, cloud metadata) are…
- Server email credentials are sealed with `SEPARE_SECRET_KEY` and never returned; the audit entry `instance.email_updated`…

[Detailed notes for 0.19.0](docs/releases/0.19.0.md) (8 more entries)

## [0.18.0] - 2026-11-11

### Changed
- **Breaking:** Migration 4800 ([migration](docs/releases/0.18.0.md#changed))
- **Breaking:** `POST /v1/projects/:projectId/members` adds an existing account at once only when it already belongs to… ([migration](docs/releases/0.18.0.md#changed))
- **Breaking:** Migration note ([migration](docs/releases/0.18.0.md#changed))

### Security
- Every project lookup checks the project's organization (`Identity.access`): organization tokens and organization-scoped agent credentials…
- Multi-tenant privacy: developers and members see only the people they share a project with;…
- A suspended organization's projects are read-only: every write (HTTP routes, the content pipeline, schema…
- New regression suite `test/organizations-isolation.test.ts`: no list or lookup of one organization (HTTP or MCP,…
- Route and tool walk across organizations

[Detailed notes for 0.18.0](docs/releases/0.18.0.md) (47 more entries)

## [0.17.0] - 2026-11-10

### Added
- Highlights of 0.17: Tessera is now Separe, and it works more like Sanity
- One schema owner per project
- The Structure deploys with the schema
- `fields_removed_with_data`
- `GET /v1/projects/:pid/schema/code` (`content:read`, `?type=`): the schema as `defineType` / `defineForm` code
- Per-form settings

### Changed
- **Breaking:** Field types are Sanity's ([migration](docs/releases/0.17.0.md#changed))
- **Breaking:** `defineLive({ client, serverToken, browserToken })` from `separe/next/live` is the one Next.js entry ([migration](docs/releases/0.17.0.md#changed))

[Detailed notes for 0.17.0](docs/releases/0.17.0.md) (183 more entries)

## [0.16.0] - 2026-11-10

### Added
- Highlights of 0.16
- Focal-point cropping on the image CDN
- SDK image builder: `.crop(mode)` and `.focalPoint(x, y)` like `@sanity/image-url` (either replaces the hotspot `rect`)
- GROQ-lite `tessera::imageUrl()` options `crop`, `fp-x` and `fp-y`, so agents and non-JavaScript clients get focal-point…

### Changed
- Deprecated APIs are removed in 0.17, not 0.15 and 0.16
- Open work is listed in `TODO.md`
- Projects home
- Schema

[Detailed notes for 0.16.0](docs/releases/0.16.0.md) (5 more entries)

## [0.15.0] - 2026-11-09

### Added
- Highlights of 0.15
- Forms defined in the frontend's code
- The same validation in the browser
- Typed submit
- Schema → Forms in the Studio
- Split form variants

### Changed
- **Breaking:** SDK image builder: a `baseUrl` without `/images` in its path is now a host ([migration](docs/releases/0.15.0.md#changed))
- **Breaking:** SDK image builder: a dereferenced asset's absolute `url` is used before `apiHost` ([migration](docs/releases/0.15.0.md#changed))

[Detailed notes for 0.15.0](docs/releases/0.15.0.md) (23 more entries)

## [0.14.1] - 2026-11-09

### Changed
- Highlights of 0.14.1
- One content width in the Studio
- Page tabs are underlined

[Detailed notes for 0.14.1](docs/releases/0.14.1.md)

## [0.14.0] - 2026-11-09

### Added
- Highlights of 0.14
- Let an agent create the project
- Connect your website from the dashboard
- Getting started: "Add your website's forms"

### Changed
- A new project is just a name, and starts empty
- No predefined website types
- `tessera init` creates an empty project
- **Breaking:** Deprecated, removed in 0.15 ([migration](docs/releases/0.14.0.md#changed))

[Detailed notes for 0.14.0](docs/releases/0.14.0.md) (1 more entries)

## [0.13.0] - 2026-11-09

### Added
- Highlights of 0.13
- Check the preview connection
- Settings → General → Preview → Test preview URL
- The new-project wizard shows the forms' embed code

### Changed
- One name for form submissions: Inbox
- `POST /v1/projects` (and `create_project`) returns each form's embed code: `forms` is `[{ type, dataset,…

### Fixed
- Presentation explains a rejected preview
- The Inbox has a page heading

[Detailed notes for 0.13.0](docs/releases/0.13.0.md) (1 more entries)

## [0.12.0] - 2026-11-09

### Added
- Highlights of 0.12
- New-project wizard
- Forms from the website's own fields
- One project setup input
- Questionnaire for agents
- Content features
- `tessera init`

### Security
- `GET /v1/projects/:pid/datasets` and MCP `list_datasets` list only the datasets a dataset-scoped credential may use;…

[Detailed notes for 0.12.0](docs/releases/0.12.0.md) (42 more entries)

## [0.11.0] - 2026-11-08

### Changed
- **Breaking:** The Astro, SvelteKit and Nuxt examples use the new exports ([migration](docs/releases/0.11.0.md#changed))
- **Breaking:** Postgres advisory locks per schema ([migration](docs/releases/0.11.0.md#changed))
- **Breaking:** Migration note (live content) ([migration](docs/releases/0.11.0.md#changed))
- **Breaking:** Migration note (Docker Compose `storage` profile) ([migration](docs/releases/0.11.0.md#changed))

### Security
- (audit R-18): the public server action `revalidateTesseraTags` accepts only cache tags proven by signed…
- (audit R-17): MCP `wait_for_changes` long polls count against the per-credential live connection cap (`TESSERA_LIVE_MAX_PER_CLIENT`)…
- (audit R-21): tenants no longer widen each other's Studio CSP, and instances with many…
- OAuth grants over several projects check per-project datasets against the approving user's role (`403…

[Detailed notes for 0.11.0](docs/releases/0.11.0.md) (40 more entries)

## [0.10.0] - 2026-11-08

### Added
- Highlights of 0.10
- Approvals in automations
- Approval tasks API

### Changed
- **Breaking:** Migration notes for 0.10 ([migration](docs/releases/0.10.0.md#changed))
- **Breaking:** Migration ([migration](docs/releases/0.10.0.md#changed))
- **Breaking:** Migration note: `3100_automation_alerts.sql` adds the table `automation_alerts`; it is applied on start (SQLite and… ([migration](docs/releases/0.10.0.md#changed))
- **Breaking:** Migration note ([migration](docs/releases/0.10.0.md#changed))

### Security
- A weak `TESSERA_SETUP_TOKEN` (short, low entropy, or a guessable word such as `setup`) stops…

[Detailed notes for 0.10.0](docs/releases/0.10.0.md) (82 more entries)

## [0.9.1] - 2026-11-08

### Changed
- Docs: `docs/README.md` opens with who the docs are for and a "Where to start"…
- Docs: Concepts is now the glossary that other pages link to
- Docs: the guides in this pass start with what the page is for and…
- CONTRIBUTING: documentation rules for runnable examples, generated secrets and linking terms to Concepts

### Fixed
- Docs: the Quickstart no longer uses a fixed, guessable setup token (`TESSERA_SETUP_TOKEN=quickstart-setup`)
- Docs: Installation no longer says Tessera "0.1" or that migration tooling "arrives in 0.2"
- Docs: Deployment had CDN cache rules for `/p/*/data/query/*`

### Security
- File mode without `TESSERA_ADMIN_PASSWORD`

[Detailed notes for 0.9.1](docs/releases/0.9.1.md) (13 more entries)

## [0.9.0] - 2026-11-08

### Added
- Automations and workflows
- Docs coverage gate
- `/llms.txt` (per project) now covers releases and single-document schedules, visual editing (`resultSourceMap`, stega and…
- Store and versions
- Durable runs
- At least once, idempotent
- Retries and errors

### Changed
- **Breaking:** Migration note ([migration](docs/releases/0.9.0.md#changed))

[Detailed notes for 0.9.0](docs/releases/0.9.0.md) (43 more entries)

## [0.8.0] - 2026-11-08

### Changed
- **Breaking:** Without `TESSERA_DATABASE_SCHEMA`, the Postgres connection now always uses `public`, also when the role's default… ([migration](docs/releases/0.8.0.md#changed))

### Security
- Query cost (Y-01, Y-02, high)
- Request body limit (Y-04, high)
- Postgres: lost connections (Y-03)
- Postgres and S3: synchronous bridge (Y-06)
- Postgres: timeouts and `search_path` (Y-07)
- Scheduler (Y-05)
- Error messages (Y-08)

[Detailed notes for 0.8.0](docs/releases/0.8.0.md) (8 more entries)

## [0.7.0] - 2026-11-08

### Added
- Presentation tool
- Content source maps
- Stega
- `data-tessera` attributes
- The overlay

### Changed
- **Breaking:** The Studio no longer puts the preview secret into URLs ([migration](docs/releases/0.7.0.md#changed))

### Security
- The Studio's `Content-Security-Policy` adds the preview origins of the signed-in user's projects to `frame-src`…
- The preview frame is sandboxed (no navigation of the Studio)

[Detailed notes for 0.7.0](docs/releases/0.7.0.md) (5 more entries)

## [0.6.0] - 2026-11-08

### Added
- Content releases
- Release perspectives
- Atomic publish
- Scheduling

### Changed
- **Breaking:** Item-count `min` applies to empty lists ([migration](docs/releases/0.6.0.md#changed))
- **Breaking:** A query parameter named `identity` is refused with `400 param_reserved`, because `$identity` is bound… ([migration](docs/releases/0.6.0.md#changed))
- **Breaking:** `PATCH /v1/projects/:projectId` deep-merges settings ([migration](docs/releases/0.6.0.md#changed))
- **Breaking:**  ([migration](docs/releases/0.6.0.md#changed))

[Detailed notes for 0.6.0](docs/releases/0.6.0.md) (55 more entries)

## [0.5.0] - 2026-11-07

### Changed
- **Breaking:** The demo project no longer has a `redirect` document type: its redirect (`/news` →… ([migration](docs/releases/0.5.0.md#changed))
- **Breaking:** Webhook secrets are shown once ([migration](docs/releases/0.5.0.md#changed))
- **Breaking:** Plugin hooks no longer receive private documents by default ([migration](docs/releases/0.5.0.md#changed))
- **Breaking:** Git backup targets refuse local-path and `file://` remotes by default ([migration](docs/releases/0.5.0.md#changed))

### Security
- R-02
- R-04
- R-05
- R-06

[Detailed notes for 0.5.0](docs/releases/0.5.0.md) (36 more entries)

## [0.4.1] - 2026-11-07

### Changed
- Studio navigation moved to a sidebar

### Fixed
- Delivery throughput up about 20 %
- The Studio's token, role, agent access and OAuth consent screens offer the `firewall:write` permission

[Detailed notes for 0.4.1](docs/releases/0.4.1.md)

## [0.4.0] - 2026-11-07

### Added
- Analytics
- Firewall and bot protection
- Presets
- Auto-ban
- Test console
- Studio

### Security
- Signed-in instance admins and in-process MCP dispatches are never blocked
- Firewall settings are no longer visible to project members without `firewall:write` or `analytics:read` in…

[Detailed notes for 0.4.0](docs/releases/0.4.0.md) (10 more entries)

## [0.3.2] - 2026-11-07

### Added
- Default focal point and crop for images
- MCP `import_archive`
- `tessera schema deploy` deploys the desk structure
- Tests

### Changed
- Help shows user documentation only
- Docs describe Tessera on its own terms

### Fixed
- `object` fields honour `options.layout` (`row`, `table`) and `options.columns` in the Studio
- `date` and `datetime` use `options.displayFormat` in the Studio

[Detailed notes for 0.3.2](docs/releases/0.3.2.md) (1 more entries)

## [0.3.1] - 2026-11-06

### Fixed
- Docker image
- `tessera seed --root` (and other one-shot commands) hung on Linux in file mode

[Detailed notes for 0.3.1](docs/releases/0.3.1.md)

## [0.3.0] - 2026-11-06

### Changed
- **Breaking:** `delete_document` and `delete_type` (MCP) need `confirm: true` (or `dryRun: true`), like every new destructive… ([migration](docs/releases/0.3.0.md#changed))
- **Breaking:** MCP `list_assets` takes the library filters (kinds, MIME, tags, uploader, usage, `from`/`to`, sort, `offset`)… ([migration](docs/releases/0.3.0.md#changed))
- **Breaking:** Webhooks to private addresses ([migration](docs/releases/0.3.0.md#changed))
- **Breaking:** Backup targets ([migration](docs/releases/0.3.0.md#changed))
- **Breaking:** Images ([migration](docs/releases/0.3.0.md#changed))
- **Breaking:** PDFs ([migration](docs/releases/0.3.0.md#changed))
- **Breaking:** Tokens and private types ([migration](docs/releases/0.3.0.md#changed))

### Security
- oEmbed resolution reuses the asset-import SSRF guard (private, loopback and link-local addresses rejected, redirects…

[Detailed notes for 0.3.0](docs/releases/0.3.0.md) (90 more entries)

## [0.2.0] - 2026-11-06

### Added
- Schema as code
- Schema CLI
- Plugin runtime
- Studio plugins
- Example plugins
- Guides: `docs/guides/plugins.md` and `docs/guides/schema-as-code.md`; design notes in `docs/ARCHITECTURE.md` §18.1
- Custom project roles

### Security
- The forms Inbox API (`/p/:pid/:ver/forms/…`) and the desk structure resolver ignored custom-role type scopes:…

[Detailed notes for 0.2.0](docs/releases/0.2.0.md) (150 more entries)

## [0.1.0] - 2026-11-06

### Added
- Design
- GROQ-lite query engine
- Content Lake–style documents
- Dynamic schemas
- Validation
- Writes
- Agent-friendly input
- Multi-tenant

[Detailed notes for 0.1.0](docs/releases/0.1.0.md) (10 more entries)
