---
updated: 2027-01-02
---

# Separe documentation

Separe is an open-source, self-hosted content platform and headless CMS. Teams use it for websites and apps, and for internal content such as handbooks and documentation. You define the schema in code, the way Sanity does, and people write in the Studio. Websites query content with GROQ-lite, and AI agents work through the MCP server. One Node process runs it all, on SQLite or Postgres.

The docs have two parts:

- **[Using the Studio](#using-the-studio)**: step by step, for the people who write and publish.
- **Developers and self-hosting**: all the other sections. Start with the [Quick start](getting-started/quick-start.md).

The same pages are in three more places:

- in the Studio under **Help**;
- for agents, as MCP resources (`separe://docs/<path>`);
- in the list at `/llms.txt`.

## Using the Studio

For the people who write, check and publish. Short pages, one task each, no code.

### Start

| Page | What it covers |
|---|---|
| [Find your way around the Studio](manual/find-your-way.md) | The Studio is where your team writes, checks and publishes. This page shows where things are, so you can start working. |
| [Sign in, two-factor and your account](manual/sign-in-and-account.md) | Sign in to the Studio, protect your account with a code from your phone, and set your name and picture. |
| [What each role can do and see](manual/roles.md) | Your role decides what you can change and which tools you see. Everybody has one role in each project. |

### Writing

| Page | What it covers |
|---|---|
| [Create and edit content](manual/create-and-edit.md) | Write a new post or page, or change one that exists. The Studio saves while you type, and visitors see nothing until you publish. |
| [Write an article with images, video and blocks](manual/write-an-article.md) | Build a long text from headings, lists, images, video and other blocks. |
| [Work with lists, filters and views](manual/lists-and-filters.md) | Show only the posts you need, save that list for later, and change several posts at once. |
| [Find something](manual/find-something.md) | Find a post, a file, a tool or a setting in a few seconds. |
| [See what changed and restore an older version](manual/history.md) | See who changed a post, what they changed and when, and bring back an older version. |
| [Get something back from the Trash](manual/trash.md) | Bring back a post, a page, a file or a note that somebody deleted, the way it was. |

### Publishing

| Page | What it covers |
|---|---|
| [Publish, unpublish and take back changes](manual/publish.md) | Make a post visible on the website, take it off again, or drop changes you do not want. |
| [Schedule a post](manual/schedule.md) | Choose a day and time, and the post goes live by itself. You do not have to be at your computer. |
| [Publish several things together](manual/releases.md) | Put the posts and pages of a campaign or a launch into one release. They all go live in the same moment. |
| [Ask for a review and approve](manual/review.md) | Let a second person check a text before it goes live. |
| [Share a preview](manual/share-a-preview.md) | Send a draft to a client or a colleague who has no account. They open a link and read it. They cannot change anything. |

### Media

| Page | What it covers |
|---|---|
| [Upload and organize files](manual/upload-files.md) | Put images, videos and documents into the media library, so the whole team can use them. |
| [Edit an image, alt text and focus point](manual/edit-an-image.md) | Crop or turn an image, describe it for people who cannot see it, and choose the part that must always stay visible. |
| [Add video and audio](manual/video-and-audio.md) | Put a video or a recording into a post, with a good first picture, subtitles and the spoken text. |

### Working together

| Page | What it covers |
|---|---|
| [Comments and mentions](manual/comments.md) | Talk about a text right next to it. Visitors of your website never see comments. |
| [Choose who can open or edit a document](manual/restrict-a-document.md) | Keep a post or a page for a few people, stop others from changing it, or keep it off the website. |
| [The Inbox and tasks](manual/inbox.md) | One place for everything that waits for you: comments, reviews, and work that AI or colleagues prepared. |

### Languages and SEO

| Page | What it covers |
|---|---|
| [Translate content](manual/translate.md) | Write a post or a page in another language, and see what is not translated yet. |
| [Titles, descriptions and share images](manual/seo.md) | Choose how a page looks in Google and when somebody shares it on social networks. |

### Forms

| Page | What it covers |
|---|---|
| [Make a form](manual/make-a-form.md) | Collect messages, sign-ups or orders from your website, without writing the form in code first. |
| [Read and answer form submissions](manual/form-submissions.md) | Read what visitors sent through the forms on your website, and keep track of who answers. |

### AI

| Page | What it covers |
|---|---|
| [Ask the assistant](manual/assistant.md) | Ask questions about your content and let the AI assistant prepare changes. It sees and does only what you may. |
| [Build with Craft](manual/craft.md) | Describe what you want to have, and Craft plans it, prepares it and shows you every change before it happens. |
| [Check what an AI agent wrote](manual/check-ai-work.md) | AI agents can prepare drafts and suggest changes. A person reads them before visitors do. |
| [Give an AI a part of your content](manual/mcp-servers.md) | Let a chat on your website, a support assistant or a partner's AI use the content you choose, and nothing else. |

### Running the project

| Page | What it covers |
|---|---|
| [Invite people and change roles](manual/invite-people.md) | Give a colleague access to the project, change what they can do, or take the access away. |
| [Make your own role](manual/custom-roles.md) | Make a role that fits a person's work, for example a translator, or a colleague who edits only one website. |
| [Arrange the dashboard](manual/dashboard.md) | Choose what your team sees first when they open the project. |
| [Automate a routine task](manual/automations.md) | Let the Studio do small jobs by itself, for example tell the team when a big order arrives. |
| [Set up notifications](manual/notifications.md) | Tell your team by email or in a team chat when something happens in the project, for example when a post is published. |

## Getting started

| Page | What it covers |
|---|---|
| [Quick start](getting-started/quick-start.md) | Run Separe, create a project, define a schema in `separe.config.ts`, deploy it, publish in the Studio and query it from Next.js. |
| [Add Separe to an existing website](getting-started/existing-website.md) | Move one section of a running site (any framework or language) to Separe: the server next to it, keep URLs and redirects, import content, a go-live checklist. |
| [The demo project](getting-started/demo.md) | What `separe demo` creates: logins and tokens, the team and its roles, organizations, datasets, sites and languages, every document type, the Structure and modules; how to reset it. |
| [What the demo shows](getting-started/demo/what-the-demo-shows.md) | Every feature in the Demo site, and where to look for it in the Studio. |
| [Concepts](getting-started/concepts.md) | Projects, datasets, schema, documents, drafts, releases, perspectives, references, assets, roles and tokens. |
| [Quickstart: AI coding agents](getting-started/ai-coding-agents.md) | Written for the agent: read `/llms.txt`, `separe login` (or a Bearer token without a browser), `separe agents` (MCP and the skills), schema in code, sample content over MCP, hand-off. |
| [Connect an agent](getting-started/connect-an-agent.md) | The MCP server at `/mcp`: Claude Code, claude.ai and other clients, token roles, the core tools and `call_api`, agent skills. |
| [Ecosystem](getting-started/ecosystem.md) | The map: repositories, npm packages and entry points, first-party plugins, agent surfaces (MCP, server and client skills, `/llms.txt`), which agent uses what, versioning, where to change what. |

## Studio

| Page | What it covers |
|---|---|
| [Studio](guides/studio.md) | A tour of the editing interface: signing in, one shell for a project, an organization and Server admin (the top bar, the sidebar with pins and More), the command palette, Help, the Dashboard, media, the Schema screen, translations, automations and shortcuts. |
| [Studio: lists and views](guides/studio/lists-and-views.md) | Content: document lists and views, Notion-style types, panes; export and import; paged lists and tables. |
| [Studio: the editor](guides/studio/editor.md) | The editor and every field, Inspect, writing mode, publishing from the editor, preview and history. |
| [Studio: Settings and your account](guides/studio/settings.md) | Settings and its sections, your Account, seeing the Studio as another user. |
| [Studio: Server admin](guides/studio/server-admin.md) | The instance admin's area for the whole server. |
| [Dashboards](guides/dashboards.md) | The project, organization and instance dashboards: role-aware widgets, arranging the project dashboard (sections, widths, View, Query and Text widgets, Quick links), agents and plugin widgets. |
| [Drafts and publishing](guides/drafts-and-publishing.md) | Drafts and published documents, the lifecycle actions, publishing rules and dates, corrections, embargoes, history with the rich-text diff, restoring a version, a field or a block. |
| [Trash](guides/drafts-and-publishing/trash.md) | Deleted documents and files: restore, the item page, delete permanently, how long items are kept. |
| [Releases and scheduling](guides/releases.md) | Group changes into releases, preview them, publish together or at a set time, revert; schedule single documents. |
| [Media library](guides/images-and-media.md) | Media in Separe, the agent tools, limits and formats, media settings and the demo media. |
| [Media library: the library and uploads](guides/images-and-media/library.md) | The library, folders, storage, uploads, file kinds, SVG safety, near-duplicates, editing, replacing a file and its versions. |
| [Media library: images](guides/images-and-media/images.md) | Galleries, alt text, image transforms, animated images, presets, hotspot and crop, the URL builder. |
| [Media library: image delivery](guides/images-and-media/delivery.md) | The media host, the width ladder, Next.js images, warming sizes, image optimization and CDNs. |
| [Media library: files, video and audio](guides/images-and-media/video-and-audio.md) | Files and PDFs, video and audio fields, transcripts. |
| [Media library: private files and folders](guides/images-and-media/private-files.md) | Close a file or a folder: who opens it, permissions, agents, and what leaves it out. |
| [Media library: attachments and privacy](guides/images-and-media/other-files-and-privacy.md) | Attachments, form uploads and private files; photo metadata and private datasets. |
| [Project settings as code](guides/settings-as-code.md) | One reviewable file with a project's settings, plugin options, roles and webhooks (never a secret): `separe pull settings` and `separe deploy`, and applying one project's setup to another. |
| [Datasets](guides/datasets.md) | Creating datasets, public and private, the default dataset, and the dataset detail page: statistics, API endpoints, access and operations. |

## Content modeling

| Page | What it covers |
|---|---|
| [Content modeling](guides/content-modeling.md) | The schema in TypeScript: field types, validation, references, Portable Text, `schema diff` and `deploy`. |
| [Content modeling: fields](guides/content-modeling/fields.md) | Each kind of field by example. |
| [Content modeling: rich text](guides/content-modeling/rich-text.md) | Portable Text and page builders. |
| [Content modeling: deploying](guides/content-modeling/deploying.md) | Deploy, evolve and lock a schema. |
| [Build types in the Studio](guides/content-modeling/studio.md) | The **Add document type** wizard and the type builder. |
| [Structure](guides/structure.md) | The Studio's navigation in code with `defineStructure`, deployed with the schema. |
| [Page builder](guides/page-builder.md) | Arrays of section objects with previews and presets; rendering them. |
| [Maps](guides/maps.md) | The map field: a point, points, a line or an area, address search and bounds; the map style in Settings › Media › Embeds and maps; querying with `geo::*` and rendering with MapLibre or Leaflet. |
| [User profiles and author pages](guides/profiles.md) | A profile per person with an audience per field, custom profile fields, public profiles and author archives. |
| [Workspace](guides/workspace.md) | The module with comments, discussions and notes: when to write a note and when a page, its three switches, what they share and who sees what. |
| [Comments](guides/comments.md) | Private comment threads on a document, a field or a block: replies, `@mentions`, reactions, the side panel, Waiting for me, notifications, MCP tools. A part of the Workspace module. |
| [Inbox](guides/inbox.md) | Needs you, Updates, My work and All tasks in one place, opened from the bell: the one count, snooze, done, review requests, followed views, email per kind, approval rules (two approvers for publishing) and reminders. |
| [Collaboration](guides/collaboration.md) | Several people and agents in one document: who is here and in which field, carets in rich text, presence in document lists, live edits, merging edits made at the same time, conflicts with "Use theirs", offline. |
| [Notes](guides/notes.md) | Notes and the pages you work with in one list. Notes in notebooks, written in the page editor: personal or shared with the project, pinned, linked to documents, with subscribers, reminders, versions and a discussion. A part of the Workspace module; never on a website. |
| [Discussions](guides/discussions.md) | A forum for each project's team: discussions with a title and replies, categories, pin, lock and the answer, `@mentions`, files and reactions, follow and unread, Waiting for me, emails, MCP tools. A part of the Workspace module. |
| [Preview links](guides/preview-links.md) | Share a draft or a release with someone without an account: a read-only page on the CMS, with an expiry, a label and a QR code; lists of links, revoke, extend, settings with who can share, MCP tools. |
| [Publishing calendar](guides/calendar.md) | What is scheduled, planned and published, by day: month, week and list, filters, colours by status, drag to reschedule, plan a draft on a day, empty days, MCP tools and a private iCal feed. |
| [Client details](guides/client-details.md) | Browser, system, device, country, a truncated or hashed IP address and the screen size of form submissions, activity entries, sessions and token use: areas, the IP mode, retention, export and erasure, what agents read. Off until an instance admin turns an area on. |
| [Search](guides/search.md) | Built-in full-text search: field weights, typos, languages, filters, facets and highlights; the endpoint, `client.search`, ⌘K, `search_documents`, the index. |
| [Taxonomies](guides/taxonomies.md) | Categories, tags and code lists as document types with the `taxonomy` option. |
| [Data integrity](guides/data-integrity.md) | Find and clean up what stored documents hold that the schema no longer describes: unknown fields, wrong types, removed list item types. |
| [CSV import and export](guides/csv.md) | Export a view or a type to a spreadsheet, import rows into a type, update existing documents by a unique field (upsert). |
| [Notion-style pages](guides/notion-style-pages.md) | Document types as Notion-like pages with the `editor` option: cover, emoji icon, title, properties and the text, permissions and errors. |
| [Notion-style pages: links, mentions, rollups and synced blocks](guides/notion-style-pages/connected-pages.md) | Links, backlinks, two-way relations, mentions of people, rollups and formulas, synced blocks. |
| [Relation map](guides/relation-map.md) | How documents point at each other: by type, by document, around one document, as a list; what nothing points at, missing and unpublished targets; HTTP and MCP. |
| [Notion-style pages: templates](guides/notion-style-pages/templates.md) | Page templates, placeholders, default and repeating templates. |
| [Notion-style pages: database views](guides/notion-style-pages/database-views.md) | Table, board, list, gallery, calendar, timeline, map, chart and record views, linked views, over HTTP and MCP. |
| [Notion-style pages: the Studio tour](guides/notion-style-pages/studio.md) | The page editor, the page sidebar, views, the editable table and boards. |
| [Passages and file text](guides/passages.md) | The text of documents and uploaded files in passages with stable keys: cite them, check whether a source changed, search the text of PDF and Word files. |
| [Knowledge base](guides/knowledge-base.md) | Nested pages with the `tree` option, often private: the Studio's tree view, GROQ, the assistant and the MCP tools for reading the tree. |
| [Social embeds](guides/social-embeds.md) | Social posts (X, Instagram, Facebook, TikTok, Threads, Bluesky, LinkedIn, Pinterest, Reddit, Mastodon) in `embed` fields: stored snapshots, privacy-friendly cards, load-on-click consent, the Meta app token. |
| [Forms](guides/forms.md) | Website forms with `defineForm`, validation in the browser, write-only tokens, spam protection, forms set up by an agent from examples. |
| [Forms: Submissions](guides/forms/submissions.md) | The Submissions queue, notifications by email and webhooks, retention and GDPR. |
| [Localization](guides/localization.md) | Languages and fallbacks, field-level and document-level translation, the translation workflow. |
| [URLs and routing](guides/urls-and-routing.md) | Language prefixes, translated slugs, document URLs, redirects, hreflang. |
| [Feeds](guides/feeds.md) | RSS, Atom and JSON Feed of the website, custom feeds of a type as XML, JSON or CSV, serving both on the website, autodiscovery and WebSub. An optional module. |
| [GraphQL](guides/graphql.md) | A read-only GraphQL API made from the content model: lists, filters, references, page builders and languages, when to use GROQ instead, a Next.js example. An optional module. |
| [Multisite](guides/multisite.md) | Several websites from one project: site-scoped types and per-site singletons. |
| [TypeScript types](guides/typescript.md) | `separe typegen` for the schema, and typed queries with `defineQuery()`. |
| [The command line](guides/cli.md) | The two CLIs (`separe` for websites, `separe-server` for servers) and when to use which, login and targets, the everyday commands for website developers, operators and agents, with screenshots. |

## Recipes by kind of website

| Page | What it covers |
|---|---|
| [Real estate websites](guides/real-estate.md) | Listings, developments with units and rollups, agents and offices, districts as map areas, energy certificates; automations for expiry, price history and viewing requests. |
| [Commerce content](guides/commerce-content.md) | What the shop, a PIM and the CMS each own, product content keyed by the shop handle, markets, filter landing pages, GPSR safety fields, live price and stock. |
| [AI product enrichment](guides/ai-product-enrichment.md) | Stories, SEO texts, alt text and translations for many products: instructions, the glossary, a saved action, an automation with a cost estimate and an approval, review in All tasks, translation jobs. |
| [Careers and job postings](guides/careers.md) | A `jobPosting` type, the application form, `JobPosting` JSON-LD from the SEO plugin's preset, closed postings offline, an hourly import from an ATS job board. |
| [Content review dates](guides/content-review.md) | Owners and review dates on pages, views of what is due (`@today`, `@me`), GROQ for overdue pages, a task for the owner on the review day. |
| [AI disclosure and human review](guides/ai-disclosure.md) | The `_ai` stamp on AI-written documents, `ai.requireHumanReview` on every publish path, the Studio's AI badge, `separe/ai-disclosure` and `digitalSourceType` (EU AI Act Article 50(4)). |
| [Compliance](guides/compliance.md) | GDPR in forms (consent, retention, erasure) and in the logs, the services you turn on, accessibility (EAA) and AI transparency (EU AI Act). |

## Frontends

| Page | What it covers |
|---|---|
| [Connect any frontend](guides/frontend-integration.md) | The shared concepts, explained once: queries and perspectives, caching and revalidation, draft mode, live updates, visual editing, images, Portable Text. |
| [Querying cookbook](guides/querying.md) | The Query page and its visual query builder, then GROQ-lite queries for websites: listings, detail pages, navigation, page builders, SEO, translations. |
| [Frameworks](guides/frameworks/README.md) | Which guide to follow, and which features need a server. |
| [Next.js](guides/frameworks/nextjs.md) | The data module, cache tags and revalidation, draft mode, live content, images, Portable Text, metadata. |
| [Astro](guides/frameworks/astro.md) | Server rendering with a query cache, webhook revalidation, draft mode, visual editing, static builds. |
| [SvelteKit](guides/frameworks/sveltekit.md) | Server `load` functions, draft mode in `hooks.server.ts`, revalidation, visual editing. |
| [Nuxt](guides/frameworks/nuxt.md) | Nitro server routes, `useFetch`, revalidation, draft mode, visual editing. |
| [React Router](guides/frameworks/react-router.md) | Loaders, resource routes, the query cache and draft mode. |
| [Angular](guides/frameworks/angular.md) | `@angular/ssr` with Express routes, `HttpClient`, visual editing. |
| [Static sites](guides/frameworks/static-sites.md) | Eleventy, Hugo, Jekyll and plain HTML: build-time queries and rebuild webhooks. |
| [Other languages](guides/frameworks/other-languages.md) | Python, PHP, Swift, Kotlin: queries, image URLs, webhooks, live updates. |
| [Visual editing](guides/visual-editing.md) | Click-to-edit on the draft-mode site: the Presentation tool, content source maps and stega. |
| [Live content](guides/live-content.md) | Server-Sent Events of content changes for websites, the Studio and agents. |
| [Webhooks](guides/webhooks.md) | Events, deploy hooks for Vercel, Netlify, Cloudflare Pages and GitHub Actions, waiting for more changes, filters and projections, signing secrets, recipes. |
| [Notifications to channels](guides/notification-channels.md) | Send chosen activity to Google Chat, Slack, Microsoft Teams, Discord, a signed webhook, email addresses or SMS: channels, rules with a preview, bursts, limits, quiet hours and the delivery log, at the server, an organization or a project. An optional module. |
| [Digests](guides/digests.md) | Scheduled emails an administrator defines for a project or an organization: sections from the dashboard widgets, recipients by role or subscription, a schedule, a live preview and the history. Each recipient sees only what they may read. Part of the Notifications module. |

## SEO and AI search

| Page | What it covers |
|---|---|
| [SEO](guides/seo.md) | The built-in SEO plugin: which types get SEO, site defaults, the `seo` field, content analysis, previews. |
| [SEO: Next.js helpers](guides/seo/nextjs.md) | Metadata for the root layout and `generateMetadata`. |
| [SEO: structured data (JSON-LD)](guides/seo/structured-data.md) | WebSite, Organization, the presets, breadcrumbs, news, paywalls and products. |
| [SEO: sitemaps and robots.txt](guides/seo/sitemaps.md) | The sitemap, robots.txt and the Google News sitemap. |
| [SEO: broken links](guides/seo/links.md) | Links that lead nowhere or redirect, and the check of links to other websites. |
| [SEO: settings, agents and HTTP routes](guides/seo/settings-and-agents.md) | The plugin's settings, MCP tools and HTTP routes. |
| [Menus](guides/menus.md) | The built-in Menus plugin: menu documents with nested items, locations per site, the tree editor, deleted and unpublished pages, the website helper, MCP tools. |
| [Share images](guides/share-images.md) | Share images, a part of the SEO plugin: which types get cards, generated og:image cards from templates in code and the Studio, previews, caching, MCP tools. |
| [AI visibility (GEO)](guides/geo.md) | AI visibility, a part of the SEO plugin: the site's `llms.txt` and Markdown pages, AI crawler rules, citation-readiness checks. |
| [SEO insights](guides/seo-insights.md) | The SEO insights plugin: Google Search Console data per page and site, opportunities, internal link suggestions. |

## AI agents

| Page | What it covers |
|---|---|
| [Custom MCP servers](guides/mcp-servers.md) | Give an AI a part of your content and nothing else: a named doorway with an address, chosen documents, a few tools and its own tokens. For a chat on a website, support knowledge, a partner's or a writer's AI. |
| [Agent policies, AI actions and Tasks](guides/ai-agents.md) | Managing projects with agents, approvals, the ✨ AI actions, the task queue, rate limits and security. |
| [Approvals](guides/approvals.md) | What waits for a person and who may approve it: the approval rules of a project, an organization and the server, agents' calls, held calls of agent runs, automation approval steps. |
| [Custom AI agents and background runs](guides/custom-agents.md) | Agents with their own instructions, tools, role, autonomy and budget that work in the background: runs, approvals, limits, kill switches, revert, the `ai.agent` step. |
| [Instructions and saved AI actions](guides/ai-instructions.md) | Instructions at the server, organization, project, dataset and agent level that every AI surface and MCP agent gets, as code too; saved AI actions run from the ✨ menus. |
| [AI feedback, evals and traces](guides/ai-evals.md) | Thumbs on answers and runs, eval cases of custom agents as dry runs, comparing an edited instruction, cost per agent, the OpenTelemetry trace export. |
| [AI assistant](guides/ai-assistant.md) | The Studio's chat panel: tool steps, proposals you apply to drafts, schema changes, the knowledge base with citations, the assistant agent and its personas, what the model reads, runs, governance, privacy and audit, limits. |
| [Craft](guides/craft.md) | The full screen for building with AI: the plan and the list of changes, Apply all, speaking a message, projects made in a conversation. |
| [Chat app](guides/chat-channels.md) | The assistant and approvals in Google Chat, [Slack](guides/chat-channels/slack.md) and [Microsoft Teams](guides/chat-channels/teams.md): a project's chat app, people's linked accounts, answers with each person's access, decisions with buttons, direct messages for notifications, posting activity to a space. Part of the Notifications module. |

## Self-hosting and operations

### Run Separe

| Page | What it covers |
|---|---|
| [Install and configure](self-hosting/install-and-configure.md) | Requirements, `separe init`, the `.env` file, `separe doctor`, the setup wizard. |
| [Run Separe locally](self-hosting/local.md) | npm or Docker Desktop on your computer, the Studio next to a website, a local LLM, reset and reseed, moving to a server. |
| [Install script](self-hosting/install-script.md) | One command on your computer (`http://localhost`, the Docker you have) or on a Linux server (Docker on Ubuntu and Debian, the latest release, `.env`, Caddy with HTTPS); behind a proxy, other distributions, cloud-init, upgrades, uninstall. |
| [Update from the Studio](self-hosting/updater.md) | The optional updater of a Docker server install: **Update to x.y.z** in Server admin › Updates, agents with a person's approval, the release checks, the rollback and the threat model. |
| [Site address](self-hosting/site-address.md) | Give the server its domain or change it later: the check, the certificate, the redirect from the old address. |
| [Project hosts](self-hosting/project-hosts.md) | Each project's API on its own host (`<projectId>.api.example.com`, like Sanity's): the wildcard DNS record, certificates on demand or a DNS-challenge wildcard, `useProjectHostname` in the client. |
| [Deployment](self-hosting/deployment.md) | Service, reverse proxy, TLS, CDN, persistence, Docker, upgrades and database migrations. |
| [Storage](self-hosting/storage.md) | SQLite, Postgres and S3-compatible media storage, `separe-server instance move`, storage by source and orphaned files. |
| [Database statistics](self-hosting/database.md) | **Server admin › Database & storage**: the engine, sizes by area and table, reading tables with `sqlite3` and `psql`, maintenance in the Studio, the CLI and MCP. |
| [Server backups](self-hosting/server-backups.md) | The whole server on a schedule, encrypted, on S3, SFTP (e.g. a Hetzner Storage Box), FTP or rclone (WebDAV, SMB and 70+ more), verified; restore from the Studio or with one command; every project's backups in one hub. |
| [Backups and migration](self-hosting/backups-and-migration.md) | Export and import (a project, a dataset or a selection of documents, one archive format), moving documents to another project, snapshots, remote targets, promotion, Copy to another server, content migrations. |
| [Performance and caching](self-hosting/performance-and-caching.md) | The query cache, HTTP caching and CDNs, the media CDN, tuning and sizing. |
| [Known limits](self-hosting/known-limits.md) | What one server holds, one process and one database, SQLite or Postgres, and the limits of queries, writes, files and live connections. |
| [Security](self-hosting/security.md) | Authentication, account recovery, step-up confirmation, sign-in and query limits, CSRF, headers, SSRF guard, resource limits, the production checklist. |
| [Server AI](guides/ai.md) | The server's LLM in **Server admin › AI**: providers, fallback models, Test connection, costs. |
| [Server AI: providers and models](guides/ai/models.md) | Providers, models, costs. |
| [Server AI: Ollama](guides/ai/ollama.md) | Local models and Ollama Cloud. |
| [Server AI: projects, budgets and the AI log](guides/ai/projects.md) | AI per project. |
| [Server AI: security, agents and troubleshooting](guides/ai/operations.md) | Security, agents, doctor. |

