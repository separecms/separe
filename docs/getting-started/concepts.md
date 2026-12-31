---
updated: 2026-12-31
---

# Concepts

This page is the glossary: the terms the other pages use, each in a few lines, with a link to the page that covers it. They are Sanity's terms wherever Separe works the same way.

**On this page**

- [The model at a glance](#the-model-at-a-glance)
- [Project](#project)
- [Dataset](#dataset)
- [Schema](#schema)
- [Document](#document)
- [Draft and published](#draft-and-published)
- [Release](#release)
- [Perspective](#perspective)
- [Reference](#reference)
- [Asset](#asset)
- [Locale](#locale)
- [Role and token](#role-and-token)
- [Transaction and revision](#transaction-and-revision)
- [Studio and instance](#studio-and-instance)

## The model at a glance

```mermaid
flowchart TD
  code["separe.config.ts<br/>defineType · defineStructure"] -- "schema deploy" --> S
  P[Project] --> S[Schema<br/>versioned, shared by datasets]
  P --> M[Members and API tokens<br/>with roles]
  P --> D[Datasets<br/>public or private]
  D --> DOC[Documents<br/>published id and drafts.id]
  D --> A[Asset documents<br/>separe.imageAsset, separe.fileAsset]
  D --> REL[Releases<br/>versions published together]
  DOC -- "{_ref}" --> DOC
  DOC -- "image.asset._ref" --> A
  S -. validates .-> DOC
```

## Project

A website or a client. A project holds the schema, members, tokens, CORS origins and settings such as languages, the preview URL and agent instructions.

- A project has an 8-character id such as `38mtb72w`. It appears in every content API URL (`/p/38mtb72w/v1/...`).
- A new project is only a name and an empty `production` dataset ([Quick start](quick-start.md)).
- Every project belongs to an [organization](../guides/organizations.md), which groups projects and people.
- An **archived** project stays readable but refuses writes ([Access control](../guides/access-control.md#archiving-a-project)).

## Dataset

A named partition of a project's content, for example `production` and `staging`. Documents, assets and webhooks belong to a dataset. The schema does not, so all datasets of a project share one content model and never drift apart. Managing datasets and their detail page: [Datasets](../guides/datasets.md).

| Visibility | Published documents | Drafts |
|---|---|---|
| `public` | Readable without a token | Token with `content:read` |
| `private` | Token with `content:read` | Token with `content:read` |

Asset files of a public dataset are served from public URLs, named by the file's hash, and public queries list them. Other files need a signed, expiring URL or a request that may read them:

- files that only a private dataset holds;
- [files and folders of the media library that are private](../guides/images-and-media/private-files.md);
- [private files](../guides/images-and-media/other-files-and-privacy.md#private-files) of private documents, such as form uploads ([Forms](../guides/forms.md)) and the images of a private page;
- attachments of comments and discussions ([Attachments](../guides/images-and-media/other-files-and-privacy.md#attachments)).

## Schema

The project's **types**, with fields, validation rules, groups, previews and orderings. Document types are stored as documents. Object types are reusable shapes inside documents.

You write the schema in TypeScript with `defineType` and `defineField` in the site's `separe.config.ts`, and deploy it:

```bash
npx separe schema deploy
```

Each deploy is versioned and classified as safe or breaking, with an impact report on existing documents. See [Content modeling](../guides/content-modeling.md).

## Document

A JSON object with system fields:

```json
{
  "_id": "hello-world",
  "_type": "post",
  "_rev": "nXfUvyEH95UQQTHTNPsGbR",
  "_createdAt": "2026-11-06T08:14:23.055Z",
  "_updatedAt": "2026-11-06T08:18:35.845Z",
  "title": { "en": "Hello world", "de": "Hallo Welt" },
  "slug": { "_type": "slug", "current": "hello-world" },
  "author": { "_type": "reference", "_ref": "ada-lovelace" }
}
```

- The server owns the system fields starting with `_`: `_id`, `_type`, `_rev`, `_createdAt` and `_updatedAt`. You may set a few yourself, such as `_sites` and `_lang`.
- `_rev` changes on every write. Use it for optimistic locking (`ifRevisionID`).
- A **singleton** type has exactly one document, whose id equals the type name (`siteSettings`).

## Draft and published

A document exists in up to two versions, stored as two documents:

| Id | Version |
|---|---|
| `hello-world` | Published: what the website sees |
| `drafts.hello-world` | Draft: work in progress |

- Editing always writes the draft. Drafts may be invalid.
- **Publishing** copies the draft to the published id and deletes the draft, in one transaction. Publishing enforces validation.
- **Unpublishing** moves the published version back to a draft.

The status of a document follows from which versions exist. A draft only is *draft*, a published version only is *published*, and both is *changed*. See [Drafts and publishing](../guides/drafts-and-publishing.md).

```mermaid
stateDiagram-v2
  [*] --> Draft: create
  Draft --> Published: publish
  Published --> Changed: edit
  Changed --> Published: publish
  Changed --> Published: discard
  Published --> Draft: unpublish
  Draft --> [*]: discard / delete
  Published --> [*]: delete
```

## Release

A named group of changes to several documents in one dataset that go live together, by hand or at a set time. Each document in a release has a **version**: the content it will get when the release publishes. Versions leave the draft and the published document untouched until then.

One document can also be scheduled on its own, without a release. See [Releases and scheduled publishing](../guides/releases.md).

## Perspective

Which documents a read sees.

- **`published`**: only published documents. It is the default for every reader, and the only one anonymous readers may use. The others need a token with `content:read`, or the read answers `401`.
- **`drafts`**: each document's draft if it has one, otherwise its published version. Previews and agents use it.
- **`raw`**: every document with its real id, drafts included.
- **`release:<id>`**: a release's versions over the published documents, that is, the site as it will be once the release publishes. Stacks such as `["<id>", "drafts"]` (or `"<id>,drafts"`) add drafts underneath. See [Releases](../guides/releases.md#previewing-a-release-release-perspectives).

## Reference

A link to another document, stored like this:

```json
{ "_type": "reference", "_ref": "<published id>" }
```

GROQ-lite follows it with `->`.

When a published document holds a strong reference, the target must be published too. Unpublishing or deleting the target is refused (`409 reference_integrity`) until the reference is removed. A field declared with `"weak": true` stores `"_weak": true` in its references, which skip this protection.

## Asset

An uploaded image or file. The bytes are stored once, addressed by their SHA-1. An **asset document** of type `separe.imageAsset` or `separe.fileAsset` describes them, with an id like `image-<sha1>-1200x800-jpg`. Image assets carry dimensions, a blur placeholder (LQIP) and a dominant colour.

Fields reference assets like this:

```json
{ "_type": "image", "asset": { "_ref": "image-…" }, "hotspot": …, "crop": … }
```

See [Images and media](../guides/images-and-media.md).

## Locale

A language of the project (`en`, `de`). Content is translated in one of two ways:

- **Field-level:** fields marked `localized: true` store one value per locale, `{ "en": "…", "de": "…" }`.
- **Document-level:** types with `"i18n": "document"` keep one document per language, with `_lang` and a `_translationOf` link to the source.

One locale is the default. Each locale can have a fallback chain (`cs → de → en`), which `separe::locale()` and `separe::translation()` follow. See [Localization](../guides/localization.md).

## Role and token

- A **member** is a user with a **role** in a project: `owner`, `admin`, `developer`, `editor`, `contributor` or `viewer` (Sanity's roles), or a custom role limited to some datasets and document types.
- An **API token** (`tsk_…`) authenticates websites, scripts and agents with `Authorization: Bearer`. It belongs to one project and carries a role too. It can be limited to some datasets and types. The secret is shown once.
- A **permission** is a string such as `content:read`, `content:write` (drafts), `content:publish`, `assets:write`, `schema:write` or `admin`. Roles are named sets of them.

See [Access control](../guides/access-control.md) and the [permissions reference](../reference/permissions.md).

## Transaction and revision

Every write request is one atomic **transaction**. All its mutations or actions apply, or none.

The transaction id becomes the `_rev` of each document it wrote. A **revision** snapshot of each document is stored, so history and restore work per document. Draft edits within 60 seconds are merged into one revision.

## Studio and instance

- The **Studio** is the editing interface at `/admin/`. It uses the same HTTP API as scripts and agents ([Studio](../guides/studio.md)).
- An **instance** is one running Separe server with its projects and users. Its first user is an **instance admin**, who creates projects and manages users.
- The server keeps content in SQLite or Postgres, and media on disk or in S3 ([Storage](../self-hosting/storage.md)).
- **Cache tags** in every query response say what a result depends on, for example `separe:<projectId>:type:post` and `separe:<projectId>:doc:hello-world`. A website can revalidate exactly that when content changes ([Connect any frontend](../guides/frontend-integration.md)).
- Agents connect to the **MCP server** at `/mcp` ([Connect an agent](connect-an-agent.md)). A **custom MCP server** has an address of its own and shows an AI only a part of one project ([Custom MCP servers](../guides/mcp-servers.md)).
- **Modules** are parts of Separe that an admin switches on or off, such as AI, Forms or Analytics ([Modules](../self-hosting/modules.md)). **Plugins** are extensions with their own versions ([Plugins](../extending/plugins.md)).
