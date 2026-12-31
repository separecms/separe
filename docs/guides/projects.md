---
updated: 2026-12-31
---

# Projects

Create a project in the Studio, from the command line, over the API or with an agent, and set it up with the Getting started checklist. Every project belongs to an organization; a new server has the default organization.

Installing and configuring the server is on [Install and configure](../self-hosting/install-and-configure.md), and organizations on [Organizations](organizations.md).

**On this page**

- [New projects](#new-projects)
- [Let an agent create the project](#let-an-agent-create-the-project)
- [The default organization](#the-default-organization)
- [Projects home](#projects-home)
- [Getting started checklist](#getting-started-checklist)
- [Deleted projects](#deleted-projects)

## New projects

Organization administrators and developers (and instance admins) create projects on the Projects page:

1. Click **New project** (`/admin/new`).
2. Enter the **project name**. Under **Advanced** you can name the first dataset (default `production`; lowercase letters, digits, `-` and `_`).
3. Click **Create project**.

The project starts empty, with one public dataset and a schema you can edit in the Studio. Its dashboard opens, and the [Getting started checklist](#getting-started-checklist) there guides the rest: the content model, the website, the team, email, backups and an AI agent.

### Create a project from the command line

On the server, the CLI creates a project as the instance admin:

```bash
npx separe-server project create "Acme website"
```

It prints the project id and the next steps. Add `--dataset <name>` for another first dataset, and `--organization <id>` when the server has several organizations. To list the projects:

```bash
npx separe-server project list
```

See [`project`](../reference/cli/server.md#project).

### Create a project over the API

People, scripts and agents use the same API, `POST /v1/projects` or the MCP tool `create_project`:

```bash
curl -s -X POST "$SEPARE_URL/v1/projects" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "name": "Acme" }'
```

- **Input:** `{ "name", "dataset", "organizationId" }`. Only `name` is required. Any other key is refused with `400 bad_request`; `details.unknown` names it, and the hint names the tool for it (below).
- **Response:** `201 { project, hint }`, the project with you as its owner, and a hint with the next steps.
- **Organization:** every project belongs to an [organization](organizations.md). Pass `organizationId`, or leave it out when you belong to one organization. With several, the request fails with `400 organization_required`.
- **Who may:** an administrator or developer of the organization (a session, or their personal agent token with `admin`), an organization token, or an instance admin. Everyone else gets `401` or `403`.
- **Limits:** the organization's `projects` quota applies (`409 quota_exceeded`).

Everything else is set after the project exists:

- **The content model:** `defineType` in `separe.config.ts`, then `separe schema deploy`. On a live schema, `PUT /v1/projects/:id/schema/types/:name` or `upsert_type`.
- **The website's forms:** `defineForm`, then `separe schema deploy`. On a live schema, `POST /v1/projects/:id/forms` or `create_form` ([Forms](forms.md)).
- **The website's origin:** `POST /v1/projects/:id/cors` (`call_api`).
- **The preview URL:** `PATCH /v1/projects/:id` with `settings.preview`, or `update_settings` (`project`).
- **Languages:** `PATCH /v1/projects/:id/i18n`, or `update_settings` (`i18n`).
- **More datasets:** `POST /v1/projects/:id/datasets` with `{ name, visibility? }` (`call_api`).
- **The team:** `POST /v1/projects/:id/members` (`call_api`).

## Let an agent create the project

Next to the name form, the card **Let an agent create it** shows how an agent gets in. It has two steps:

1. **Connect your coding agent** with your account. The card shows the command, the Claude Code command and the JSON config, all with only the instance's MCP URL:

   ```bash
   npx separe agents mcp --url https://cms.example.com
   ```

   The agent opens Separe in the browser the first time. On the consent screen, tick `admin` so it can create projects. A client without OAuth uses a personal agent token instead: the card links to Account › Connections with the create dialog (`/admin/account/connections?agent-token=new&role=same`).
2. **Ask it.** A prompt to copy, with the name you typed:

   ```text
   Create a Separe project called "Acme website" for the website in this
   repository. Read the website's code, model the content types it needs in
   separe.config.ts and deploy them, and add its forms with the fields the
   website's forms have. Tell me what you plan to create before you create
   anything.
   ```

**Who gets `create_project`.** An account connection acts as you. The agent gets the tool when you are an administrator or developer of an organization (or an instance admin), and the connection has the `admin` permission (ticked on the consent screen, or **Same as my role** on a token). An organization token (`tsg_…`) does the same without a person ([Organizations: organization tokens](organizations.md#organization-tokens)). Tokens of other people, or tokens limited to fewer permissions than `admin`, do not get it.

**What the agent then does:**

1. Calls `create_project` with the name.
2. Models the content types and forms in the site's `separe.config.ts`, with `defineType` and `defineForm`.
3. Runs `separe schema diff` and `separe schema deploy`. This first deploy makes the schema managed in code.
4. Sets up the website with `update_settings` (preview URL, languages) and `call_api` (CORS origin, which waits for a person's approval in All tasks).

Without a repository, it adds the types to the live schema with `upsert_type` and `create_form` instead. The hint of `create_project` lists these steps, and `get_project_context` (its `setup` checklist) says what is left, with the tools for each item. See [AI agents](ai-agents.md#let-an-agent-create-a-project).

## The default organization

Every project belongs to an [organization](organizations.md). A new instance has one, the **default organization** (id `org_default`). The setup wizard's account becomes its administrator, and the first project goes into it.

It is named once, on the first start, after the host of `SEPARE_PUBLIC_URL`: `https://cms.example.com` gives "cms.example.com" with the slug `cms-example-com`. With a local URL it is named "Default".

To rename it:

```http
PATCH /v1/organizations/org_default
Content-Type: application/json

{ "name": "Acme" }
```

Instance admins create more organizations with `POST /v1/organizations` or the MCP tool `create_organization`.

## Projects home

After sign-in, the Studio opens the project you last worked in (or the only one) on Content. **Projects** in the top bar (`/admin/projects`) opens the current organization's home. It lists your projects one per row:

- **Project**: the full name and the project ID.
- **Health** (project admins): *Healthy*, *Check* (a warning), *Needs attention* (a failure) or *Not set up* (nothing fails, but the project has no content model or nothing published yet). Hover or focus it for the problems or the next setup step. Problems are emails that failed in the last 24 hours (or a failing email provider), webhooks that keep failing, and a backup schedule whose last run failed.
- **Your role** in the project.
- **Members** (project admins): how many people are members of the project.
- **Languages** and **Created**.

**New project** opens [New projects](#new-projects). On a new instance without projects, the page explains the steps (name it, model the content, add forms, connect the website) and offers **Create a project**.

Each row also shows the project's progress (**Setup**, such as *5 of 7*). What the project needs next is on its dashboard, under **Getting started** ([Studio › Dashboard](studio.md#dashboard)). A project without document types opens on its dashboard.

For scripts, the same data comes from `GET /v1/projects?include=status`. Each project gets a `status`. `health` and `members` are included for the project's admins only:

```text
status: { done, total, next, health?, members? }
health: { status: "ok" | "warning" | "error",
          issues: [{ id: "email" | "webhooks" | "backups" | "archived", level, title, detail, href }] }
```

Agents get the same per project from `get_project_context` (`setup.next`, `setup.health`).

## Getting started checklist

Each project dashboard opens with a **Getting started** card until everything is done. For a new, empty project it is the guide to setting it up.

- The first open item is the **next step**, with one button that does it and a link to the guide.
- A new project lists the other open steps below it. Once half of the steps are done the card is compact: **Show all steps** opens the rest and the completed ones.
- The server computes the list from the project's real state every time. Nothing is ticked by hand.
- People without the admin permission see only the items they can act on.
- **Your part** under an open step lists what only a person does, by the [agent boundaries](../reference/permissions.md#agent-boundaries), with a link to the screen. Each part is labelled:
  - **Only a person**: no agent can do it, such as creating a token or inviting people.
  - **Agent asks, you approve**: an agent's request waits for a person in **All tasks**, such as allowing the website's origin.

  A part gets a tick as soon as it is taken, also while the step itself is still open: a read token exists, but no website has used it yet.
- **Hide** dismisses the card for you in this project. The dashboard header then shows **Getting started 4/7** to bring it back. The card disappears for good once every item is done.

The items, and when each one is done:

1. **Define your content model:** the schema has a document type (form types do not count). Model it in the site's `separe.config.ts` and deploy it, or ask an agent to read the website's code and do it. Without a repository, an admin chooses **Edit in the Studio** on the Schema screen and adds the types there. Opens Schema.
2. **Publish your first document:** the default dataset has a published document. Opens Content.
3. **Connect your website:** a CORS origin or a preview URL is set, or a read-only token has been used. Opens the **Connect your website** dialog: the address and framework, CORS and the draft preview URL, then **Create a read token** (shown once) with the env file for the framework. Settings › Websites has the same steps.
4. **Invite your team:** the project has another member or a pending invitation. Opens Settings › Members.
5. **Send real email:** the project's [delivery status](../self-hosting/email.md#delivery-status) is `delivers`. Otherwise the detail says what happens instead: the dev inbox, the server log, missing settings, sandbox mode or the last error. Opens Settings › Email › Delivery.
6. **Schedule backups:** an enabled snapshot schedule exists, or [server backups](../self-hosting/server-backups.md) run on a schedule (they cover every project). Opens Settings › Data › Backups.
7. **Connect an AI agent:** an OAuth connection exists, or a token with more than `content:read` and `content:create` has been used. Opens the **Connect an agent** dialog (also in Settings › API › Connections). You connect with your account and allow the agent on the consent screen ([Connect an agent](../getting-started/connect-an-agent.md#1-connect-with-your-account)); a project agent token is only for CI, builds and shared bots.

### The checklist for scripts and agents

Read it. The request:

```http
GET /v1/projects/:projectId/onboarding
```

The response:

```text
{ projectId,
  items: [{ id, title, description, done, detail, href, docs, adminOnly, tools, person? }],
  done, total, complete, dismissed, dismissedAt, next, health? }
```

- **`next`** is the first open item the caller can do, or `null`.
- **`tools`** are the MCP tools an agent uses for the item:
  - `content_model`: `get_schema`, `upsert_type`;
  - `first_publish`: `create_document`, `publish`;
  - `website`: `update_settings` (the preview URL);
  - `team`: none;
  - `email`: `get_settings`, `send_test_email`;
  - `backups`: `create_snapshot`, `call_api`;
  - `agent`: none.
- **`person`** lists the parts of the item that are a person's by the [agent boundaries](../reference/permissions.md#agent-boundaries), and `person.url` is the Studio screen to open. Each step has a `tier`: `studio` means no agent can do it, `approval` means an agent's call waits for a person in All tasks. `done` says whether the step is taken. An agent tells the user the steps that are not done and gives them the link.
  - `website`: the read token (`studio`; done when the project has one, used or not) and the CORS origin (`approval`);
  - `team`: inviting people (`studio`);
  - `email`: the transport and its credentials (`studio`; done in sandbox mode too, and not while the last email failed);
  - `agent`: connecting the agent with your account on the consent screen (`studio`), and a project agent token for CI, builds and shared bots (`studio`; done when the project has one, used or not).
- **The `email` item** also has `email`, the [delivery status](../self-hosting/email.md#delivery-status).
- **`health`** (admins only) is described under [Projects home](#projects-home).

Hide or show the card for the signed-in user. A token without a user gets `400 onboarding_needs_user`.

```http
PUT /v1/projects/:projectId/onboarding
Content-Type: application/json

{ "dismissed": true }
```

Agents get the same list as `setup` from the MCP tool `get_project_context`.

## Deleted projects

A deleted project can be restored for **90 days**, exactly as it was. After that the server deletes it for good.

### Delete a project

1. Open **Settings › General** and choose **Delete project…**.
2. Read what happens, type the project ID and choose **Delete project**.

The project's owners and admins, administrators of its [organization](organizations.md) and instance admins can delete it. Agents and tokens cannot.

At once:

- **Its website and API stop.** Every address of the project answers `404`, as for a project that does not exist: content, files, project hosts, forms, incoming webhooks, calendar feeds, MCP and its tokens.
- **Nothing runs for it.** No scheduled publishing, automations, webhooks, AI agents, digests, emails or backups, its organization's backup policy included.
- **It is in no list.** It does not count for quotas and usage either.

After the delete, the message offers **Undo** to those who can restore it.

### Restore a project

Administrators of the organization and instance admins restore it:

- **Organization settings › Deleted projects** lists the organization's deleted projects. The organization's Projects page links to it.
- **Server admin › Deleted projects** lists those of every organization.

Each row says who deleted the project, when, how long it can be restored and how much space it takes. Choose **Restore**.

To keep the deleted project as it is and work on a copy, make a [new project from one of its snapshots](organization-backups.md#a-new-project-from-a-snapshot).

Everything is back: content, drafts, history, media, members, tokens, webhooks, settings, plugins and backups. Its website and API answer at the same addresses.

**What was due in the meantime does not run late.** The Studio lists it before you confirm:

- **Will not run any more**: scheduled releases and documents, waiting webhook deliveries and emails, automation and agent runs, reminders. Schedule or start again what still makes sense. A release is open again, with a note.
- **Goes on at its next time**: automations with a schedule, backups, digests and the goals of AI agents.

An undo within 10 minutes of the delete goes on as if nothing had happened.

What can stand in the way:

- **The organization's project quota is full**: `409 quota_exceeded`. Make room or raise the quota.
- **The storage or member quota is exceeded with it**: the restore works and says so. Uploads or invitations wait until there is room.
- **The organization is suspended**: only an instance admin can restore.
- **It was archived**: it comes back archived.
- **Another project has the same name**: that is fine, names are not unique.

### Delete for good

Choose the bin in the project's row, **Delete for good**, and type the project's name. It cannot be undone.

It removes the content, history, media, tokens, webhooks, settings and memberships. The activity log keeps its entries.

**Snapshots stay unless you check the box.** The dialog says how many there are, and where:

- **On the server disk**, in `snapshots/<project id>/` of the data folder.
- **On a target of the organization**, in `projects/<project id>/` of the target.
- **On the project's own targets**, where the target's settings put them.

The snapshots that stay are listed in **Organization settings › Backups**, with the date each goes. Snapshots on the server disk and on the organization's targets go when their retention ends; those without one stay until a person deletes them ([Snapshots of deleted projects](organization-backups.md#snapshots-of-deleted-projects)). The job that deletes a project after its days are over always leaves the snapshots.

**A new project from them.** **Organization settings › Deleted projects › Deleted for good, with snapshots** lists the project while snapshots of it are on an organization target or the server disk. **New project…** makes a project from one ([A new project from a snapshot](organization-backups.md#a-new-project-from-a-snapshot)). Snapshots on the project's own targets cannot be used from the Studio.

**An erasure request** under data protection law needs **Delete for good**, with the snapshots. [Backups of the whole server](../self-hosting/server-backups.md) still hold the project until they expire.

### How long projects are kept

**Server admin › Deleted projects › How long deleted projects are kept** (instance admins) sets the days, from 0 to 3650. It applies to the projects already in the list too: the Studio says how many would go, and asks.

With **0**, there is no way back: a delete is for good at once, and the delete dialog says so. When you have the snapshots deleted too and their target does not answer, the project is still deleted. The snapshots are then in the list of the organization's backups, and the server tries again every hour.

After a [server restore](../self-hosting/server-backups.md#restore) no project of the backup is deleted for good for 7 days. That leaves time to restore the one you came for.

### For agents and the API

An agent of an organization administrator sees the deleted projects:

```json
{ "tool": "list_projects", "arguments": { "deleted": true } }
```

Deleting, restoring and deleting for good are [a person's in the Studio](../reference/permissions.md#agent-boundaries). The routes are in [HTTP API: Deleted projects](../reference/http-api/projects.md#deleted-projects).

On the server:

```bash
npx separe-server project list --deleted
```

The activity log has `project.trashed` (deleted, can be restored), `project.restored` and `project.deleted` (deleted for good).
