---
updated: 2026-12-10
---

# Roadmap

Where Separe is going: the large milestones, in the order we expect to work on them. What has shipped is in the [changelog](../CHANGELOG.md).

This is a direction, not a promise of dates. Separe is in beta (0.x), and plans change when users tell us what they need.

The sections:

- **Next:** planned and designed. It starts with the next releases.
- **Later:** committed direction. The design is open.
- **Exploring:** we are deciding whether and how.

## Next

### Database insights in Server admin

[Maintenance](self-hosting/database.md#maintenance) (optimize, integrity check, vacuum, reindex) runs from **Server admin › Database**, `separe-server database` and MCP. Next:

- **Insights:** growth per table over time, a disk-full forecast, and links from the large areas to their retention settings. The slowest queries per project are in [Analytics](self-hosting/analytics.md) today.

### Search

[Search](guides/search.md) is built in: ranked and typo tolerant, as you type, per language, with field weights, filters, facets and highlights, in the Studio, on websites, in the SDK and for agents. Still to come:

- **Synonyms:** words that find each other ("car" and "automobile"), per project and language.
- **An external engine** as a plugin (such as Meilisearch) for very large sites, kept in sync from the write pipeline.

### More SEO

The SEO plugin, SEO insights and redirects cover per-page SEO, the site audit, app routes and Search Console. [Structured data](guides/seo/structured-data.md#structured-data-json-ld) covers news, products with variants and real estate, with a [Google News sitemap](guides/seo/sitemaps.md#google-news-sitemap). Still to come:

- **404 tracking:** pages that answer 404, from analytics, with a redirect suggested for each.
- **Structured data coverage** per document type, with validation.

### Accessibility checks for content

The European Accessibility Act applies since June 2025. Separe checks the content it holds:

- **Checks:** heading order, empty or vague link text, tables without headers, images without alt text, video without captions, and language marks in rich text and sections.
- **Where:** in the editor as hints, in the SEO analysis and the site audit, and for agents as an MCP tool.
- **Strictness:** warnings by default; a project can make them errors that block publishing.

The rendered website still needs its own audit: Separe checks the content, not the templates.

## Later

### Use cases that change the Studio

Start a project, or add to one, from a use case such as task and project management or a real estate back office.

- **A ready set of document types:** the use case brings its types, fields, views and roles, scoped to that work. A task tracker gets projects, tasks, milestones and time records; a real estate office gets listings, owners, viewings and enquiries.
- **A Studio laid out for the work:** the navigation, the dashboard and the default screens follow the use case. A task tracker opens on boards and My work, not on a document list.
- **Yours to change:** everything a use case adds is ordinary schema and settings. Rename, extend or remove any part, or build your own tool on top, for example a task manager in the style of ActiveCollab.
- **Optional:** a new project still starts empty, as today. A use case is something you pick, and agents can apply one with a dry run first.

### Single sign-on and access for larger teams

For organizations whose IT decides how people sign in and what each team may change:

- **Single sign-on:** OpenID Connect per organization (Microsoft Entra ID, Google Workspace, Okta, Keycloak and others). People with the organization's email domain sign in through it and join with a default role. An organization can require it, with a break-glass owner so nobody is locked out.
- **Write scopes:** a role, token or agent may change only some fields, some languages, or the documents a filter selects (one brand's pages, a broker's own listings). Fields outside the scope are read-only in the Studio.
- **A review gate:** a document type can require an approval before it is published, on every publish path, by people or by agents the type allows.

### Content branches

Rework a large part of a project without touching what is live:

- **A branch:** a copy of a dataset where a team or an agent redesigns, restructures, translates or migrates content.
- **Compare:** a diff of the branch against its source, per document and per field, while both keep changing.
- **Merge:** take the whole branch or chosen documents back, with conflicts shown and a dry run first.

Agents get the same tools, so a large agent job is reviewed as one change before anything goes live.

### More importers

Move a project from another CMS in one command with a dry run first, as from [Sanity and WordPress](guides/migrating/README.md) today: Contentful, Strapi and Directus next, with the schema, the content, the assets and the references.

### Upgrades and recovery you can rehearse

For teams that run Separe in production:

- **Upgrade check:** before an upgrade, a report of what the new version changes for this instance: migrations, breaking changes from the release notes, settings and plugins.
- **Restore drill:** restore a backup into a scratch database on a schedule and check it, so a backup is known to work before it is needed.
- **Upgrades without downtime** on Postgres.

### By kind of website

From our research on what news publishers, real estate sites, agencies and company sites, and shops expect from a CMS:

- **News:** live coverage (a composer for live blog entries, with pinned and key entries), wire and agency feeds, and archives of millions of articles.
- **Real estate:** importing listings from a CRM or a portal feed, search facets with price and area ranges and map filters, virtual tours and 360° photos, and AI that reads photos.
- **Agencies and company sites:** the Studio in the client's branding, duplicating a project for a new client, a link checker, a monthly client report, and XLIFF for translation agencies.
- **Shops:** clickable points on images that link to products (lookbooks). Product content at scale has recipes today: [Commerce content](guides/commerce-content.md) and [AI product enrichment](guides/ai-product-enrichment.md).

### Website users and members

Accounts for your website's visitors, not only for editors:

- **Sign-up and sign-in:** email and password, magic links and OAuth providers.
- **Profiles:** the same profiles Studio users have today, with custom fields from the schema and an audience per field ([User profiles](guides/profiles.md)).
- **Gated content:** members-only documents and fields.
- **Next.js:** helpers for sessions and protected pages.
- **Privacy:** GDPR export and deletion.

The model follows Separe's access rules, so agents and the Studio see members with the same permissions.

### Form builder

Today a form is a schema type with a Submissions screen, notifications, captcha and retention. It is created in code, in the Studio or by an agent. The form builder makes forms something editors build and run on their own:

- **Visual builder:** drag and drop fields, sections and steps, with a live preview and the website's styles.
- **Logic:** conditional fields and steps, calculated values, validation rules without code.
- **Multi-step and long forms:** progress, save and resume, file uploads with limits.
- **Ready-made forms:** a hosted form page and an embeddable widget for sites that render no form themselves, plus the existing SDK and HTML paths.
- **After submit:** confirmation emails and messages per outcome, routing to people or teams, webhooks and automations.
- **Insights:** views, starts, completions and drop-off per field.
- **Agents:** MCP tools to build and change forms from a description, with a dry run and review.

### Payments

Payments for what websites sell, Stripe first:

- products and prices kept in sync with content;
- checkout links and embedded checkout;
- subscriptions for memberships (with website users);
- payment events into automations and Submissions;
- paywalled content.

Secrets stay on the server. The Studio shows payments read-only, with links to the provider.

### E-commerce

Commerce content and catalogs:

- products, variants, collections and inventory as schema types with a ready-made model;
- a cart and checkout through payments;
- orders as documents with a fulfilment workflow;
- connecting to an existing shop (Shopify, Medusa and others) when the shop stays the source of truth.

Which parts Separe builds and which it connects to is open ([Exploring](#exploring)).

### Advanced AI features

- **Search:** semantic search and embeddings over content, for the Studio, websites and agents.
- **Writing:** a translation memory next to the [glossary](guides/localization.md#glossary) and the [instructions](guides/ai-instructions.md) every AI follows.
- **Content Q&A:** a question-answering endpoint for websites, answering from the project's own content with sources.
- **Quality:** content quality checks (readability, tone, factual consistency across documents) as editor hints.

### Multi-agent workflows

[Custom agents](guides/custom-agents.md) already have their own role, tools, autonomy and budget, run on events and schedules, and are traced in Activity. Next, agents working together on content, with people in control:

- workflows that chain specialized agents (research → write → edit → SEO review → translate), built on Automations;
- hand-offs and review steps between agents and editors;
- a budget and rate limits for the whole workflow, not only per agent.

The aim is an editorial team where some members are agents, each with a clear job, all auditable.

### Separe Cloud

Hosted projects on separe.studio:

- the same Separe, run for you, with an EU region;
- automatic updates and backups;
- usage-based plans (built on usage analytics and payments).

Self-hosting stays first-class and free.

## Exploring

- **Digital asset management:** the media library growing into a DAM, with collections, rights and expiry, renditions, usage across projects, and asset workflows.
- **E-commerce scope:** a built-in catalog and checkout, connectors to existing shops, or both; which sizes of shop Separe should serve.
- **A database per organization:** one instance that serves several databases. Each organization can have its own SQLite file or Postgres database, for isolation, data residency (a region per client) and separate backups. Organizations can move between databases, and migrations, backups and Health cover every database.
- **Several instances behind a load balancer:** Separe on Postgres served by more than one process, for high availability and for very busy sites.
- **Visitor analytics:** privacy-friendly analytics of the website's visitors without cookies, next to the API analytics Separe has today.
- **Newsletters:** sending to the subscribers that sign-up forms collect, with templates from content and an email provider.
- **A plugin marketplace:** a registry of plugins with signed packages, install from the Studio and the CLI, and consent to a plugin's permissions when it is turned on.
- **Integrations:** ready-made nodes for n8n, Make and Zapier on top of webhooks and automations.
- **Version 1.0:** API stability guarantees, a long-term support policy and the deprecation process. 1.0 comes when the APIs above have settled.

## Tell us what you need

Use GitHub Discussions on [`separecms/separe`](https://github.com/separecms/separe). Use cases with real projects behind them move items up.
