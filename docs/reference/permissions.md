---
updated: 2027-01-02
---

# Permissions reference

Use this page to choose a role for a member or a token, or to find out why a request returned `403`. A `403` comes only from a project you are in; a project you are not in answers `404`, like an unknown id ([Projects a caller cannot see](../self-hosting/security.md#projects-a-caller-cannot-see)). To set up roles, tokens and private types step by step, read [Access control](../guides/access-control.md).

In the Studio: [What each role can do and see](../manual/roles.md), [Invite people and change roles](../manual/invite-people.md).

Every request is made by a **principal**:

- a signed-in user (session cookie);
- an API token or agent credential (bearer header);
- an anonymous caller.

Separe turns the principal into a set of permission strings for the project, optionally limited to some datasets and document types. It checks each operation against that set.

**On this page**

- [Permission strings](#permission-strings)
- [Built-in roles](#built-in-roles)
- [API tokens](#api-tokens)
- [Agent credentials and policies](#agent-credentials-and-policies)
- [Agent boundaries](#agent-boundaries)
- [Organizations](#organizations)
- [Anonymous access](#anonymous-access)
- [What each operation needs](#what-each-operation-needs)
- [Instance admins](#instance-admins)

## Permission strings

| Permission | Grants | Implies |
|---|---|---|
| `content:read` | Read content, history, schema and members | – |
| `content:write` | Write drafts | `content:read` |
| `content:publish` | Publish, unpublish and delete | `content:read` |
| `content:create` | Write-only: create private documents | – |
| `content:private-fields` | Read and write [private fields](schema/fields.md#private-fields) and form submissions | – |
| `assets:write` | Upload, edit and delete assets | `content:read` |
| `schema:write` | Change the schema | `content:read` |
| `analytics:read` | Read analytics | – |
| `admin` | Project administration | all of the above |
| `firewall:write` | Read and change the firewall | – |
| `automations:read` | Read automations and runs | – |
| `automations:write` | Change automations | – |
| `automations:run` | Start, retry and cancel runs | – |
| `email:read` | Read the email log and settings | – |
| `email:manage` | Change email settings, send and resend | – |
| `activity:read` | Read the activity log | – |
| `files:manage` | Manage the files outside the media library | – |
| `ai:use` | Use the server's LLM | – |
| `discussions:read` | Read the project's discussions (module `discussions`) | – |
| `discussions:write` | Start discussions, reply, react, follow (module `discussions`) | `discussions:read` |
| `preview:share` | Make and manage preview links (within the project's Who can share) | – |
| `mcp:manage` | Make and change custom MCP servers and their tokens that read (module `mcp_servers`) | – |
| `dictionary:register` | Write-only: register missing UI dictionary keys | – |

### What each permission covers

- **`content:read`**: read any perspective (`published`, `drafts`, `raw`) on public and private datasets. Also history, issue reports, schema read, the member list, `llms.txt` and `schema.json`. API tokens and agent credentials read private content only of the types their [type scope](#type-scope) names in `types.read`.
- **`content:write`**: mutations on `drafts.*` ids, and the actions `create`, `edit`, `discard` and `restore`.
- **`content:publish`**: the actions `publish`, `unpublish`, `delete` and `separe.action.document.visibility` ([private documents](../guides/access-control/private-content.md#private-documents)), and mutations on published ids (no `drafts.` prefix). In the Studio it also shows the members' emails ([Who sees whom](../guides/access-control.md#a-projects-members)).
- **`content:create`**: create new documents of the private types in the token's `types.write`, such as form submissions, with server-generated ids. It reads nothing, not even `content:read`. For [form tokens](../guides/access-control/private-content.md#tokens-and-private-data).
- **`content:private-fields`**: read and write personal data: the [private fields](schema/fields.md#private-fields) of the documents the credential reads (fields, tabs and fieldsets with `visibility: "private"`), and the submissions of [forms](../guides/forms.md). See [Private fields](#private-fields) and [Form submissions](#form-submissions).
- **`assets:write`**: upload, import and delete assets. Edit asset metadata (`title`, `altText`, `description`, `tags`, credit and license, `hotspot`, `crop`, `folder`).
- **`schema:write`**: replace the schema, and upsert and delete types.
- **`analytics:read`**: read the project's [analytics](../self-hosting/analytics.md): overview, timeseries, routes, queries, request log, agent usage and analytics settings.
  - The MCP tools `get_analytics_overview`, `list_analytics_queries` and `list_analytics_requests`, among the other read tools.
  - Dataset-scoped credentials see only their datasets.
  - Stack traces of 5xx errors need `admin`.
- **`admin`**: project settings, datasets, members, tokens, CORS origins, webhooks and backups. It is project-wide: a credential limited to datasets or document types never holds it ([API tokens](#api-tokens)).
- **`firewall:write`**: change the project [firewall](../self-hosting/firewall.md): mode, presets, rules, auto-ban and bans. Also read it (events, test console). It is project-wide like `admin`, so a credential limited to datasets or types never holds it.
- **`automations:read`**: list automations, their versions, step and trigger types, validation, runs and run logs, and failure alerts. In run logs, documents of types the reader cannot read are redacted.
- **`automations:write`**: save, enable, disable and delete automations. Dry runs and acknowledging failure alerts. People with it also set automation secrets, in the Studio ([Agent boundaries](#agent-boundaries)). Enabling never gives an automation more than the person or agent enabling it has.
- **`automations:run`**: start automations with a `manual`, `mcp` or `schedule` trigger on request, and retry and cancel runs. The run itself executes as the automation's run-as credential.
- **`email:read`**: the email log (recipients, subjects, status, events, transcripts), the email settings (never credentials), suppressions and the domain check. A message's body also needs read access to its source ([What each operation needs](#email-and-dictionary)). Without it, the message's recipients are masked too (`j***@example.com`, `recipientsHidden: true`), and searching the log by an address (`to`, or `q` with an `@`) needs `admin`.
- **`email:manage`**: change the email settings and credentials, send test emails, resend emails and create the events token. Adding and removing suppressed addresses by hand also needs `admin` (everyone else sees them masked).
- **`activity:read`**: read the project's [activity log](../guides/activity.md): events, facets, the live stream, exports and archived months. Also the MCP tools `list_activity` (its `exportUrl` is the export) and `get_activity_event`.
  - Dataset-scoped credentials see only their datasets, private datasets only their readers, and type-scoped roles only their types' content events.
  - Owners and admins have it. Grant it to others with a custom role or a token.
  - Changing the activity settings needs `admin`.
- **`files:manage`**: [Attachments](../guides/images-and-media/other-files-and-privacy.md#attachments), the files outside the media library: comment attachments, form uploads, files of private documents and plugin sources. List, preview and download them (also as a ZIP), delete them by each source's rule, copy them to the library (with `assets:write`), and the orphans report and its cleanup. Also the MCP tools `list_other_files`, `copy_file_to_library` and `clean_up_orphaned_files` (deleting is Studio only for agents), and the storage by source of the project.
  - Owners and admins have it. Grant it to others with a custom role (project or organization) or a token.
  - Each file still follows the documents that use it: a credential sees a comment attachment only when it may read the comment's document, and a form upload only with the grant for the form's private type.
  - Dataset-scoped credentials see the files of their datasets. The orphans report covers the whole project, so it needs the permission in every dataset.
- **`ai:use`**: use the server's LLM in the project: AI actions (`run_agent_action`, the Studio's ✨ menus), saved AI actions, the assistant, starting custom agent runs, AI translation (the `llm` provider) and plugins' `ctx.llm`. Writes still need `content:write`. It is granted per project, never by a role list:
  - instance admins always, when the server has an LLM;
  - members while the project may use the server's models and their role is in `settings.ai.roles`, or their custom role grants `ai:use`;
  - tokens while AI is on and the token was given `ai:use`, or its role is in the roles.

  See [Server AI: who may use AI](../guides/ai/projects.md#who-may-use-ai-aiuse).
- **`discussions:read`**: read the project's [discussions](../guides/discussions.md): the list, the posts, the categories, the people to mention and the history. Follow and unfollow them. A person needs only this; a project token without a person also needs `discussions:write`, so a website's read token never reads them. See [Discussions](#discussions).
- **`discussions:write`**: start discussions, reply, edit and trash your own posts, react and upload files. Moderation (pin, lock, categories, other people's posts) needs `admin`.
- **`preview:share`**: make, change and revoke [preview links](../guides/preview-links.md) to the documents, releases and files you read, and list them. See [Preview links](#preview-links).
- **`mcp:manage`**: list, make, change and delete the project's [custom MCP servers](../guides/mcp-servers.md), make tokens for them that read, and disconnect people. Also the MCP tools `list_mcp_servers` and `upsert_mcp_server`. See [Custom MCP servers](#custom-mcp-servers).
  - Owners and admins have it. Grant it to others with a custom role.
  - It gives no content away that its holder cannot read or change (`403 mcp_server_beyond_access`).
  - A token that can write needs `admin`.
- **`dictionary:register`**: register UI dictionary keys a website uses but the dictionary lacks, with `POST /p/:projectId/v1/i18n/dictionary/missing` or MCP `register_dictionary_keys`. It creates new keys marked "new" and nothing else. It never changes an existing key and reads nothing, not even `content:read`. For a website's [development token](../guides/localization.md#the-token). `content:publish` includes it.

### How permissions combine

- `content:write`, `content:publish`, `assets:write` and `schema:write` include `content:read`. No other permission does.
- `content:private-fields` includes nothing, and nothing includes it except `admin`. It works with the read and write permissions a credential has: it widens what they reach, never what they may do.
- The module permissions (`analytics:read`, `firewall:write`, `automations:*`, `email:*`, `activity:read`, `files:manage`, `ai:use`, `discussions:*`, `preview:share`, `mcp:manage`) cover their own area only. A credential that holds only such permissions reads content like an anonymous visitor: published documents of public datasets. Drafts, private datasets, history, the schema and the project need `content:read` (`403 forbidden` with `required: "content:read"`).
- Give a token `content:read` as well when it needs to read content, for example an automations or email token whose work refers to documents. Enabling an automation whose steps read content needs it too.
- Over MCP, such a credential lists the tools of its permissions (for example `get_analytics_overview`), `whoami`, `list_projects` and the tools that check each call themselves: `call_api`, `call_tool`, `describe_api` and `get_settings`. The server instructions leave out the content model, and resources and prompts need `content:read`.
- `content:publish` includes `dictionary:register`.
- `discussions:write` includes `discussions:read`.
- `admin` expands to every permission except `ai:use`. The project's AI settings decide `ai:use`.

> [!NOTE]
> `content:publish` does not imply `content:write`. A token with only `content:publish` can publish, unpublish and delete documents, including the draft these actions remove or write. It cannot create or edit drafts. Give a publishing bot both permissions when it also edits content.

### Your own draft

A person with `content:write` but not `content:publish` may do two more things:

- **Delete a draft they created themselves that was never published**, with [`sanity.action.document.delete`](mutations-and-actions.md#document-actions). All of these must hold:
  - The caller is a person signed in to the Studio. Agents, tokens and "See as" never qualify.
  - The server's own write log says that they created it. The document's fields and the request are not asked.
  - No version of it was ever published, no open release holds one, and no schedule waits for it.
  - Dataset and type scopes, private types, locks and references apply as for every delete.
  - It goes to the Trash. Anything else answers `403 forbidden`.
- **Ask for a review of a draft** that no [review rule](../guides/approvals.md#asking-without-a-rule) covers. People who may publish the document answer it.

[`data/info`](http-api/documents.md) says `mayDelete: true` for such a draft, and `review.mayAsk` where asking is possible.

### Private fields

`content:private-fields` decides who reads and writes [private fields](schema/fields.md#private-fields): fields, tabs and fieldsets of a public document type marked `visibility: "private"`.

- **Roles:** owner, admin, developer, editor and contributor have it. Viewer does not.
- **Tokens:** a token with a role gets its role's answer. A custom permission list has it only when it names it. A website's read token (`["content:read"]`) does not.
- **Custom roles** (project and organization): tick **Private fields** in the role's permissions, or add `content:private-fields` to its list.
- **Agents** get it through their role: the default agent role, contributor, has it. A personal agent token or OAuth connection never holds more than its user's role. Starting an [AI agent](../guides/ai-agents.md) whose role has it needs it too (`403 ai_agent_exceeds_starter`).
- **Preview links** read with `content:read` alone: the people a link is shared with never see private fields.
- It is dataset-scoped like the other content permissions.

Without it:

- Reads leave the fields out on every path: documents, queries (filters, ordering, `->`, `...`), drafts, releases, search, history, exports, webhooks and live events.
- Writes keep the stored values of fields left out. A write that changes or removes a private value is refused with `403 private_field_forbidden`; `details.fields` names them. A new document may set them.

### Form submissions

The submissions of a [form](../guides/forms.md) hold visitors' personal data. Reading them needs `content:private-fields` as well as `content:read`, and the type in the [type scope](#type-scope) for tokens and custom roles with one. Other [private types](../guides/access-control/private-content.md#private-types), such as a handbook, need `content:read` only.

- **Who reads them:** owner, admin, developer, editor and contributor. A viewer does not.
- **Tokens and custom roles:** add `content:private-fields` to the permission list. A viewer token whose type scope names the form still reads none.
- **Every read path** leaves them out without it: queries (`*`, by id, `->`, `references()`, `count()`, sub-queries), documents, history, search, the activity log, the Trash, exports, backlinks, dataset counts, releases, MCP tools and AI runs. The Studio shows no **Submissions** screen.
- **Refusal:** a caller with `content:read` that asks for a form or its submissions gets `403 form_submissions_forbidden`. `details.required` is `content:private-fields`, and the `hint` says who has it. A caller without `content:read` gets `404`, as before.
- **Writes:** a new document of a form type from such a writer is refused with the same code. A submission it cannot read does not exist for it (`404`).
- **Intake:** visitors' submissions through the form endpoint and write-only form tokens (`content:create`) are unchanged.
- **Schedules:** a scheduled release or single-document schedule that holds a submission publishes it while the person or token who scheduled it still has `content:private-fields`. Otherwise nothing is published and it [waits for a person](../guides/releases.md#whose-right-it-runs-with).

## Built-in roles

Users get permissions through their role in a project, and API tokens through theirs ([API tokens](#api-tokens)). A user has exactly one role per project.

| Role | Read | Write drafts | Publish | Assets | Schema | Modules | Automations: read, run | Automations: write | Discussions | `admin` |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `owner` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | read, write | ✓ |
| `admin` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | read, write | ✓ |
| `developer` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | read, write | – |
| `editor` | ✓ | ✓ | ✓ | ✓ | – | – | ✓ | – | read, write | – |
| `contributor` | ✓ | ✓ | – | ✓ | – | – | – | – | read, write | – |
| `viewer` | ✓ | – | – | – | – | – | – | – | read | – |

The columns are the permissions `content:read`, `content:write`, `content:publish`, `assets:write`, `schema:write`, `automations:read` with `automations:run`, `automations:write`, `discussions:read` and `discussions:write`, and `admin`. **Modules** stands for `analytics:read`, `firewall:write`, `email:read` and `email:manage`.

- **owner** and **admin** hold every permission, including `activity:read`, `files:manage`, `mcp:manage` and the write-only `content:create` and `dictionary:register`. Both may delete the project. Only an owner manages owners ([Rules of the members API](#rules-of-the-members-api)).
- **`ai:use`** is not part of any role. By default, owners and admins may use AI once the project may use the server's models ([Server AI](../guides/ai/projects.md#who-may-use-ai-aiuse)).
- **developer** holds everything except `admin`, `content:create`, `dictionary:register`, `activity:read`, `files:manage` and `mcp:manage`. It may still register dictionary keys, because `content:publish` implies `dictionary:register`.
- **contributor** is the usual role for agent tokens: agents draft, people publish.
- **`content:private-fields`** belongs to owner, admin, developer, editor and contributor. Viewers do not read private fields or form submissions. See [Private fields](#private-fields) and [Form submissions](#form-submissions).
- **The discussion permissions** grant nothing while the [discussions](../guides/discussions.md) module is off.
- **`preview:share`** belongs to owner, admin, developer and editor. Contributors and viewers do not share previews. The project's **Who can share** decides whether it is enough to make links ([Preview links](#preview-links)).
- **viewer**: like everyone who reads a type, it can keep [personal database views](../guides/notion-style-pages/database-views.md#database-views) and export them as CSV.

### Approval tasks

Automation approval tasks need no `automations:*` permission. An assignee, an owner or an admin decides them, in [Tasks](../guides/ai-agents.md#tasks). The rules for people and agents are under [Automations and tasks](#automations-and-tasks).

### Rules of the members API

- Only an `owner` can grant the `owner` role, change an owner's role or remove an owner.
- A project must keep at least one owner.
- The same rules hold for bulk changes (`PATCH …/members`, `409 last_owner`), which are all-or-nothing per project ([Bulk changes](../guides/access-control/members.md#bulk-changes)).
- Deleting a project needs `admin` (owners, admins, administrators of its organization and instance admins), a person signed in (agents and tokens get `403 studio_only`) and `?confirm=<projectId>`.
- Restoring a deleted project and deleting it for good need an administrator of its organization or an instance admin, signed in. How long projects are kept is the instance admin's ([Deleted projects](../guides/projects.md#deleted-projects)).
- Who sees which members, emails and account details, and whom one may mention: [Access control: who sees whom](../guides/access-control.md#who-sees-whom).

### Custom roles

Besides the built-in roles, projects can define **custom roles** (the advanced layer). A custom role is a named permission set with an optional dataset scope, a [type scope](#type-scope) and an optional [write scope](#write-scope). An example is a "Blog editor" limited to `post` and `category`.

Documents outside a role's read scope look missing to its members. See [Access control: custom roles](../guides/access-control/members.md#custom-roles).

An organization can define custom roles for all its projects too: **organization roles** (`orl_…`). They have the same permission set, type scope and write scope, never `admin`, and no dataset scope. A member's access resolves the same way for both kinds, and an organization role applies only in projects of its organization. See [Organization custom roles](../guides/access-control/members.md#organization-custom-roles).

### Type scope

Roles, API tokens, personal agent tokens, OAuth connections and instance tokens share one shape for the document types they reach:

```json
{ "types": { "read": ["*", "lead"], "write": ["post"] } }
```

- **`read`**: `null` reads every type, private content included. A list reads the named types, all of their documents (private ones too).
- **`"*"` in `read`**: adds every other type, without its private content. Private content is a document of a [private type](../guides/access-control/private-content.md#private-types), a [private document](../guides/access-control/private-content.md#private-documents) or a page under a private page.
- **`separe.privateMedia` in `read`**: adds the [private files of the media library](../guides/images-and-media/private-files.md#who-opens-a-private-file). It is no document type, and only tokens need it: members with `content:read` see those files.
- **`write`**: `null` writes every type, or a list of types. Writes to other types return `403 type_not_allowed`.
- **`write` stays within `read`.** On save, types in `write` are added to a `read` list without `"*"`, and a `write` of `null` with such a list becomes that list. A save is never refused for it.
- **A key you leave out keeps its value** on `PATCH` (role, token or agent token).
- **Defaults.** Roles: `{ "read": null, "write": null }`. Tokens and agent credentials: `{ "read": ["*"], "write": null }`, so they never read private content unless a type is named. `admin` tokens read every type: their `"*"` includes private content.
- **Names** must be document types of the project or `separe.privateMedia` (`400 bad_request` lists the known ones). `"*"` is only for `read`.
- **No escalation.** A token is never created or changed to reach a type or private content the caller cannot (`403 type_not_allowed`).
- **Agents acting for a person** (a personal agent token, an OAuth connection) are held to their own scope and to their person's role scope at once.

`GET /v1/projects/:projectId` and MCP `get_project_context` return the caller's scope as `scope: { datasets, types: { read, write }, writeScopes }`. `writeScopes` lists the [write scopes](#write-scope) that apply (all of them; an empty list is no limit). With one, `create` names the types the caller can create, each with its start values.

### Write scope

A write scope limits which **documents**, which **fields** and which **languages** its holder changes. The type scope decides the types; the write scope narrows the changes inside them. In the Studio it is called **Limit on changes**.

These can have one:

- custom roles and organization roles;
- project tokens;
- personal agent tokens and connected apps (OAuth);
- custom AI agents.

```json
{ "writeScope": { "filter": "office._ref == \"office-north\"", "fields": ["title", "body"], "locales": ["de"] } }
```

- **`filter`**: a condition a document must match, or `null` for every document ([The filter](#the-filter)).
- **`fields`**: the top-level fields that may change, or `null` for every field. An empty list allows none.
- **`locales`**: the languages that may change, or `null` for every language ([Languages](#languages)). An empty list allows none.
- **`writeScope: null`**, the default, is no limit. A key left out is no limit of that kind. Several keys at once apply together: all of them must allow the change.

A write scope hides nothing. Its holder reads what the [type scope](#type-scope) lets them read.

Guide: [Limit a role to some documents, fields or languages](../guides/access-control/members.md#limit-a-role-to-some-documents-fields-or-languages).

#### The filter

A [GROQ-lite](groq-lite.md) condition on the document's own fields, at most 1,000 characters.

- **Operators:** `==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `&&`, `||`, `!`.
- **Functions:** `defined`, `coalesce`, `count`, `length`, `lower`, `upper`, `references` and `identity`. `references` can be asked five times.
- **`identity()`** is the person who holds the role, or the person a personal agent token or a connected app acts for. A project token and an AI agent belong to nobody, so a limit of theirs that asks for `identity()` is refused (`422 invalid_write_filter`).
- **Not allowed:** `->`, sub-queries and parameters, because another document would decide who may edit this one. Fields that change with every save (`_rev`, `_updatedAt`) are refused too.

```groq
office._ref == "office-north"
owner.id == identity()
_sites[0] == "brand-a" && count(_sites) == 1
```

`"brand-a" in _sites` also matches documents that are on more websites. The third example matches only documents of one website.

#### Languages

What `locales` allows depends on how a type keeps its languages ([Localization](../guides/localization.md)):

- **One document per language:** a document is inside the limit when its language is in the list. Its holder creates, edits, publishes and deletes documents in these languages, and no others.
- **All languages in one document:** only the texts in these languages may change, also inside blocks, lists and objects. Everything else stays as it is: other languages, fields without languages, and the number and order of blocks.
- **No translated text at all:** nothing may change.

A language the project does not have is a warning, not an error. The limit then allows nothing for it.

#### What it checks

With a `filter`:

- The published version and the draft must both match (`403 document_out_of_scope`). A version in a release must match when it is changed, published or removed, also when it goes with a deleted document or comes back with it.
- The fields the filter reads stay as they are on an existing document (`403 field_not_writable` with `details.frozen`). Nobody moves a document in or out of their own limit. `references()` reads the whole document, so it keeps no field; the result must still match.
- The saved document must match too. A new document starts with the values the filter names with `==` or `in`; the caller gets them as `create`. A copy of a document starts with them as well.
- When a page moves, all the pages below it must match too.

With `fields`:

- Only these fields differ after the change. A replace that sends the other fields unchanged is fine.
- Creating, unpublishing, deleting and sharing a document change it as a whole, so they are refused (`403 field_not_writable` with `details.action`).
- Deleting a document and creating it again in one request is refused as well.
- Publishing is refused while the draft holds changes to other fields (`403 publish_out_of_scope`). `details.fields` names them.

With `locales`:

- A document in another language is refused (`403 document_out_of_scope`).
- In a type with all languages in one document, a change to anything else is refused (`403 field_not_writable`). `details.paths` names the places, for example `title.en`.
- Such a document cannot be created, unpublished, deleted or shared by its holder, as with `fields`.
- Publishing is refused while the draft holds changes in other languages (`403 publish_out_of_scope`).
- A translation job and the AI translation leave out the other languages and say so (`skipped`, reason `out_of_scope`).

Changes the server makes are not counted as the caller's: fields that the server or a plugin fills on save, for example a slug or a date, shared fields copied to translations, and translations that follow a moved page.

#### Where it applies

- **Every write of content**, on every path: mutations, actions, bulk actions, imports, upserts, history restores, the Trash, releases, schedules, AI actions and proposals, MCP tools, and form submissions edited in the Studio.
- **Schedules and planned releases** are checked again when they are due, against the person who planned them. A plan its owner may not publish waits for a person.
- **Several limits add up.** A credential that acts for a person is held to its own limit and to the person's. A run of an AI agent is held to the agent's limit and to the limit of whoever started it. A token linked to an AI agent is held to both. None of them can widen another.
- **A stored write scope that cannot be read allows no changes** until an admin sets it again.

#### Rules

- Not together with `admin`, `schema:write`, `automations:write` or `content:create` (`422 write_scope_not_available`). With these permissions the limit could be changed or avoided. The built-in roles have no write scope.
- Where the permissions come from a person's role or a consent screen, the limit is accepted and these permissions are left out for as long as it is there. That is so for connected apps and for a personal agent token that is **Same as my role**.
- Removing the limit from a token or an app that then administers again needs a [step-up confirmation](../self-hosting/security.md#step-up-confirmation) (`403 reauth_required`), and a security notice goes out.
- Organization tokens and instance tokens have no write scope.
- A person sets the limit of a credential or an agent. An agent never changes one ([Agent boundaries](#agent-boundaries)).
- A changed limit applies to the next request. Nobody signs in again. A translation job that is already running ends with the limit it started with.
- An agent's call that waits for approval runs with the agent's access. So its holder approves it only when the agent may change nothing they may not, for example their own agent. Drafts and proposals inside their limit are theirs to decide.

#### What stays possible

A write scope covers content. Its holder can still, with the permission for it:

- read everything their type scope allows, and link to any document they can read;
- edit files of the media library with `assets:write`, also files that documents outside the limit use;
- write comments, tasks and notes, approve a review they are asked for, and answer an automation that waits for a person;
- change the UI dictionary and redirects;
- start an automation with `automations:run`. It writes with its own credential;
- change a document inside the limit that shows in other places, for example an author on many pages;
- change the fields that translations share: saving the source document updates its translations, also those outside the limit;
- change the addresses below a page: a new slug of a page inside the limit moves the addresses of the pages under it.

Leave these permissions out of the role to close them.

## API tokens

Tokens are bearer secrets of the form `tsk_<43 base64url characters>`. Only their SHA-256 hash is stored, so a lost secret cannot be recovered. Create a new token instead.

Each token belongs to **one project**. To create one:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/tokens" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "label": "CI read", "role": "viewer", "datasets": ["production"] }'
```

The response contains `secret` (shown once) and an `mcp` object with a ready `claude mcp add` command. See [HTTP API: tokens](http-api/projects.md#tokens).

In the Studio, **Settings › API › Tokens › New token** asks for the role first. **Advanced** holds custom permissions, the document types and datasets.

### Token properties

- **`role`**: `viewer`, `contributor`, `editor`, `developer` or `admin`, with the permissions of the [built-in role](#built-in-roles) of that name. `owner` is for people only. An `admin` token holds `admin`, which expands to every permission. `null` for a token with a custom permission list.
- **`permissions`**: the role's permissions, or a custom list (the advanced layer). A custom list is any subset of the [permission strings](#permission-strings), for special tokens such as a form intake token (`["content:create"]`) or a dictionary token (`["dictionary:register"]`). A project token whose list is exactly what the `editor` role held in an earlier release (content, assets, automations and discussions, without `preview:share`) is the `editor` role: it shares previews and starts AI agents of the editor role. Other lists stay custom.
- **`datasets`**: an optional allow-list of dataset names. `null` (the default) means all datasets.
- **`label`**: free text shown in the Studio.
- **`prefix`**: the first 12 characters of the secret, for recognising it in lists.
- **`rateLimit`**: requests per minute. `null` means no limit. Exceeding it returns `429 rate_limited` with `Retry-After`.
- **`types`**: the [type scope](#type-scope) `{ read, write }`. Set it on creation or with `PATCH …/tokens/:id`. See [Forms](../guides/access-control/private-content.md#tokens-and-private-data).
- **`writeScope`**: an optional [write scope](#write-scope) `{ filter, fields, locales }`: the documents, fields and languages the token may change.
- **`agentPolicy`**: an optional [agent policy](#agent-credentials-and-policies). It says which MCP tools wait for a person's approval.

### Creating and changing tokens

`POST /v1/projects/:projectId/tokens` takes `role` or `permissions`:

- Both at once is `400 bad_request`.
- An unknown role is `400 unknown_role`, with the allowed roles in `details.allowed`.
- Without either, the token is a `viewer`.
- A permission list that equals a role's permissions is stored as that role.

Change `rateLimit`, `types`, `writeScope` and the agent policy in one of these places:

- **Settings › API › Connections › Agent permissions** in the Studio;
- `PATCH /v1/projects/:projectId/tokens/:id`, in a Studio session (agents get `403 studio_only`, [Agent boundaries](#agent-boundaries)).

`GET /v1/projects/:projectId/tokens` lists each token with its role, effective rate limit, a policy summary and the OAuth app that holds it.

Tokens created by the Studio's "Connect an agent" dialog are `contributor` tokens with a limit of 120 requests per minute.

### Rules

- Creating a token needs `admin`. The token's permissions must be a subset of the creator's.
- `admin` is project-wide, so it cannot be combined with `datasets` (`400`) or with a type scope that limits types (a `read` list without `"*"`, or a `write` list). A token that is limited anyway (edited in the database) does not hold `admin`, and admin routes return `403 forbidden` with a hint.
- `datasets` must be an array of existing dataset names.
- A token used against another project gets no permissions at all.
- When `datasets` is set, every check that names a dataset fails for datasets outside the list. MCP tools return `403 forbidden` with `required: "dataset:<name>"`.
- Writes made with a token are tagged with the token in revision history.

### OAuth connections

OAuth connections (claude.ai, Claude Desktop) are backed by a credential:

- A connection for one project is backed by an ordinary scoped token, chosen on the consent screen.
- A connection for several or all projects is backed by a user-level credential ([Agent credentials and policies](#agent-credentials-and-policies)).

Their short-lived access tokens (`tso_…`) are accepted on `/mcp`. Tokens issued for the HTTP API resource (`<public URL>/v1`, used by `separe login`) also work on the project routes of the API ([HTTP API: OAuth](http-api/meta-and-mcp.md#oauth-for-mcp-clients)). See [AI agents](../guides/ai-agents.md).

OAuth connections and personal agent tokens do not read private types (form submissions) unless granted:

- personal tokens with **Read private data**;
- one-project connections by editing their token under **Settings › API › Connections**.

### Tokens of custom MCP servers

A [custom MCP server](../guides/mcp-servers.md) has tokens of its own, `tsm_<43 base64url characters>`. They are not project tokens:

- A token opens one server at its address, `/mcp/<address>`. Everywhere else it gets `401 invalid_token`.
- It has no role and no permissions of its own. It reads and writes what the server allows, inside what the server's owner and the token's maker may do today.
- `access` is `read` (never writes) or `server` (what the server allows).
- It always ends: after 1 to 365 days, 90 by default. It can have a list of IP addresses (`403 ip_not_allowed`).
- Only its hash is stored. Deleting it stops it at once.

An OAuth token (`tso_…`) issued for a custom server opens only that server, too.

### Recommended token shapes

| Use | Role or permissions | Datasets |
|---|---|---|
| Next.js draft mode and private datasets | `viewer`, default `types` (never `content:private-fields`) | the datasets the site reads |
| Agent or CRM sync for form submissions | `viewer`, `types: { read: ["*", "lead"] }` | the dataset with the submissions |
| AI agent | `contributor` | all, or `staging` only |
| Publishing bot or CI import | `editor` | the target dataset |
| Schema deployment from CI | `developer`, or `["schema:write"]` | – |
| Website forms (write-only) | `["content:create"]` with `types.write` | the dataset with the submissions |
| Website in development | `["dictionary:register"]` | – |
| Full automation | `admin` | – |

- **Submissions agent**: use `editor` instead of `viewer` when it changes statuses.
- **AI agent**: `contributor` is the default of **Settings › API › Connections** and `separe tokens create`.
- **Website in development**: a token that [auto-registers UI strings](../guides/localization.md#auto-register-strings-from-your-frontend). Never use it in production.

## Agent credentials and policies

Besides project tokens there are **user-level agent credentials**:

- **Personal agent tokens** (`tsu_…`), created by a person under **Account › Connections**. They reach all of the person's organizations or the chosen organizations and projects, and are accepted only on `/mcp`. On the HTTP API they get `401 token_requires_mcp`, whose hint names what works there (`npx separe login` or a project token).
- **OAuth grants** that cover several or all of a person's projects. They are also accepted on the project routes of the HTTP API when issued for the `/v1` resource.

Both act as their user:

```text
effective access in project P = the user's current access in P (role or custom role: permissions, datasets, types)
                              ∩ the credential's permissions, projects, datasets, writable and readable types
```

### Scopes

- `null` scopes mean "whatever the user has".
- The dataset scope can be one list for every project, or a list per project (`projectDatasets`). In a project with its own list, only that list counts. So a token can use `staging` in one project and `production` in another.
- The scope is always intersected with the user's own datasets in that project.
- A personal agent token or multi-project OAuth grant has one of three reaches (`scope` in `whoami`):
  - `all`: every organization of its person, now and later;
  - `organizations`: the chosen organizations only;
  - `instance`: an instance admin's credential to all projects. It reaches every project. With `admin`, or no permission limit, it also reaches the instance tools (users, modules, `create_organization`).
- Each organization's part can be limited to some projects and capped to some permissions. A part limited to projects also limits the organization's data: its reads show those projects only, and organization-wide routes answer `403 limited_to_projects` ([Organizations](../guides/organizations.md#a-connection-limited-to-some-projects)).
- An organization's administrators can revoke a connection there (`403 agent_access_revoked`), or turn off personal agent access (`403 personal_agent_access_disabled`).
- A disabled user's credentials stop working immediately. Leaving a project or a role change applies on the next call.

### Agent policies

What a credential may do is its role or permissions and its scopes. Every agent credential (project token, OAuth grant, personal token) can also carry an **agent policy**. The policy only says which MCP tools wait for a person's approval:

```json
{ "requireApproval": ["content.publish"] }
```

- Entries are tool names, tool groups, `writes` (every tool that changes something) or `*`.
- One thing waits without an entry: making private media public, or sharing it by link (`media.public`). The entry `!media.public` turns that off.
- A call to a covered tool becomes a request in [Tasks](../guides/ai-agents.md#tasks). It runs once a person approves it.
- `call_api` is judged by the policy group of the route it calls. So a policy also covers the HTTP routes an agent reaches through `call_api`.
- A token that carries a policy (project or organization token) writes only over MCP. Over the HTTP API it may read (`GET`, and the [`POST` requests that only read](http-api.md#post-requests-that-only-read)); its other requests get `403 agent_policy_requires_mcp`. An OAuth grant for the HTTP API with a policy is refused on every route.
- A policy with any other field is refused with `400 bad_request`.

Groups, presets and the rules are in [MCP tools: agent policies](mcp-tools/policies.md#agent-policies).

### Rules that keep agents from escalating

- A credential cannot change its own policy, limits or type scope (`403 self_modification`).
- Agents never create, change or revoke tokens: tokens are Studio only ([Agent boundaries](#agent-boundaries)).
- Every token records its creator (`origin`). `GET /v1/projects/:pid/tokens/:id` and `list_tokens { id }` show a token's role, origin and approvals.
- These are for people only: personal agent tokens, organization tokens, OAuth consent, approving and rejecting agents' tool calls, owner grants, instance-admin promotion, suspending and deleting organizations, and deleting or restoring projects and deleting users.
- OAuth grants can include `admin` only when the person ticks it on the consent screen. Such a grant holds the project's admin changes, organization changes and instance changes for approval (reads run; the "Ask before admin changes" preset) only when the person also ticks **Ask me before admin changes** (off by default): without it, the agent does what the person's role allows, like any other credential.

## Agent boundaries

Some changes are too sensitive for any agent, whatever its role or policy. Every write route of the HTTP API and every MCP tool belongs to one of three tiers:

- **Agent**: runs by the caller's role and agent policy. Most of Separe is here: content, schema, data, settings, automations, email, media and collaboration.
- **Approval**: always waits for a person, even when the agent policy is empty. The call becomes a request in [Tasks](../guides/ai-agents.md#tasks) (a call that acts on no project waits [at the organization or the server](../guides/approvals.md#approvals-outside-projects)) and runs as the agent once a person approves it. A dry run of a tool runs at once. So does a dry run of a route that declares one (`describe_api` marks them): `call_api` with `dryRun: true`, or over HTTP `?dryRun=true` in the query and `dryRun: true` in the JSON body. A credential without the permission the call needs is refused at once and nothing waits.
- **Studio**: agents cannot do it. A person signed in to the Studio makes the change. The MCP write tools of these areas do not exist.

An **agent** is every caller that is not a person signed in to the Studio:

- MCP connections (OAuth and personal agent tokens);
- API tokens of a project, an organization or the server, over MCP or the HTTP API;
- the project's AI agents and the AI assistant;
- `call_api`, which is judged by the route it calls.

The server CLI on the machine (`separe-server`) is the operator and keeps its commands. A person in the Studio keeps every capability.

### What agents hear

A Studio-only change answers `403 studio_only`. `details.url` is the Studio screen where a person makes the change, and `details.area` names the area:

```json
{ "error": { "code": "studio_only", "message": "API tokens and connections: agents cannot change this; a person makes this change in the Studio",
  "details": { "area": "tokens", "url": "https://cms.example.com/admin/p/abc123/production/settings/api/tokens" },
  "hint": "Tell the user what you wanted to change and why, and give them the link: …" } }
```

An approval-tier call over MCP answers `status: "approval_required"` with the request, as any held call does. The same call over the HTTP API with a token answers `202` with that body: it is held as `call_api` of the token. A call that cannot be held answers `403 approval_required` with the Studio address.

### Studio only

**Brand and identity**

- Brand images, the brand name, and the names of organizations and projects.
- The look of emails (branding).

**Secrets and connections**

- AI providers and their keys, of the server and of organizations, and whose connection a project uses.
- The email transport and its credentials, the sender and the domain, for projects, organizations and the server.
- The chat app (chat connections) and notification channels. Resuming a part an upgrade paused ([Pausing](../guides/notification-channels.md#pause-rules-digests-or-the-chat-app)) waits for a person's approval, as turning a module on does.
- Where a digest goes besides people: its channels, and the role they see it as. Agents still change the rest of a digest, and a call that sends the channels back unchanged runs. Deleting a digest that has channels is Studio only too. [Digests: Channels](../guides/digests.md#channels).
- Backup targets of projects, organizations and the server, and an organization's [backup policy](../guides/organization-backups.md). Agents read the policy and its state.
- Deleting the [snapshots of deleted projects](../guides/organization-backups.md#snapshots-of-deleted-projects). Agents read the list.
- Automation secrets: setting, replacing and deleting them, and the hosts they may be sent to. Agents read the names and hosts.
- The social embeds token and secret plugin settings.

**Access**

- API tokens of every kind: create, change and revoke. Agent connections of people and organizations.
- The tokens and connections of [custom MCP servers](../guides/mcp-servers.md), and deleting a server.
- Members, invitations, roles and custom roles, for projects, organizations and the server. Who sees the members' emails (`settings.members`).
- Approval rules, sign-in methods, single sign-on, sessions settings and two-factor policies.
- Project transfers between organizations, and the settings of an organization (name, slug, agent access).

**AI agent governance**

- Creating, changing and deleting AI agents, their tools, autonomy and budgets, agent templates and recipes.
- AI instructions, personas, standing goals and eval cases. Accepting proposed instructions.
- AI settings that decide who may use AI, the models and the budget; the trace export.
- Resuming paused AI agents. Pausing them is open to agents.

**Irreversible operations**

- Deleting a dataset, a project or an organization.
- Restoring a [deleted project](../guides/projects.md#deleted-projects), deleting it for good, and how long deleted projects are kept. An organization administrator's agent reads the list.
- Restoring and deleting snapshots, and pruning snapshots and revisions. Making a new project from a snapshot (an agent previews it).
- Deleting permanently from the Trash, deleting attachments and orphaned files, erasing analytics data.
- Restoring, deleting and downloading server backups; updating the server.

**Security and personal data** (agents cannot read these either)

- The firewall of projects and of the server: its settings, tests, bans and curated lists.
- The [allowed addresses](../self-hosting/security.md#allowed-addresses) of the server.
- Security traffic, blocking and unblocking clients.
- Sign-in attempts, users' sign-ins and sessions, and the sign-ins of an organization's members.
- Other people's AI preferences.

A website's firewall helper keeps its two token routes (`GET …/firewall/snapshot` and `POST …/firewall/report`).

### Always approval

These calls wait for a person whatever the agent's policy says. [Approval rules](../guides/approvals.md#approval-rules) can make more calls wait or ask for more approvers, never fewer.

- Turning modules and plugins on and off, for projects, organizations and the server.
- Installing and uninstalling plugins; plugin settings without secrets (the bundled plugins' `seo_card_types`, `seo_card_template`, `seo_card_font`, `seo_configure` and `seo_llms_txt_update` too).
- Webhooks and CORS origins.
- Making and changing a [custom MCP server](../guides/mcp-servers.md) (`upsert_mcp_server`). Turning one off and a preview run at once.
- `promote_dataset`, `import_project_settings` (`PUT …/settings-file`) and copying a project to another server.
- Allowing more preview link sharing: **Who can share** set to `editors` or `admins` (`PATCH …/preview-links/settings`, `update_settings` section `previewLinks`). Setting it to `nobody` is agent work.
- Recording more client details: an area (`forms`, `security`) set to `true`, or to `null` to follow the level above again, at any level (`PATCH …/client-details`, `update_settings` section `clientDetails`). Turning an area off and the IP mode are agent work.
- A new email address that gets a form's submissions (`notify` in `POST …/forms` and `PATCH …/forms/:type`, `create_form`, `update_form`). Taking one away and the form's other settings are agent work.
- Making this server a probe for other servers' Check from outside (`PUT /v1/instance/site-address/serve-probe`), on or off.

### Agent

Everything else runs by role and policy. Among it:

- Content: drafts, publishing, unpublishing, the Trash (moving and restoring), bulk actions.
- The schema completely, including `delete_type`, the schema owner and type locks.
- Automations and email completely: building, dry runs, turning them on, runs, hook keys, test sends and resends, suppressions.
- Project settings: websites, languages, URLs, routing, permalinks, Structure, dashboards.
- Data: export, snapshots, creating and copying datasets, imports into drafts.
- Media, translations, analytics (except the security areas), comments, discussions, notes, tasks and knowledge.

`update_settings` takes the tier of its section: `brand`, the project's name, `settings.members`, AI providers and governance, email credentials, personas, two-factor, sessions and sign-in are Studio only; `modules`, `plugins` and `cors` wait for approval, and so do `previewLinks` and `clientDetails` when they allow more (above); websites, languages, routing and the rest are agent work.

## Organizations

Every project belongs to one [organization](../guides/organizations.md). People hold an organization role in each organization, besides their project roles.

### Organization roles

| Organization role | In each of its projects |
|---|---|
| `administrator` | `admin` (a project owner stays `owner`) |
| `developer` | the person's project role only |
| `member` | the person's project role only |
| none (`role: null`) | the person's project role only |
| superadmin (instance admin) | `owner` |

The project role decides a person's access to a project, raised to `admin` for an administrator of its organization. Nothing else changes project access: a developer or member who is not a member of a project cannot open it. An administrator is `admin` in every project without being its member.

What each role may do in the organization:

- **`administrator`**: everything `developer` may do, plus:
  - add, change and remove members, and manage invitations;
  - organization tokens (people only);
  - `settings` (`defaultRole`, `modules`, `plugins`), `PATCH …/modules` and `PATCH …/plugins`;
  - organization custom roles;
  - list and revoke the organization's agent connections;
  - the organization's audit log;
  - transfer projects out;
  - people may also delete the organization's projects.
- **`developer`**: read the organization and its usage, create projects (and become owner of each), change `name` and `slug`, and transfer projects in.
- **`member`**: read the organization and its usage, and see the people they share a project with.
- **none (`role: null`)**: a person who joined through a project while the organization's `defaultRole` is `none`. They read the organization and its usage, and see the people of their projects.
- **superadmin (instance admin)**: everything, in every organization. Create and delete organizations (only the superadmin deletes one), set `quotas` and `suspended`, and transfer any project. Not limited by `apiRequestsPerMonth`. May change a suspended organization, but not its projects.

Organizations are private from each other: developers and members see only the people they share a project with.

### Organization errors

- Organization-level checks answer `403 forbidden` and name what is missing in `details.required`: `organization:administrator`, `organization:developer` or `instance:admin`.
- Callers who cannot see an organization get `404 organization_not_found` on every organization route.
- A project transfer needs `administrator` in the source and `administrator` or `developer` in the target. Otherwise it answers `403 transfer_not_allowed`.

### Organization tokens

**Organization tokens** (`tsg_…`) belong to one organization.

| Token role | Project routes, in every project of the organization |
|---|---|
| `administrator` | the token role `admin` |
| `developer` | the token role `developer` (everything except `admin`) |

- An `administrator` token may do on organization routes what an administrator may do, except the Studio-only changes: tokens, members, roles, invitations and the organization's settings (`403 studio_only`, [Agent boundaries](#agent-boundaries)).
- A `developer` token may read the organization and its usage, and create projects.
- On project routes, an organization token acts as a project token of that role (`credential: "organization"`).
- In another organization's projects it has no permissions. Another organization's routes answer `404 organization_not_found`.
- It can carry an agent policy, set by a person. Then it writes over MCP only, like a project token with a policy.

### Instance tokens

**Instance tokens** (`tsi_…`) belong to the instance, not to a project or an organization ([Access control: instance tokens](../guides/access-control/tokens.md#instance-tokens)).

- **Scope `read`**: in every project of its reach, a read token: `content:read`, every dataset, the types its `types.read` names (default `["*"]`: every type, no private content). It holds no role, so a project's AI roles never give it `ai:use` (`credential: "instance"`).
- **Scope `ops`**: no project permission. At instance level it holds `instance:ops`: the read-only operations routes (health, metrics, analytics summaries, database statistics, backup status, updates). It sees no personal data there: no people in analytics summaries, no actor names in the backup history.
- **Created by people only.** Agents get `403 studio_only`. Revoked and expired tokens are deleted 90 days later.
- Instance admin routes answer `403 forbidden` with `details.required: "instance:admin"`.
- Organization routes answer `404 organization_not_found`. It carries no agent policy.

### Credential scopes

- **Project API token, one-project OAuth grant**: its project only. On organization routes it has no access (`404`). Through `call_api` it gets `403 path_not_allowed`.
- **Organization token**: its organization.
- **Instance token**: `read`: every project of its organizations (all by default); `ops`: no project.
- **Personal agent token, multi-project OAuth grant**: the organizations and projects of its reach ([Scopes](#scopes)). Organization writes need a credential with `admin` there, otherwise `403 forbidden`.

### Suspension

A suspended organization's projects are read-only for everyone, the superadmin included.

- Writes answer `423 organization_suspended`. Reads and delivery keep working.
- Every change to the organization itself (members, tokens, settings, notification channels, digests, approvals, new projects, transfers) answers `423` too, except for the superadmin.
- Requests that only take access away work, for the people who may make them anyway: revoke an organization token, an agent connection, an invitation, a project token, an OAuth grant or preview links, and remove a member of the organization or a project.
- Work can still be stopped in a project: cancel a run, switch an automation off, reject a task, archive or delete the project. Unarchiving waits until the suspension is lifted.

## Anonymous access

A request without credentials can only:

- run GET or POST queries with the `published` perspective on a **public** dataset;
- fetch published documents by id from a public dataset (`/data/doc/...`);
- download assets of public datasets (`/images/...`, `/files/...`). Assets of private datasets need a signed URL ([Private datasets](../guides/images-and-media/other-files-and-privacy.md#private-datasets));
- read `llms.txt` and `schema.json` when the project sets `exposeSchema: true`.

Anything else returns `401 unauthorized`. This "published read" is not a permission you can grant to a token. A token with `content:read` already includes it. A token without `content:read` (a write-only form token excepted) gets the same published read, and `403 forbidden` for everything else.

## What each operation needs

MCP tools follow the same rules. Tools that map onto a route, and `call_api`, run the HTTP route as the agent. The credential's agent policy decides which of them wait for a person's approval. `tools/list` only returns tools the credential can call, from the [toolsets](mcp-tools.md#toolsets) the client loaded. See [MCP tools](mcp-tools.md).

### Content and assets

| Operation | Permission |
|---|---|
| Query, `published` perspective, public dataset | none |
| Query, `drafts` or `raw` perspective, or any private dataset | `content:read` |
| `GET /data/doc`, `/data/info`, `/data/history`, `/data/issues`, `POST /data/validate` | `content:read` |
| Mutation on `drafts.<id>` | `content:write` |
| Mutation on a published id | `content:publish` |
| Mutation on an asset document | `assets:write` |
| Actions `create`, `edit`, `discard`, `restore` | `content:write` |
| Actions `publish`, `unpublish`, `delete` | `content:publish` |
| Upload, import, delete assets | `assets:write` |
| Media storage overview | `content:read` |
| Similar images (near-duplicates) | `content:read` on the dataset |
| Free image parameters in a presets-only project | `content:read` on the dataset |
| Export a dataset or a selection of it | `content:read` on the dataset |
| Import documents from an archive into a dataset | `content:write` |
| Read type locks (`GET …/type-locks`) | `content:read` |
| Lock or unlock a type (`PUT` and `DELETE …/type-locks/:type`, `set_type_locked`) | `admin` |

- **Locked types** refuse every write to their documents with `409 document_type_locked`, whatever the permission: admins, instance admins and every token included. Only the project `admin` permission locks and unlocks a type ([Locked types](../guides/content-modeling/deploying.md#locked-types)).
- **Document fetch** on a public dataset needs no permission. Drafts are filtered out.
- **Asset documents** are `separe.imageAsset` and `separe.fileAsset`.
- **Media storage overview** is `GET …/assets/:dataset/stats` or `get_media_stats`. The organization's storage `quota` is shown only with `assets:write`. The transform cache is shown only to instance admins.
- **Similar images** are `GET …/assets/:dataset/:assetId/similar`, the `duplicates` and `similarTo` list filters, `list_similar_assets`, and `similar` in upload results. Only library images of the same dataset are listed, never private files. An upload by a caller without `content:read` is stored without the list.
- **Image parameters** in a project with `settings.media.transforms.mode: "presets"`: requests without `content:read` on the dataset may use only `preset` and `w`. That includes anonymous visitors, write-only tokens and signed URLs. See [Presets only](../guides/images-and-media/images.md#presets-only).
- **Export a selection** is `GET` or `POST …/export` with `dataset` and `ids` or `query`, or `export_dataset`. It holds only documents the caller can read.
- **Import an archive** is `POST /p/:projectId/v1/import/:dataset` or `import_archive`. It needs `content:write` on the dataset, `assets:write` when the archive holds files, `content:publish` with `as=published` or `as=archive`, and `admin` to apply the archive's schema (also `schema:write`) or settings.

### Saved views

[Saved views](http-api/datasets.md#saved-views) of a document type:

- **List views and read their rows**: `content:read` on the dataset.
- **Save and delete views**: `content:write` on the dataset and on the view's type (a role's `types`).
- **Type scope** (`types.read`) and **private types**: views of a type the caller cannot read answer `404`, like the type's documents. Rows only hold documents the caller may read.
- **Anonymous and write-only credentials**: no access.

### Releases

| Operation | Permission |
|---|---|
| Read releases, versions, diffs and validation; query a `release:` perspective | `content:read` |
| Create and edit releases; add, change and remove release versions | `content:write` |
| Publish, schedule, unschedule, archive, unarchive, revert and delete releases | `content:publish` |
| Schedule single documents | `content:publish` |

Changing release versions also needs the document type in the type scope.

### Schema and project

| Operation | Permission |
|---|---|
| Read schema, schema versions, TypeScript types | `content:read` |
| Change schema | `schema:write` |
| Read project, list datasets | `content:read` |
| Preview targets, draft-mode tokens, content source maps | `content:read` on the dataset |
| List members (names and emails) | `content:read` for users, `admin` for API tokens |
| Change settings; manage datasets, members, tokens, CORS, webhooks | `admin` |
| Archive or unarchive a project | `admin` |
| Any write to an archived project | rejected with `409 project_archived` |

- **Read project**: only `admin` receives the preview secret in `settings.preview`. Other members get draft-mode tokens instead.
- **Preview** covers `/preview/:dataset/*` and `resultSourceMap`.
- **Archive or unarchive** needs an unscoped credential. Archiving is reversible. Deleting needs a person ([Rules of the members API](#rules-of-the-members-api)).
- **Archived projects** reject writes for everyone, except taking access away (revoking tokens, members, invitations, OAuth apps) and deleting the project. Reads and delivery are unchanged.

### Activity

- **Read the activity log (project), export it, download archives**: `activity:read`
- **One document's activity (History › Activity)**: `content:read` and read access to the document. Emails, IP addresses and user agents need `activity:read`.
- **Change activity retention and archive settings, run the archive job**: `admin`
- **Organization activity**: organization administrator
- **Instance activity**: instance admin

### Attachments

[Attachments](../guides/images-and-media/other-files-and-privacy.md#attachments).

| Operation | Permission |
|---|---|
| List, preview and download attachments (also as a ZIP), the storage by source | `files:manage` in the file's dataset, and read access to where the file is used |
| Delete attachments | the same; an AI agent's delete waits for a person |
| Copy a file to the library | `files:manage` and `assets:write` in the file's dataset |
| Read the orphans report, queue a scan, clean up | `files:manage` in every dataset of the project; an AI agent's cleanup waits for a person |
| Storage by project and source (Server admin › Database & storage › Stored files) | instance admin |

### Sign-in methods

[Sign-in methods](../guides/sign-in-methods.md).

- **Ask for or use a sign-in link**: anyone, in a browser (no token, agent credential or MCP: `403 people_only`)
- **Read the sign-in methods (`GET /v1/instance/sign-in-methods`, `get_settings` section `signin`)**: instance admin, or their agent
- **Change them (`PATCH`)**: instance admin, in the Studio (agents: `403 studio_only`), under the lock-out guard
- **Turn password sign-in off**: the above, plus the checks: magic link on, a delivering transport, a delivered test email, and a verified address of the person acting
- **Turn password sign-in back on without the Studio**: a shell on the server: `separe-server instance on password`

### Single sign-on

[Single sign-on](../guides/single-sign-on.md).

- **Sign in with a provider**: anyone in a browser whose address is at a verified domain, and whom the organization lets in
- **Read the state (`GET /v1/organizations/:oid/sso`, `get_settings` section `sso`)**: organization administrators, or their agent
- **Change it, test it, disconnect people**: organization administrators, in the Studio (agents: `403 studio_only`)
- **Set the reach, confirm a domain without DNS, turn it off for an organization**: instance admin, in the Studio
- **Turn it off without the Studio**: a shell on the server: `separe-server organizations sso off <organization>`
- **A session from a provider**: that organization only, unless an instance admin gave it the whole account. What the session creates reaches no further

### Allowed addresses

[Allowed addresses](../self-hosting/security.md#allowed-addresses).

- **Read, test and change the list (`/v1/instance/allowed-addresses`)**: instance admin, in the Studio (agents and tokens: `403 studio_only`), under the lock-out guard
- **Turn the limit off without the Studio**: a shell on the server: `separe-server instance off allowed_addresses`

### AI

| Operation | Permission |
|---|---|
| Use AI | `ai:use` (plus `content:write` to write) |
| Read the project's AI settings | `content:read` |
| Read the project's instructions and AI agents | `content:read` |
| Write the project's instructions, change its AI agents, preview a prompt | `admin` |
| Read AI runs | your own; `admin`: every run |
| Create, change and delete custom agents | `admin`; the agent's role and scope stay within your own access |
| Start a custom agent run | `ai:use`, and access that covers the agent's (`403 ai_agent_exceeds_starter`) |
| Install a workflow recipe | `admin` (and `automations:write` for a recipe with an automation) |
| Organization agent templates | write: organization administrators; read: members of the organization; copy into a project: `admin` |
| Cancel or revert a run | its starter, or `admin` (revert also needs `content:write`) |
| Decide a held call of a run (Inbox › All tasks) | a person in the Studio who could make the call |
| Pause the agents of a project, an organization, the server | `admin`; organization administrators; instance admins |
| Server and organization instructions | instance admins; organization administrators (members of the organization read them) |
| Change roles, knowledge and private media of the project's AI, and the built-in agents | `admin` |
| Turn AI on, choose models, set the budget and the log retention | instance admin |
| The AI log (calls) | `admin` or `activity:read` |
| AI usage totals | `admin` or `analytics:read` |
| An AI call's prompt and response | `admin` or instance admin |

Using AI means AI actions, saved AI actions, translation with `llm`, plugins' `ctx.llm`, the assistant and custom agent runs. An agent's own credential never manages agents or runs (`403 self_modification`).

### Analytics and firewall

| Operation | Permission |
|---|---|
| Read analytics (project) | `analytics:read` |
| Change analytics settings | `admin` |
| Read 5xx stack traces and internal error messages in the request log | `admin` |
| Instance-wide analytics (`/v1/instance/analytics/*`) | instance admin (session only) |
| Read the firewall (settings, bans, test console) | `firewall:write` or `analytics:read` |
| Read the firewall events (visitors' IPs, paths and tokens) | `firewall:write` or `analytics:read`, without dataset or type limits |
| Change the firewall, ban and unban | `firewall:write` |
| Fetch the website firewall snapshot, send website reports | an API token of the project with `content:read` |
| Instance firewall | instance admin (session) |

### Automations and tasks

- **Read automations, versions, runs, step types, templates, failure alerts; validate**: `automations:read`
- **Save, enable, disable, delete automations; dry runs; automation secrets; acknowledge failure alerts**: `automations:write`
- **Start, retry and cancel automation runs; `perform` in a dry run**: `automations:run`
- **What an automation run may do**: its run-as credential
- **Incoming automation hook**: none: the hook key authenticates
- **List and read tasks (`GET /v1/projects/:pid/tasks`, `…/tasks/:id`)**: `content:read`
- **Approve an agent draft (the change stays in the draft)**: a person with `content:write` on its type; an agent or token with `content:publish`
- **Reject an agent draft (undo the change)**: `content:write` on its type
- **Publish an agent draft**: `content:publish` on its type
- **Approve or reject an agent's tool call**: a person with the permission the tool needs
- **Decide an automation approval step**: an assignee, an owner or an admin

- **Read automations** includes failure alerts (`/v1/projects/:pid/automation-alerts`). The JSON Schema of the format needs `automations:read` or `content:read`.
- **Automation secrets** are `/v1/projects/:pid/automation-secrets`. Tokens and agents only list them; a person sets them in the Studio. Enabling an automation also needs every permission its steps use.
- **`perform`** is never available over MCP.
- **The run-as credential** is `runAs.credential`, or the agent token created on first enable. That token gets the enabler's permissions ∩ what the steps need, and the dataset and type scopes.
- **An agent enabling an automation** with external steps (`http.request`, `webhook.send`, `email.send`, AI) or destructive steps (`content.delete`, `content.unpublish`) waits for a person's approval in All tasks.
- **Tasks** a caller sees:
  - agent drafts of the datasets the caller can read;
  - tool calls (an agent sees only its own);
  - automation steps: all with `automations:read`, otherwise the ones the caller may decide.

  A task the caller may not see answers `404`.
- **An agent's tool call** is decided by a person signed in to the Studio. Agents and tokens get `403 human_required`. The agent that asked may cancel it.
- **An automation approval step** is decided by a person in the task's assignees (role, custom role, user id or email), an owner or an admin. An agent credential may decide it only when the step sets `allowAgents` and it has `automations:run`. Otherwise it gets `403 approval_needs_person`.

### Comments

[Comments](../guides/comments.md) are private: they are never readable without a credential, never part of GROQ or the public API. Each operation also needs read access to the document (type scope, private types and documents); without it the document does not exist for the caller (`404`).

- **Read threads, counts and the people you may mention; add a thread or a reply; resolve and reopen**: a person (session, personal agent token, OAuth grant) with `content:read`, or a project token with `content:write`
- **Edit a comment**: its author only, admins included
- **Move a comment to the Trash, restore it**: its author, or `admin` for any comment
- **Delete a trashed comment for good**: `admin`
- **Mention someone**: the mentioned person must be a member who may read the document
- **Your notifications and comment emails**: a person

- A website's read token (`content:read` only), a forms token, a read-scope instance token and anonymous callers never read comments.
- The list of people to mention carries emails only for a Studio session; agents and tokens get ids and names.
- An agent credential that acts for a person comments as that person: it edits and trashes only that person's comments.
- "See as another user" reads comments but cannot write them (`403 comments_see_as`).

### Discussions

[Discussions](../guides/discussions.md) are private to the project's team: never readable without a credential, never part of GROQ or the public API. They are project-wide, so a dataset or type scope does not hide them. While the module is off, every route answers `404 module_disabled`.

Who reads them:

- **A person** with `discussions:read`: a Studio session, or an agent credential that acts for them (a personal agent token, an OAuth grant). Every built-in role has it.
- **A project token without a person** only with `discussions:write`. A website's read token (a viewer token) gets `403 discussions_forbidden`.
- **Anonymous callers** never: `401`.

What each operation needs:

- **Start a discussion, reply, react, upload files:** `discussions:write`. Reactions belong to people (`403 comments_people_only` for a project token).
- **Follow and unfollow, mark read:** a person with `discussions:read`. Viewers follow too.
- **Edit a post:** its author only, admins included.
- **Move your own post or discussion to the Trash, restore it:** its author, with `discussions:write`.
- **Rename a discussion, change its category, mark the answer:** its author or `admin`.
- **Moderation:** `admin`. Pin and lock, create, change and delete categories, move other people's posts and discussions to the Trash. For AI agents it is on the fixed floor: a person approves each call.
- **Reply or edit in a locked discussion:** `admin`.
- **Mention someone:** the person must be a project member or an organization administrator who may read discussions.

Other rules:

- The list of people to mention carries emails only for a Studio session.
- "See as another user" reads discussions but cannot write them (`403 discussions_see_as`).
- An AI agent with a built-in role holds `discussions:read` and `discussions:write` while the module is on. Whoever starts its run needs them too (`403 ai_agent_exceeds_starter`).

### Preview links

[Preview links](../guides/preview-links.md) show a draft, a release or files to someone without an account. They are core; the project setting **Who can share** decides who makes them.

- **Make a link:** `preview:share` in the dataset, and read access to the document, the release or every file. A document of a private type cannot be shared. A private file can: a token then needs the grant for [private files](../guides/images-and-media/private-files.md#who-opens-a-private-file).
- **List, change and revoke links:** `preview:share` in the link's dataset, and read access to what it shows. A credential limited to some types manages only the links of documents of those types. Release links need read access to the release.
- **Read a link's address again:** its maker, or a credential that reads every type of the dataset, on a server that keeps links (`SEPARE_SECRET_KEY`).
- **The settings:** `preview:share` reads them, `admin` changes them.
- **Who can share** (`share` in the settings): `editors` (the default) lets every holder of `preview:share` make links, `admins` only project admins, `nobody` nobody, and links already made do not open. A credential it leaves out gets `403 preview_sharing_not_allowed` when it makes a link; listing and revoking stay open.
- **Open a link:** no credential. The link reads its one document, release or list of files with the read scope its maker had when it was made, and only while the maker still reads that content: it never shows more than its maker could read.
- **Tokens and agents:** a token or an agent credential with `preview:share` makes links like a person. For AI agents `create_preview_link` and `update_preview_link` are in the policy group `content.publish`, `revoke_preview_links` in `content.write` ([Agent policy](mcp-tools/policies.md)).

### Custom MCP servers

[Custom MCP servers](../guides/mcp-servers.md) (module `mcp_servers`) show a part of the project to an AI.

- **List servers, turn one off, change its texts, delete it, disconnect people, delete tokens:** `mcp:manage`.
- **Make a server, change its definition, turn it on, take it over:** `mcp:manage`, and everything the server gives: the dataset, reading each type (private documents and private fields too, when it shows them), writing and publishing when it does (`403 mcp_server_beyond_access`). The caller is a person, or an agent that acts for one (`403 person_required`).
- **Make a token that reads:** the same, by a person signed in to the Studio (`403 human_required`).
- **Make a token that can write** (`access: "server"`): project `admin`, confirmed with a [step-up](../self-hosting/security.md#step-up-confirmation).
- **Connect with an account:** `content:read` in the project, and a place in the server's `people`. The organization must allow personal agent access.
- **Use a server:** what it allows, inside what its owner may do today, inside what the person behind the credential may do today. For a token that is who made it, for a connection who signed in.
- **Restricted documents:** a token reads none. A connected person reads those that they and the owner may both open.

### Notes

[Notes](../guides/notes.md) have no permissions of their own: they use `content:read` and `content:write` in the dataset. While the module is off, every route answers `404 module_disabled`. Type scopes of roles and tokens do not apply to notes.

Who reads them:

- **A person** with `content:read`: a Studio session, or an agent credential that acts for them. Viewers read shared notes too.
- **A project token without a person** only with `content:write`, and it writes shared notes only (`400 note_needs_person`). A website's read token gets `403 notes_forbidden`.
- **A personal note** is its author's alone. Project admins, organization administrators, the instance admin and "See as another user" do not read it (`404 note_not_found`).

What each operation needs:

- **Write notes, notebooks and reminders:** `content:write`. A personal note: its author.
- **Share a note or make it personal:** its author.
- **Copy a note to a page:** its author, with the permission to create and read documents of the page type. The page then follows the project's roles.
- **Delete a note:** its author, or `admin` for a shared note.
- **Delete a notebook:** `admin`, or who created it.
- **Subscribe and unsubscribe yourself:** a person who reads the note. Adding or removing other subscribers needs edit access.
- **Its discussion:** the comment routes and tools, with the read rule of the note, with or without Comments.

### Email and dictionary

| Operation | Permission |
|---|---|
| Read the email log, settings and suppressions; domain check | `email:read` |
| Change email settings, test emails, resend, events token | `email:manage` (suppressions by hand: also `admin`) |
| Read the body of a logged email | `email:read` plus read access to the source |
| Provider delivery-event webhooks (`/p/:pid/v1/email/events/:provider`) | none |
| Register missing UI dictionary keys | `dictionary:register` (or `content:publish`) |
| Mark dictionary keys reviewed, change or delete them | `content:publish` |

- **Resend** also needs access to the body.
- **The body of a logged email** needs read access to its source:
  - form notifications: `content:read` on the submission's dataset and type (tokens also need the private-type grant);
  - automation emails and failure alerts: `automations:read`;
  - analytics alerts: `analytics:read`;
  - invitations: `admin`;
  - account emails: instance admins only;
  - a digest addressed to one person: that person only, never an agent.
- **The message log of the whole server** (`GET /v1/instance/messages`, Server admin › Message log) needs an instance admin. Organization administrators, instance tokens and project tokens are refused. Each body follows the rules above. An agent of an instance admin sees masked recipients where its log masks them, and cannot search or sort by recipient.
- **Provider delivery-event webhooks** are authenticated by the provider's signature or the events token.
- **Registering dictionary keys** covers `POST /p/:projectId/v1/i18n/dictionary/missing`, `register_dictionary_keys` and the dictionary part of `separe deploy`.

### Backups

- **Backup targets with server directories (`local`), the server's rclone remotes (`rclone`), a key file on the server (SFTP `keyFile`), or `env:` references**: instance admin (or the CLI)

Project admins may use `local` only under `SEPARE_BACKUP_ROOTS/<projectId>`, organization administrators only under `SEPARE_BACKUP_ROOTS/<organizationId>`.

- **[Organization backups](../guides/organization-backups.md): read the policy and the overview**: organization `administrator`, their agents and administrator tokens, or an instance admin
- **Organization backups: change the policy and its targets, run a backup**: organization `administrator` or an instance admin (people only)
- **A project under a policy**: its admins take snapshots and restore. Only the organization's administrators delete the policy's snapshots.

### Organizations, projects and users

- **Create projects**: organization `administrator` or `developer`, an organization token, or an instance admin
- **List, create, change and delete users**: instance admin (session only)
- **Delete a project**: see [Rules of the members API](#rules-of-the-members-api)
- **Organizations: create, delete, quotas, suspension**: instance admin (superadmin) only; an organization's own administrators cannot delete it
- **Organization members, invitations, tokens, settings, modules, audit log**: organization `administrator` (tokens: people only)
- **Organization roles: create, change, delete**: organization `administrator` (an organization token with the administrator role, or a personal agent token with `admin`); everyone in the organization reads them
- **One role for several people in several projects (`PATCH /v1/organizations/:oid/members`)**: organization `administrator`; in each project the caller's access decides (owners only for `owner`)
- **Transfer a project to another organization**: `administrator` in the source and `administrator` or `developer` in the target, or an instance admin
- **Any write in a suspended organization**: rejected with `423 organization_suspended`, except [taking access away](#suspension)

- **Create projects**: the organization role counts in the project's organization. The organization's `projects` quota applies.
- **Suspended organizations**: instance admins may still change the organization itself and transfer its projects, but not write in its projects.

## Instance admins

A user with `isInstanceAdmin: true`:

- counts as `owner` on every project of the instance;
- is the superadmin of every [organization](#organizations);
- can create projects in any organization;
- manages users under `/v1/instance/users`.

The first user, created through the setup flow, is an instance admin and the administrator of the first organization.

Instance-admin checks require a session. Project tokens are always project-scoped.

The one exception is MCP. An instance admin's personal agent token or OAuth connection, with `admin` and the instance scope, can call the instance tools: users, the instance audit log, modules, server AI and email settings, plugins, `get_instance_status` and `create_organization` ([MCP tools: instance](mcp-tools/instance.md#instance)).