### Server providers

| Page | What it covers |
|---|---|
| [Server providers](self-hosting/providers/README.md) | Which provider for whom, server sizes and rough costs, what every guide does. |
| [Common steps](self-hosting/providers/common-steps.md) | Ubuntu, DNS, Docker Compose and Caddy (or Node.js and systemd), the setup token, SMTP, backups to object storage, upgrades, troubleshooting. |
| [Hetzner Cloud](self-hosting/providers/hetzner.md) | A Hetzner Cloud server, Cloud Firewall, SMTP on 587, backups to Hetzner Object Storage; checked end to end. |
| [DigitalOcean](self-hosting/providers/digitalocean.md) | A Droplet, Cloud Firewall, email through an API (SMTP is blocked), backups to Spaces. |
| [Vultr](self-hosting/providers/vultr.md) | Cloud Compute, Firewall groups, backups to Vultr Object Storage. |
| [Akamai Cloud (Linode)](self-hosting/providers/akamai-linode.md) | A Linode, Cloud Firewall, the SMTP restriction, backups to Akamai Object Storage. |
| [AWS Lightsail](self-hosting/providers/aws-lightsail.md) | An instance with a static IP, its firewall, Amazon SES, backups to a Lightsail bucket. |
| [OVHcloud](self-hosting/providers/ovhcloud.md) | A VPS, the Edge Network Firewall and `ufw`, backups to OVHcloud Object Storage. |
| [Scaleway](self-hosting/providers/scaleway.md) | An Instance, security groups and the SMTP block, backups to Scaleway Object Storage. |

