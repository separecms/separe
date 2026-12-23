---
updated: 2026-12-23
---

# Datasets

Create and change datasets, and read a dataset's detail page. To move content between datasets and servers, read [Backups and migration](../self-hosting/backups-and-migration.md).

A dataset is a named partition of a project's content, such as `production` and `staging`. Documents, assets, revisions, releases and webhooks belong to a dataset. The schema belongs to the project, so every dataset uses the same content model ([Concepts](../getting-started/concepts.md#dataset)).

**On this page**

- [Creating a dataset](#creating-a-dataset)
- [Public and private](#public-and-private)
- [The default dataset](#the-default-dataset)
- [Dataset details](#dataset-details)
- [Freeze a dataset](#freeze-a-dataset)
- [Agents](#agents)

## Creating a dataset

1. In the Studio, open **Settings › Data › Datasets › New dataset**.
2. Enter a name: lowercase letters, digits, `-` and `_`.
3. Choose the visibility.

Over HTTP ([HTTP API: Datasets](../reference/http-api/datasets.md#datasets)):

```http
POST /v1/projects/<project>/datasets
Content-Type: application/json

{ "name": "staging", "visibility": "private" }
```

To copy every document into a new dataset, use **Copy to new dataset…** in the row menu or this request. Asset files are shared, not duplicated.

```http
POST /v1/projects/<project>/datasets/<name>/copy
Content-Type: application/json

{ "to": "<new name>" }
```

The row menu (**…**) of a dataset opens its details or content, exports it, makes it the default, copies it, backs it up and deletes it. Unavailable items stay in the menu, disabled, with the reason under them. The default dataset, for example, cannot be deleted.

## Public and private

Change the visibility with the **Public** switch, or over HTTP:

```http
PATCH /v1/projects/<project>/datasets/<name>
Content-Type: application/json

{ "visibility": "public" }
```

What each visibility lets a caller read:

- **`public`, without a token**: published documents of public document types, and public asset files.
- **`private`, without a token**: nothing.
- **Either, with `content:read` on the dataset**: everything, drafts and versions included. Private types need a grant.

Before you switch:

- **Public to private** breaks every website and app that reads the dataset without a token. Give them a token with `content:read` first.
- **Private to public** exposes its published documents of public types to anyone. Drafts, release versions, private types (form submissions) and private asset files stay protected.

## The default dataset

The SDK, MCP tools, `llms.txt` and the Studio use the default dataset when no dataset is given. Set it in one of these places:

- **Set as default** on the dataset's detail page;
- the row menu;
- **Settings › General**;
- over HTTP. Add `"dryRun": true` to see the change first.

  ```http
  PATCH /v1/projects/<project>/datasets/<name>
  Content-Type: application/json

  { "default": true }
  ```

The default dataset cannot be deleted. Make another one the default first.

The files of a deleted dataset stop working at once: their addresses answer `404`, unless another dataset holds the same file. Their bytes stay in the storage, because a snapshot can need them.

## Dataset details

Click a dataset's name in **Settings › Data › Datasets** for the technical detail of one dataset. The page has its own link you can share:

```text
…/settings/data/datasets/<name>
```

The page has these parts:

- **Header**: the name, whether it is the default, the one you are working in, public or private, when it was created (with the time zone) and its id.
- **Statistics**:
  - published documents, drafts and versions in open releases;
  - assets (images and files, count and size);
  - stored revisions;
  - API requests of the last 7 days and their error rate, without the Studio's own traffic, with a link to [Analytics](../self-hosting/analytics.md) filtered to the dataset. The request figures need the Analytics module and `analytics:read`.
- **Documents per type**: every document type with published documents, drafts and versions, largest first. Each links to its list in Content. Types you may not read (form submissions without a grant, types outside a custom role) are left out, and the page says so.
- **Activity and storage**:
  - the last write and who made it;
  - the number of revisions and the project's [history retention](studio/editor.md#history) settings.
- **API**: the endpoints of the dataset (query, document, mutate, actions, uploads, media files, live events) with copy buttons, and a ready `createClient` snippet.
- **Access**: what callers without a token can read. Admins also see the tokens and agents that reach the dataset (limited to it or to all datasets), custom roles, the project's CORS origins and the dataset's webhooks.
- **Operations**. Each names the permission it needs, and the ones you cannot run say why.
  - public or private;
  - set as default;
  - copy;
  - export, which opens Export / Import with the dataset selected;
  - back up now, with the latest snapshots that include it;
  - promote, which opens Promote with the dataset as the source;
  - prune old revisions, which shows how many would go first;
  - freeze, which makes the dataset read-only ([Freeze a dataset](#freeze-a-dataset));
  - delete, after you type the name to confirm.

The counts come from the database's indexes, so the page stays fast on large datasets. The same answer is available over HTTP ([HTTP API: Dataset details](../reference/http-api/datasets.md#dataset-details)):

```http
GET /v1/projects/<project>/datasets/<name>
```

## Freeze a dataset

A frozen dataset is read-only for everyone. Use it for a content freeze before a launch, or while you check a dataset after an import.

To keep the documents of one type read-only in every dataset (published policies, an archive), [lock the type](content-modeling/deploying.md#locked-types) instead.

1. Open the dataset in **Settings › Data › Datasets**.
2. Under **Operations**, click **Freeze…**.
3. Write why (optional; it shows on the dataset's page and in `get_dataset`) and click **Freeze**.

While it is frozen:

- Every write is refused with `409 dataset_frozen`. Dry runs say so too. That covers:
  - editing and publishing in the Studio, the HTTP API and MCP tools;
  - bulk actions, page tree moves, uploads, imports and form submissions;
  - releases and document schedules, Trash restore and purge, and redirects;
  - every change to [comments](comments.md).
- The error says since when and whether an operation runs. It names no person and no note. The dataset's page and `get_dataset` say why it was frozen, and tell admins who froze it.
- Scheduled releases and document schedules wait, and run once the dataset is unfrozen. Plugin jobs of the dataset wait too. Revision retention skips the dataset.
- Reads, queries and the website keep working.
- The dataset's page shows a **read-only** banner with who froze it, when and why, and the datasets list marks it **read-only**.
- It cannot be deleted.

To make it writable again, click **Unfreeze** on the banner (admins).

Over HTTP, freeze with this request. `{ "frozen": false }` unfreezes. Agents use `update_dataset`.

```http
PATCH /v1/projects/<project>/datasets/<name>
Content-Type: application/json

{ "frozen": true, "note": "Launch week" }
```

### Operations freeze what they rewrite

These operations freeze the datasets they replace while they run, and unfreeze them at the end:

- **Promote** freezes the target, from the safety snapshot to the last write.
- **Restore** freezes the datasets it restores.
- **Copy to another server** freezes the datasets it replaces on the receiving server.
- **Rename a field** and **migrations** (`separe-server migration run`, on the server or from another machine with `--url`) freeze the datasets they change.

So nobody's edit is lost between the snapshot and the replace:

- Other writers get `409 dataset_frozen`, with a hint to try again when the operation ends.
- The operation's own writes go through while its freeze is the one in effect.
- A dataset that is frozen already refuses the operation. The freeze may be an admin's or another operation's, also on another server process.
- When an admin replaces or lifts the freeze while the operation runs, the operation stops writing (`409 freeze_lost`).

An operation keeps its freeze alive while it runs:

- When the process stops (a crash, a restart), the freeze ends by itself within 10 minutes. An admin can unfreeze it at once: the banner says which operation froze it.
- A migration run from another machine (`--url`) renews its freeze every minute. It ends the freeze when it finishes, fails or is stopped with Ctrl+C. When that machine is switched off mid-run, the freeze ends by itself within 10 minutes too.

## Agents

`get_dataset` (`dataset?`) returns the dataset detail: the counts, URLs, access and `operations`. Each operation comes with its route, MCP tool, permission and whether the agent may run it, with the reason when not.

The destructive tools need `confirm: true`; with `dryRun: true` they only report. An agent shows the dry run to a person before anything changes.

Each operation has a dedicated tool ([MCP tools: admin.datasets and ops.copy](../reference/mcp-tools/project-admin.md#admindatasets-and-opscopy)):

- **Copy to a new dataset**: `copy_dataset` (`target`, `visibility?`). `dryRun: true` shows the new dataset and what it would hold.
- **Promote to another dataset**: `promote_dataset` (`target`, `mode?`, `deleteMissing?`, `ids?`). `dryRun: true` returns the diff at once. The real call always waits for a person in All tasks, then writes after a safety snapshot.
- **Export**: `export_dataset`. Read-only.
- **Back up now**: `create_snapshot` (`datasets: [<name>]`). No dry run.
- **Freeze or unfreeze**: `update_dataset` (`dataset`, `frozen`, `note?`). `dryRun: true` reports the change.
- **Delete a dataset and prune revisions**: Studio only. The agent gives the user the link from `details.url` of the `403 studio_only` answer ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

Visibility and the default go through `call_api`, with `dryRun`:

```http
PATCH /v1/projects/<project>/datasets/<name>
```

Over HTTP, copy and delete take `dryRun` too ([HTTP API: Datasets](../reference/http-api/datasets.md#datasets)):

```http
POST /v1/projects/<project>/datasets/<name>/copy
DELETE /v1/projects/<project>/datasets/<name>
```
