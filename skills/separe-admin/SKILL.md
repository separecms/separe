---
name: separe-admin
description: Administer a Separe CMS server over MCP with least privilege and dry runs - project settings, modules and plugins, members, roles, profiles and organizations, tokens (project, organization, instance), agent policies and approvals, webhooks, CORS, chat and SMS notifications, chat apps, digests, email, the server LLM, the firewall, the activity log, dashboards, snapshots, server backups, storage, health checks, the site address, updates, analytics, and a live schema or website forms for projects without a repository. Use when the user asks to set up, configure, archive or transfer a project, invite someone or change a role, create or revoke a token, restrict an agent, connect a website (preview, webhook, CORS), turn a module or plugin on, set up email or AI, block AI crawlers, back up or restore, check health or set the domain, upgrade, decide what is logged, or asks why an agent or token is forbidden. Triggers: get_settings, update_settings, call_api, create_token, whoami, approval_required, module_disabled.
metadata:
  audience: server
  separe-version: ">=0.97.0"
---

# Separe administration

> **Audience:** server skill, for an agent connected to a Separe server over MCP. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

Administration of projects, people, credentials and the instance, from an agent connected over MCP. Most of it needs the `admin` permission, is filtered by your **agent policy**, and every write call lands in the activity log. Guides: [AI agents: managing everything with agents](../../docs/guides/ai-agents.md#managing-everything-with-agents), [Access control](../../docs/guides/access-control.md), [Permissions reference](../../docs/reference/permissions.md), [MCP tools by toolset](../../docs/reference/mcp-tools.md#tools-by-toolset).

Content work (writing, publishing, releases) is `separe-content-ops`; languages, translations and URLs `separe-i18n`; media `separe-media`; automations `separe-automations`. Work inside a website repository (schema as code, frontend, forms in code, plugin code) belongs to the client skills `separe-best-practices` and `separe-content-modeling`.

## When to Apply

- Setting up a new project or site, or retiring one (archive).
- Changing project settings: name, default dataset, caching, modules, websites and draft preview, Structure, instructions for AI and agents.
- Moderating project discussions (the discussions module): pin, lock, categories, other people's posts.
- Inviting people (one or a pasted list), changing roles (one person or many at once, with a preview), creating custom roles in a project or for a whole organization; organization members and project transfers; member profiles (module `profiles`); how people sign in (password, magic link, links only).
- Creating, limiting or revoking tokens (project, organization, instance tokens for monitoring or indexing); agent policies and approvals; connecting another agent.
- Webhooks, CORS origins, datasets, chat notifications and apps.
- Turning modules (AI, forms and submissions, automations, analytics…) and plugins on or off, installing first-party plugins, plugin options.
- Email delivery (project and server), the server's LLM providers and models.
- Custom AI agents (the agents module): creating one, its role, autonomy and budget, starting and following runs, pausing agents, undoing a run.
- Firewall rules and AI-crawler presets.
- Snapshots, restores, imports and exports, backup targets, storage moves, instance health, revision retention, the activity log (`list_activity` and its `exportUrl`, `get_activity_event`), saved filters, what is logged and the instance's logging limits.
- The first-run setup after the install script, and the server's address (domain): checks, certificate, redirect.
- New Separe releases and upgrading the server (with a backup and a rollback).
- Analytics alerts, erasing analytics data.
- Reading dashboards (project, organization, instance) and arranging the project dashboard.
- A schema or website forms for a project that has no repository.

## Global Rules

1. **Orient first.** `get_project_context` before anything else: your role, effective permissions, dataset and type scopes, your policy, the toolsets you can load, the setup checklist and pending approvals. With a credential for several projects, call `list_projects` and pass `project` to every project tool.
2. **Access problems start with `whoami`.** It shows who you are connected as, how you authenticated, your organization and per-project permissions. If a call is denied, do not look for a workaround: tell the user which permission or policy group is missing and who can grant it.
3. **When unsure, read the docs.** `search_docs` finds the section, `read_docs` reads the page. Do not guess routes, body shapes or setting keys.
4. **Least privilege.** Websites get `viewer`, writing agents `contributor`, and `admin` only with a policy that asks before sensitive groups. Change only what the user asked for.
5. **Dry run, show, confirm.** Where a tool or route accepts `dryRun: true`, run it first and show the user the result in plain words. Pass `confirm: true` only after the user agreed. Destructive calls refuse to run without it: `revoke_token`, `delete_role { scope: "organization" }`, `update_members` with `remove: true`, `restore_snapshot`, `delete_dataset`, `promote_dataset`, `prune_revisions`, `call_api` with `DELETE` or a destructive `POST` (restore, import, deploy, rotate a webhook secret).
6. **`approval_required` is not an error to retry.** The call was queued for a person (Tasks › Requests) and did not run. Tell the user; follow it with `list_tasks`, withdraw it with `decide_task` (toolset `collaboration`, or call it by name) and `decision: "cancel"`. Outside projects: `list_approvals`, `decide_approval`.
7. **Secrets are shown once and never stored.** Token secrets, webhook signing secrets, generated passwords and preview secrets go to the user once. Never put them into documents, settings, commits, logs or later messages; never ask for credentials to be pasted into chat when a person can enter them in the Studio. Invite links are never shown to agents.
8. **People-only actions stay with people.** Approving requests, OAuth consent, personal agent tokens, organization tokens, owner grants, instance-admin promotion, suspending or deleting organizations, deleting projects or users. Explain how the user does them in the Studio.
9. **Settings through one model.** Every settings section (CORS too) goes through `get_settings` and `update_settings` with a `section`. Members and roles: `list_members`, `update_members`, `invite_members`, `list_roles`, `upsert_role`, `delete_role` (`scope: "organization"` for the organization); datasets: `update_dataset`. The rest goes through `call_api`; `describe_api { filter }` finds a route and `{ route }` gives its body.
10. **Load the toolsets you need.** Your client lists the core tools by default. Connect with `/mcp?toolsets=core,admin` and add `schema`, `organizations`, `email`, `analytics`, `ai`, `instance` as the task needs (or `all`). An unlisted tool runs through `call_tool { name, arguments }` (`describe: true` gives its inputSchema) with the same permissions and approvals ([Toolsets](../../docs/reference/mcp-tools.md#toolsets)).
11. **Respect the schema's owner.** `get_schema` reports it. `code`: the site's repository owns the schema and Structure; live writes answer `409 schema_managed_in_code`. `live` (every new project until its first deploy from code): `upsert_type` edits it. Ask where the site's code is before you model live, and never take a code-owned schema over without the user's agreement.

## Quick Reference

### Project

- [project-settings](references/project-settings.md) - the settings model, General (defaults, caching, brand, modules of the project, archive), Websites and draft preview, CORS, webhooks, datasets, Languages and URLs, Structure, instructions (levels, activations, lock, versions, preview), new-project checklist
- [form-examples](references/form-examples.md) - five website forms to adapt with `create_form` and `update_form`: contact, newsletter, quote request, job application, event registration
- [dashboards](references/dashboards.md) - the project, organization and instance dashboards: the widgets a person sees, widget data (`get_widget_data`), the project dashboard's templates and definition
- [live-schema-and-forms](references/live-schema-and-forms.md) - a live schema for a project without a repository, `upsert_type` with `ifVersion`, `include`, renames at any depth, website forms and their settings, test submissions, the Submissions work queue

### Access

- [people-and-roles](references/people-and-roles.md) - built-in roles, members, invitations, custom roles, instance users (filters, edit, project and organization roles, sign-ins and sessions), sign-in methods (password, magic link, links only and its lock-out guard), required two-factor authentication, what a person may do, "See as another user" (people only), member profiles, discussion permissions and moderation, approval rules
- [organizations](references/organizations.md) - organization roles, members, creating and transferring projects, quotas, organization modules, suspension
- [tokens-and-agents](references/tokens-and-agents.md) - `whoami`, picking a role, creating and revoking tokens, agent policies, approvals, people-only credentials, instance tokens (`read` and `ops`), connecting another agent

### Instance and operations

- [modules-and-plugins](references/modules-and-plugins.md) - modules at three levels and how they differ from plugins, plugin catalog, instance and project switches, bundled plugin installs, plugin settings pages
- [notification-channels](references/notification-channels.md) - chat, email and SMS channels, rules, deliveries
- [chat-channels](references/chat-channels.md) - the chat module
- [digests](references/digests.md) - scheduled email digests
- [email](references/email.md) - project email delivery, providers, tests, domain checks, sandbox, suppressions, the organization transport and the server's own
- [custom-agents](references/custom-agents.md) - custom AI agents (the agents module): create with a dry run, role and autonomy, limits and budgets, start and follow runs, held calls in Tasks, kill switches, revert
- [ai-provider](references/ai-provider.md) - the server LLM: providers, model chain and fallbacks, keys, vision, verification, costs; AI per project (on/off, its own model set and tests, budget per day, week or month, roles, assistant), `ai:use` and the AI log
- [firewall](references/firewall.md) - project and instance rules, monitor then enforce, AI-crawler presets, lists, sign-ins, live traffic, blocking a client, lockout safety, trusted proxies
- [backups-and-storage](references/backups-and-storage.md) - new instance setup, health checks, storage, other files and orphans, snapshots, backup targets, server backups and the backups hub, export, import and promote, revision retention, activity log, saved filters, what is logged and logging limits
- [site-address-and-setup](references/site-address-and-setup.md) - the first-run setup status, giving the server its domain (dry run with what it affects, the reachability check and its causes, certificate, redirect), project hosts and Check from outside (`call_api` on `/v1/instance/site-address/…`), email test causes, the install script on the host
- [updates](references/updates.md) - new releases (`get_instance_status { part: "updates" }`), security fixes, `start_update` (held for approval), `separe-server upgrade`, rollback, git and Docker steps
- [analytics](references/analytics.md) - traffic and slow queries, alert rules, analytics settings, erasing data

## How to Use

1. Apply the Global Rules to every call.
2. Read the one reference that matches the request; read a second only when the task crosses areas (a new site touches project-settings and tokens-and-agents).
3. Each reference names its tools, the dry run and confirmation for each change, and links the docs page for depth. When a reference and the server disagree, the server wins: check with `search_docs` and tell the user.
4. Finish by telling the user what changed, what you left for them (secrets to store, people-only steps, host changes), and the next open item of `setup` from `get_project_context`.