### Hosting platforms

| Page | What it covers |
|---|---|
| [Hosting platforms](self-hosting/platforms/README.md) | Which platform fits: persistent storage, database, media and free tier caveats per platform; what every platform needs; the shared variables, first start, updates and backups; platforms that do not fit. |
| [Coolify](self-hosting/platforms/coolify.md) | Separe as a Coolify v4 application: Dockerfile build, Traefik TLS, the volume, no rolling updates, storage backups, Postgres; checked end to end. |
| [Dokploy](self-hosting/platforms/dokploy.md) | Separe as a Dokploy application: Dockerfile build, Traefik TLS, the volume, `stop-first` updates, volume backups to S3; checked end to end. |
| [Easypanel](self-hosting/platforms/easypanel.md) | Separe as an Easypanel app: Dockerfile build, the volume, zero downtime off, the domain on port 4400. |
| [CapRover](self-hosting/platforms/caprover.md) | Separe as a CapRover app: persistent data, a release tarball or the repository, nginx TLS, stop-first deploys. |
| [Fly.io](self-hosting/platforms/fly-io.md) | One Machine with a volume, `fly.toml`, secrets, certificates, `Fly-Client-IP`, snapshots; Managed Postgres and Tigris. |
| [Render](self-hosting/platforms/render.md) | A Docker web service with a disk on a paid instance, a `release` branch for the tag, disk snapshots. |
| [Railway](self-hosting/platforms/railway.md) | A build from a fork's `release` branch, a volume or Postgres and a bucket, volume backups. |
| [DigitalOcean App Platform](self-hosting/platforms/digitalocean-app-platform.md) | No volumes: a build from a fork, Managed PostgreSQL with a verified certificate, Spaces, one fixed-size instance. |

### Access

| Page | What it covers |
|---|---|
| [Access control](guides/access-control.md) | Roles, tokens, CORS, private types and datasets, custom roles, invitations, archiving. |
| [Access control: tokens](guides/access-control/tokens.md) | API and instance tokens, CORS. |
| [Access control: private content](guides/access-control/private-content.md) | Private types, datasets, documents. |
| [Access control: document sharing](guides/access-control/document-sharing.md) | Restrict one document or a page tree section to chosen people, at a level. |
| [Access control: members](guides/access-control/members.md) | Custom roles, members, invitations. |
| [Accounts and sign-in](guides/access-control/accounts.md) | Sessions and timeouts, password reset, two-factor authentication, your account, the server's users. |
| [Sign-in methods](guides/sign-in-methods.md) | Email and password, sign-in links by email (magic link), sign-in with links only, the lock-out checks and the recovery command. |
| [Single sign-on](guides/single-sign-on.md) | An organization's own provider: Google Workspace, Microsoft Entra ID, Okta or another one, domains, who may join, requiring it, and the way back in |
| [Activity log](guides/activity.md) | Who did what, where and how: what is recorded, coalesced edits, MCP and bulk events, filters, live, exports, retention and the monthly archive, privacy, `activity:read`. |
| [Projects](guides/projects.md) | Create a project in the Studio, the CLI, over the API or with an agent; the default organization, the projects home and the Getting started checklist. |
| [Organizations](guides/organizations.md) | Projects and members grouped by organization: organization roles and custom roles, members and bulk invitations, the superadmin, quotas, suspension, project transfer, organization tokens. |
| [Organization backups](guides/organization-backups.md) | One backup policy for every project of an organization: targets, schedule, retention, projects left out, what a project can still do, the overview, alerts, a setup for several websites on one server. |
| [Branding](guides/branding.md) | A logo, a dark logo, a mark and a display name for an organization and each project: where they show, the image rules, the fallback to the organization, emails, agents. |

### Optional modules

| Page | What it covers |
|---|---|
| [Modules](self-hosting/modules.md) | Parts of the core you switch: AI, Forms and Discussions on by default, the others off. Set them in **Server admin › Modules & plugins**, and turn them off per organization and per project. |
| [Email](self-hosting/email.md) | The dev inbox, SMTP and API providers, the email log, delivery events and suppressions. Email is part of the core, not a module. |
| [Automations](guides/automations.md) | "When X happens, do Y": triggers, steps, approvals, dry runs, the canvas, config as code. |
| [Automations: triggers, steps and flow](guides/automations/flows.md) | What starts a run and what it does. |
| [Automations: testing, runs and security](guides/automations/runs-and-security.md) | Dry runs, runs, alerts, secrets. |
| [Automations in the Studio](guides/automations/studio.md) | The builder, tasks and approvals. |
| [Firewall](self-hosting/firewall.md) | Block AI crawlers and scrapers, rate limits, auto-ban, the Next.js edge helper. |
| [Analytics](self-hosting/analytics.md) | Traffic, latency and errors per project, slow queries, agent usage. |

## Extending

| Page | What it covers |
|---|---|
| [Plugins](extending/plugins.md) | Install and enable plugins (Server admin › Modules & plugins, Settings › Modules & plugins), the built-in plugins, settings screens. |
| [Plugins: write a plugin](extending/plugins/write-a-plugin.md) | A tutorial that writes one from scratch with plugin API 2, tests and packages it. |
| [AI Assets](extending/ai-assets.md) | The optional AI Assets plugin: image generation and edits. |
| [Custom blocks and sections](extending/custom-blocks-and-sections.md) | A plugin that ships a rich-text block and a page-builder section (Separe's ACF Blocks): the types, the Studio previews, adding them to a field, React components for the website, agents, tests. |

## Migrating

| Page | What it covers |
|---|---|
| [Migrating to Separe](guides/migrating/README.md) | The plan for every source: inventory, schema mapping, URLs and redirects, media, a staging dataset and the dataset freeze; migrating with an agent, the CLI or your own script; verification and cutover. |
| [From WordPress](guides/migrating/wordpress.md) | ACF field groups to `defineType` code with `separe migration import-acf`, posts from the WP REST API, HTML to Portable Text, dates, terms and redirects. |
| [From Sanity](guides/migrating/sanity.md) | Port the schema code, import a `sanity datasets export` archive as it is, what it converts and what not, port the website's client code. |
| [From Notion](guides/migrating/notion.md) | Wikis to page trees, databases to Notion-style types, properties, relations, links and mentions between pages, views and linked views. |
| [From Markdown and static site generators](guides/migrating/markdown.md) | Hugo, Jekyll, Astro, Eleventy and Next.js MDX: front matter to fields, the body to Portable Text, images, code and MDX components. |
| [From other CMSes and spreadsheets](guides/migrating/other-sources.md) | Contentful, Strapi, Webflow, Drupal and Ghost; CSV and JSON through the CSV import, upserts, the mutate API and NDJSON. |

## Reference

### APIs and tools

| Page | What it covers |
|---|---|
| [SDK](reference/sdk.md) | The `separe` package: every entry point and its exports. |
| [SDK: client](reference/sdk/client.md) | `createClient` and its methods. |
| [SDK: media and rich text](reference/sdk/media-and-rich-text.md) | Images to countries. |
| [SDK: frameworks](reference/sdk/frameworks.md) | Draft mode, live, Next.js. |
| [Emails](reference/emails.md) | Every email Separe sends: when, to whom, the link, the transport, opt-out and deduplication; the conventions for new notifications; Account › Notifications. |
| [Webhooks](reference/webhooks.md) | Webhook fields, the delivery request and signature, verifiers in JavaScript, Python, PHP, Swift and Kotlin, retries, the delivery log. |
| [CLI](reference/cli.md) | Every `separe` command and flag. |
| [CLI: server](reference/cli/server.md) | `init` to `embeds`: setting up and running a server, `demo`, `instance`, tokens and the firewall. |
| [CLI: content and schema](reference/cli/content.md) | `deploy` to `api`: the website commands. |
| [CLI: data](reference/cli/data.md) | `dataset` to `database`. |
| [CLI: login and agents](reference/cli/login-and-agents.md) | `login` to `help`, with `agents`. |
| [Plugin API](reference/plugin-api.md) | Every server and Studio extension point. |
| [Plugin API: options and hooks](reference/plugin-api/options-and-hooks.md) | Options to field types. |
| [Plugin API: routes and tools](reference/plugin-api/routes-and-tools.md) | Routes to file sources. |
| [Plugin API: context](reference/plugin-api/context.md) | The `ctx` services, jobs, widgets. |
| [Plugin API: packaging](reference/plugin-api/packaging.md) | Errors, skills, manifest. |
| [Plugin API: Studio](reference/plugin-api/studio.md) | `defineStudioPlugin`. |
| [Plugin catalog format](reference/plugin-catalog.md) | The plugin manifest, its validation rules, the catalog and plugin enablement; the format a marketplace reads. |
| [Module and plugin indexes](reference/module-and-plugin-indexes.md) | `modules.json` and `plugins.json` of each release: every module and first-party plugin with its changelog, for websites and registries. |
| [Automation reference](reference/automations.md) | Every trigger and step type with its fields. Generated from the registry. |

### HTTP API

| Page | What it covers |
|---|---|
| [HTTP API](reference/http-api.md) | Every route with auth, permission, request and response, and every error code: where routes live, conventions, authentication, errors, rate limits and paging, with one page per area. |
| [Accounts and users](reference/http-api/accounts.md) | Sign-in, sessions, two-factor authentication, your account, the users of the server and seeing the Studio as another user. |
| [Projects, members and tokens](reference/http-api/projects.md) | Projects and their settings, members and invitations, API tokens, custom MCP servers, instance tokens, CORS origins and user profiles. |
| [Organizations and dashboards](reference/http-api/organizations.md) | Organizations with their members, projects, tokens, usage and transfers, and the dashboards. |
| [Datasets and data operations](reference/http-api/datasets.md) | Datasets, saved views, copying, promoting and freezing, and project snapshots, imports, exports and field renames. |
| [Schema and structure](reference/http-api/schema-and-structure.md) | The schema, field types, embeds and geocoding, the Structure, plugins and taxonomies. |
| [Querying and live content](reference/http-api/querying.md) | GROQ-lite queries, GraphQL, search, live events, presence, previews and visual editing. |
| [Documents and publishing](reference/http-api/documents.md) | Reading documents, writes, validation, history, the Trash, releases, the publishing calendar and preview links. |
| [Comments, discussions and notes](reference/http-api/collaboration.md) | Comment threads, project discussions, notes and mentions. |
| [Assets](reference/http-api/assets.md) | Uploads, the media library, folders, attachments, versions and the asset CDN. |
| [Forms and submissions](reference/http-api/forms.md) | Website forms, their settings and Submissions. |
| [Sites, URLs and localization](reference/http-api/sites-and-localization.md) | Sites and locales, URLs and routing, feeds, translations, the translation workflow, the UI dictionary and redirects. |
| [Automations, tasks and webhooks](reference/http-api/automations-and-webhooks.md) | Webhooks and their deliveries, automations with their runs and incoming hooks, and the approval tasks. |
| [Agents and AI actions](reference/http-api/ai.md) | AI agents and their tokens, AI actions, instructions, runs, the assistant, memory, evals and AI usage. |
| [Meta, docs and MCP](reference/http-api/meta-and-mcp.md) | Health, the Studio, `/llms.txt`, the Help documentation, the MCP endpoint, OAuth for MCP clients and agent skills. |
| [Operations](reference/http-api/operations.md) | Caching, metrics, modules, storage and the database, server backups, the site address and the firewall. |
| [Activity and analytics](reference/http-api/activity-and-analytics.md) | The activity log of a project, an organization and the server, and the request analytics. |
| [Email](reference/http-api/email.md) | The email transport, the email log, notifications and unsubscribe links. |
| [Error codes](reference/http-api/error-codes.md) | Every error code, by area. |
| [Error codes: general, content and delivery](reference/http-api/error-codes/general.md) | Settings, datasets, tokens, documents, publishing, queries and the schema. |
| [Error codes: accounts, organizations and sessions](reference/http-api/error-codes/accounts.md) | Accounts, two-factor authentication, organizations and sessions. |
| [Error codes: agents, AI and MCP](reference/http-api/error-codes/ai-and-mcp.md) | Agents, AI actions, MCP, custom MCP servers and OAuth. |
| [Error codes: taxonomies, calendar, feeds, GraphQL, templates, preview links](reference/http-api/error-codes/content-features.md) | Taxonomies, the calendar, corrections, feeds, templates and preview links. |
| [Error codes: comments, discussions and notes](reference/http-api/error-codes/collaboration.md) | Comments, discussions and notes. |
| [Error codes: media, files and forms](reference/http-api/error-codes/media-and-forms.md) | Forms, transcripts, media and attachments. |
| [Error codes: operations](reference/http-api/error-codes/operations.md) | Backups, data operations, activity, the database, the site address and email. |
| [Error codes: plugins, structure and clients](reference/http-api/error-codes/plugins-and-clients.md) | Plugins, the desk structure and clients. |

### MCP tools

| Page | What it covers |
|---|---|
| [MCP tools](reference/mcp-tools.md) | The MCP server: protocol, toolsets, every tool, resources and prompts. Tool names, toolsets, annotations, results, errors and paging, with one page per group of tools. |
| [Connecting and protocol](reference/mcp-tools/connecting.md) | Connecting a client, which credential to use, the JSON-RPC protocol and its tasks, resources and prompts, and the schema digest. |
| [Core tools](reference/mcp-tools/core-tools.md) | The core set every agent gets, `run_document_actions`, and working with live content, visual editing and agent-friendly input. |
| [call_api and describe_api](reference/mcp-tools/call-api.md) | Every HTTP route from an agent, with limits, instance, organization and account routes, redaction and policy groups. |
| [Settings](reference/mcp-tools/settings.md) | `get_settings` and `update_settings`, their scopes and every section. |
| [Content tools](reference/mcp-tools/content.md) | The `content.read`, `content.write`, `content.publish` and `reviews` groups, templates and mentions of people. |
| [Media tools](reference/mcp-tools/media.md) | The `media` and `media.files` groups. |
| [Schema and project administration](reference/mcp-tools/project-admin.md) | The `schema`, `structure`, `settings`, `admin.*` and `ops.backups` groups, and members and roles. |
| [Forms and collaboration](reference/mcp-tools/collaboration.md) | Forms, the publishing calendar, comments, discussions, notes and the translation workflow. |
| [AI tools](reference/mcp-tools/ai.md) | AI settings and usage, instructions, agents and runs, memory, feedback and evals, saved AI actions and the assistant's tools. |
| [Automations, analytics and email](reference/mcp-tools/automations-and-analytics.md) | Automations, request analytics, the activity log and email. |
| [Organizations and the instance](reference/mcp-tools/instance.md) | Organizations, dashboards, the firewall, server backups and the instance tools. |
| [Custom MCP servers](reference/mcp-tools/mcp-servers.md) | `list_mcp_servers`, `upsert_mcp_server`, and the tools a custom MCP server offers. |
| [Plugin tools](reference/mcp-tools/plugins.md) | The tools that plugins add, transcripts, and adding a tool to the server. |
| [Credentials, projects and policies](reference/mcp-tools/policies.md) | Which credential reaches which projects, agent policies, approvals, dry runs, audit, and the coverage matrix. |

### Content and queries

| Page | What it covers |
|---|---|
| [GROQ-lite](reference/groq-lite.md) | Grammar, operators, functions, perspectives, cache tags, differences from GROQ. |
| [Menus](reference/menus.md) | The `menu` and `menuItem` types, settings, which menu a location shows, resolved items, routes, MCP tools, the Next.js helper and errors of the Menus plugin. |
| [Share images](reference/share-images.md) | `options.og`, `defineOgTemplate` and the bindings, theme tokens, settings, routes, MCP tools and errors of Share images. |
| [Schema](reference/schema.md) | Every type and field key. |
| [Schema: types](reference/schema/types.md) | Every key of a type. |
| [Schema: fields](reference/schema/fields.md) | Every key of a field. |
| [Schema: field types](reference/schema/field-types.md) | `string` to `object`. |
| [Schema: media and rich text](reference/schema/media-and-rich-text.md) | `image` to `message`. |
| [Schema: checks and changes](reference/schema/checks-and-changes.md) | Naming, checks, changes. |
| [Validation codes](reference/validation-codes.md) | Every validation issue code and how to fix it. |
| [Mutations and actions](reference/mutations-and-actions.md) | The write APIs: actions, mutations, patches, options. |

### Configuration and operations

| Page | What it covers |
|---|---|
| [Configuration](reference/configuration.md) | Environment variables, project settings, the data directory. |
| [Permissions](reference/permissions.md) | Permission strings, roles, token scoping and what each operation needs. |
| [Backup targets](reference/backup-targets.md) | Every backup target, for project snapshots, server backups and Copy to another server: local, S3, SFTP (with host key pinning), FTP/FTPS, rclone (advanced, with recipes for WebDAV, SMB and Azure) and another Separe server. |
| [Benchmarks](reference/benchmarks.md) | Measured numbers on SQLite and Postgres, and how to run the load tests. |

## Architecture

| Page | What it covers |
|---|---|
| [Architecture overview](architecture/README.md) | Components, request flow, write pipeline, read path, events and storage backends. |

## Project

| Page | What it covers |
|---|---|
| [Changelog](../CHANGELOG.md) | What changed for you in each release, a few lines per version. |
| [Releases](releases/README.md) | The detailed notes of every release: routes, MCP tools, error codes, settings and complete migration steps. |
| [License](getting-started/license.md) | AGPL for the server and the Studio, MIT for the client; commercial websites, hosting for clients, closed-source plugins, your content, the commercial license, forks and the trademark. |
| [Security policy](../SECURITY.md) | How to report a vulnerability, supported versions and the threat model. |
