---
updated: 2026-12-24
---

# Access control: private types, datasets, documents and fields

Keep content away from the public: private document types, private datasets, private documents and private fields, and what each token and the Studio can see of them.

In the Studio: [Choose who can open or edit a document](../../manual/restrict-a-document.md).

The concepts, the built-in roles and organization roles are on [Access control](../access-control.md).

## Private types and datasets

There are four ways to keep content from the public. They combine.

- **A private dataset** (**Settings › Data › Datasets**): every read needs a token or a session. Use it for staging or a whole private site.
- **A private type** in a public dataset: its documents never reach anyone without `content:read`, and tokens read them only when granted. Use it for personal data such as form submissions, and for internal records such as a handbook.
- **A private document**: one document of a type with per-document visibility, such as an internal post among public ones. A private type can share single documents the same way. See [Private documents](#private-documents).
- **A private field**: some fields of a public type, such as the budget of a project whose case study is on the website. See [Private fields](#private-fields).

### Private types

Mark any document type private with `visibility: 'private'`:

```ts
defineType({
  name: 'lead',
  type: 'document',
  title: 'Leads',
  visibility: 'private',
  fields: [/* … */],
})
```

Private is about **reads**. Signed-in users whose role has `content:read` work with private documents like any other. Drafts, publishing, history and validation all work as usual. A crossed-out eye marks private types throughout the Studio.

**API tokens and agents read private types only when their type scope names them.** A token with `content:read`, such as your website's draft-mode token, has the default scope `{ "read": ["*"] }`: every type, no private content. Name the type to read it:

```json
{ "types": { "read": ["*", "lead"] } }
```

`{ "read": null }` reads everything. The same holds for personal agent tokens and OAuth connections. Tokens with `admin` read everything. See [Tokens and private data](#tokens-and-private-data).

**Documents of a type the schema does not know are private too.** When a type leaves the schema while its documents stay (a schema deploy that removes it, or a snapshot restored with an older schema), its documents are treated as documents of a private type until the type is back or they are deleted: anonymous readers and tokens without a grant never see them, and members with `content:read` can still find and clean them up.

**Form submissions also need `content:private-fields`.** They hold visitors' personal data, so a viewer, a viewer token or a custom role without that permission reads none, even with the form in its type scope ([Permissions: Form submissions](../../reference/permissions.md#form-submissions)). Such a caller gets `403 form_submissions_forbidden` from the form and its submissions. Other private types, such as a handbook, need `content:read` only.

A token without the grant gets `403 private_type_not_granted` from the form's submissions, with the fix in the `hint`. It reads the schema, so naming the type tells it nothing new. Anonymous callers and write-only tokens still get `404`. A token with `schema:write` (the `developer` role) reads a form's definition and settings (`GET /v1/projects/:pid/forms/:type`, MCP `get_form`) without the grant, because it can change them. Its submissions still need the grant.

**Private types never get SEO or share images.** They have no URL, no sitemap entry and no search or share metadata. Their editor has no **SEO analysis** or **Share image** tab. The SEO and Share images settings list them switched off with the lock, and nothing turns them on: not the settings, not an agent, not `options.seo` or `options.og` in the schema (the deploy refuses it). See [Which types get SEO](../seo.md#which-types-get-seo) and [Which types get cards](../share-images.md#which-types-get-cards).

#### Private types in the demo

The [demo project](../../getting-started/demo.md#private-types-in-the-demo) keeps everything in one public dataset, `production`, with these private types in it:

- **`handbook`**: the Editorial handbook, a Notion-style knowledge base and the AI assistant's knowledge source.
- **`backlogItem`** and **`snippet`**: the handbook's backlog and its synced blocks.
- **`contact`**, **`consultation`**, **`metrologyOrder`**, **`newsletter`**, **`jobApplication`**, **`eventRegistration`** and **`quoteRequest`**: the seven website forms. Their submissions are read in Submissions.

Its tokens show the grants:

- **Next.js read token** and **Live preview (browser)**: `content:read` with the default `types.read` `["*"]`. They read the posts and pages, never a private document.
- **Form export**: `content:read` and `content:private-fields` on `production`, `types.read` `["*"]` plus the seven form types. It reads and exports the submissions, not the handbook.
- **Demo agent**: `types.read` `["*"]` plus the seven form types, `handbook`, `task`, `post` and `guide`. It follows the handbook, triages the Submissions screen and reads the private post *Internal roadmap* and the guide's private section.

The same query with and without the grant:

```bash
# The Form export token: the submissions are counted
curl -s -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
  -H "Authorization: Bearer $EXPORT_TOKEN" \
  --data-urlencode 'query=count(*[_type == "newsletter"])'
# → "result": 8

# The Next.js read token: they do not exist
curl -s -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
  -H "Authorization: Bearer $READ_TOKEN" \
  --data-urlencode 'query=count(*[_type == "newsletter"])'
# → "result": 0
```

Members of the team read all of them in the Studio. The custom role *Translator* has a read list (`types.read`) without them, so its member sees none.

Files follow their upload, not the type. The Studio uploads files into a private type's documents as private files (signed URLs only), as the handbook's covers and images are. An image picked from the public media library stays public wherever it is used. When a document's visibility changes later, its files change with it: see [Files follow the document](#files-follow-the-document) and [Private files](../images-and-media/other-files-and-privacy.md#private-files).

#### References between public and private content

A public document must not hold a **strong** reference to a private one. Otherwise `->` would be the obvious way to leak private data, and the private document could never be deleted while the public one exists. The schema validator rejects it:

```text
types[3].fields[2].to: Public type "page" has a strong reference to private type "lead". Mark the field "weak": true or "allowPrivateRef": true …
```

- Use `weak: true`.
- Or use `allowPrivateRef: true` if you deliberately want a strong reference.

In both cases, `->` returns `null` for anonymous readers. Private documents may reference public ones freely, for example a lead pointing at the product page it came from.

### Private documents

Make single documents private in a public type, or share single documents of a private type. It works like a private post in WordPress or **Share to web** in Notion.

Private means every member who reads the type sees it. To keep a document from other members too, [share it with chosen people](document-sharing.md).

1. Turn it on for the type with `perDocumentVisibility: true`. The type's `visibility` becomes the default of its documents:

   ```ts
   // Public posts; a post can be made private.
   defineType({
     name: 'post',
     type: 'document',
     perDocumentVisibility: true,
     fields: [/* … */],
   })

   // A private knowledge base; a page can be shared.
   defineType({
     name: 'handbook',
     type: 'document',
     visibility: 'private',
     perDocumentVisibility: true,
     fields: [/* … */],
   })
   ```

2. Deploy the schema:

   ```bash
   npx separe schema deploy
   ```

People then have **Make private…** and **Make public…** in the document menu ([Choose who can open or edit a document](../../manual/restrict-a-document.md#keep-a-document-off-the-website)).

The same over the API, with the visibility action:

```http
POST /p/<project>/v1/data/actions/production
Content-Type: application/json

{
  "actions": [{
    "actionType": "separe.action.document.visibility",
    "publishedId": "internal-roadmap",
    "visibility": "private"
  }]
}
```

Agents send the same action with the MCP tool `run_document_actions`. `null` puts a document back to its type's default.

What happens:

- The document keeps its choice in the system field `_visibility`: `public` or `private`. Without it, the type's default applies.
- The change takes effect at once on the draft and the published version. Nothing is published, so no unfinished draft edit goes live with it.
- A private document follows every rule of private types on this page: members and granted tokens read it, the website gets 404 for it, and sitemaps, `llms.txt`, search, feeds, share images and webhooks without private data leave it out.
- A public document of a private type is an ordinary public document. It gets a URL, SEO and a share image.

Rules:

- **Permission:** changing it needs `content:publish` and write access to the type. Agent policies count it as publishing, so **Ask before publishing** holds it for approval.
- **Only the action changes it.** An edit, a full replace, a restore or a release publish keeps the current value. A write that tried gets a `visibility_unchanged` warning.
- **New documents** may be created private with `"_visibility": "private"` in their attributes. Write-only tokens cannot choose it, and form types cannot have per-document visibility.
- **Copies** (duplicates and translations) start with the visibility of their source.
- **Grants** name the type: a token with `types: { read: ["*", "post"] }` reads private posts and may change their visibility.
- **Without the grant**, a token (an editor token with the default scope included) cannot see private posts, so the action answers `404 not_found` for them. It cannot make a post private either: it would lose the post. That fails with `403 visibility_hides_document`.
- **Page trees** pass it on. See [Inheritance in page trees](#inheritance-in-page-trees).
- **Files** follow the document. See [Files follow the document](#files-follow-the-document).
- **Turning it off** (`perDocumentVisibility` removed) makes every document follow its type again.

The demo has one private post, **Internal roadmap**. The [Next.js example](../../getting-started/demo.md#private-types-in-the-demo) answers 404 for `/blog/internal-roadmap`.

#### Inheritance in page trees

In a [page tree](../content-modeling.md#page-trees) with `perDocumentVisibility`, a page takes the visibility of its parent pages.

- **A page without its own setting inherits.** The nearest parent page that has a setting decides. With no such parent, the type's default applies.
- **A page with its own setting keeps it.** Its child pages inherit from it. A public page inside a private section stays public, and so do the pages below it.
- **Make a section private** and every page below it without its own setting is private at once.
- **Move a page** and it inherits from its new parents at once. Webhooks, live events, the CDN purge and sitemaps follow, as for the switch.

Set it and take it off again:

- **Make private…** or **Make public…** sets it on the page. The menu then says **Set on this page**.
- **Reset to inherited…** takes the setting off. The menu then says **Inherited from “<parent>”**.
- Over the API, `"visibility": null` resets. In the MCP tool it is `"default"`.

Read what applies:

```http
GET /p/<project>/v1/data/info/production/guide-launch-checklist
```

The response:

```json
{
  "id": "guide-launch-checklist",
  "visibility": null,
  "effectiveVisibility": "private",
  "visibilitySource": "inherited",
  "inheritedFrom": "guide-internal"
}
```

- `visibility` is what is set on the document, or `null`.
- `effectiveVisibility` is what applies: `public` or `private`.
- `visibilitySource` says where it comes from: `explicit` (the document), `inherited` (a parent page) or `type` (the type's default).
- `inheritedFrom` is the parent page that decides. It is `null` when you cannot read that page.

The visibility action returns these fields in `visibility`, and `get_document` has them too. `visibilityChanges` counts the documents the write made private and public, the pages that inherit included.

How it is stored:

- `_visibility` holds a document's own setting. Absent means inherit.
- `_inheritedVisibility` holds what a page inherits. The server keeps it, on every version, when a page is created, moved or deleted, or when a setting changes. A write cannot set it.
- Queries filter on both:

  ```groq
  *[_type == "guide" && coalesce(_visibility, _inheritedVisibility) == "private"]
  ```

- Every page whose inherited visibility changes gets a history entry of the kind `visibility`. Its content and its updated date stay.

Drafts and moves:

- A move that is not published yet changes the draft only. The published page keeps its place and its visibility until the move is published.
- A draft is private whenever its published page is. Moving a draft out of a private section does not open it before the move is published.
- Only people who may publish change what the website sees: a writer without `content:publish` moves drafts, never published pages.
- A version in a [release](../releases.md) inherits in the tree as the release leaves it. A new page under a private page is private in the release's perspective and in the release's lists, and so is a public page the release moves there. The published page changes when the release is published.

Translations: each language has its own tree, so a translation inherits from its own parent pages. A translation that starts without a parent gets its source's visibility set on it.

The demo's user guide has the private section **Internal notes**. Its page **Launch checklist** has no setting and inherits.

#### Files follow the document

When a document's visibility changes, its files change with it. This holds for the switch, for a parent's switch, for a move in the page tree, and for an import, a restore or a promotion that changes a document's visibility.

- **A document becomes public:** its [private files](../images-and-media/other-files-and-privacy.md#private-files) move to the media library, so the website can show them.
- **A document becomes private:** the library files that only private documents use move to private storage. Their public URLs stop working, and a configured CDN is purged.
- **A file something public still uses stays public.** That is another public document, a version waiting in a release, a member's [profile](../profiles.md), the project settings or another dataset of the project.

What to expect:

- The write answers when the files are in place, at most 20 seconds later; a longer move goes on in the background. Other requests do not wait for it. `visibilityChanges.files` says what moved:

  ```json
  {
    "visibilityChanges": {
      "toPrivate": 1,
      "toPublic": 0,
      "ids": ["plan"],
      "files": { "toPublic": 0, "toPrivate": 2, "stayPublic": 1 }
    }
  }
  ```

- A dry run returns the same numbers and moves nothing. The Studio shows them before you confirm: "2 files become private".
- A moved file gets a new asset id: `image-…` becomes `private-image-…`, and back. Every reference to it is rewritten in the same transaction, in every document that uses it and in the versions of releases that are not published yet. No reference is ever broken.
- The move needs no `assets:write`. It is part of the visibility change, so it needs what that needs.
- A crash halfway is finished when the server starts again. Until then the document is already private, and its references still work.
- A move that fails is retried on its own and shown in Server admin › Health. See [When a file move fails](#when-a-file-move-fails).
- The activity log records the moved files as asset events.

Not moved:

- Files of a document that was created private or public and never changed. Files follow a change.
- A file whose stored content is missing.
- Older revisions and documents in the Trash keep the old asset id. Restoring one from before the move brings back a reference to an asset that no longer exists: pick the image again.

#### When a file move fails

A move fails when the media storage refuses or does not answer: wrong credentials, a key without permission to write or delete, a full disk, an outage.

What is true while a move waits:

- The document's own visibility is in force. A private document is private at once.
- No reference is broken. The document still uses the file at its old place.
- **A library file of a document that became private can still be public.** Its public URL keeps working until the move finishes. This is the case to act on.
- A private file of a document that became public is not in the library yet, so the website misses it.

What the server does:

- It retries on its own, with a growing delay: after 30 seconds, 2 minutes, 10 minutes, 30 minutes, then 1, 2, 4, 8 and 8 hours. That is ten tries in about a day.
- A restart tries every waiting move at once.
- After the last try the move is `failed`. The activity log records it (`visibility.files_failed`), and it waits for a retry by hand or a restart.
- A failing move does not hold up other moves.
- A storage call that does not answer within a minute (longer for large files) counts as a failure, so one stuck file cannot block the rest.

Where you see it:

- **Server admin › Health**, the check **File visibility moves**: how many moves wait, in which project and dataset, how old the oldest is and the last error.
  - A warning when a move fails or is older than 10 minutes.
  - A failure when a file of a document that became private can still be public.
- On the server:

  ```bash
  npx separe-server doctor --only file_moves
  ```

- Over the API, for instance admins and `ops` instance tokens:

  ```bash
  curl -H "Authorization: Bearer $TOKEN" https://cms.example.com/v1/instance/file-moves
  ```

- Over MCP: `get_instance_status` (the part `file_moves`, and the `file_moves` health check), and `call_api` `POST /v1/instance/file-moves/retry`.

What to do:

1. Read the last error. It names what the storage refused.
2. Check the storage:

   ```bash
   npx separe-server doctor --only media
   ```

   With S3, the key needs to put, get, list and delete objects.
3. Fix the cause. A change in `.env` needs a restart, and the restart retries the moves.
4. Without a restart, retry by hand: **Retry now** in Server admin › Health, or:

   ```bash
   curl -X POST https://cms.example.com/v1/instance/file-moves/retry \
     -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"dryRun": true}'
   ```

   Leave out `dryRun` to retry. Agents call the same route with `call_api`. A retry by hand is recorded in the activity log (`visibility.files_retried`).

Reference: [HTTP API: file moves](../../reference/http-api/operations.md#file-moves).

### Private fields

One document type can hold public and private data. The website gets the public fields. People and agents allowed to read private fields get all of them.

**1. Mark the fields.** Put them in a private tab, or mark a field or a fieldset:

```ts
defineType({
  name: 'project',
  type: 'document',
  groups: [
    { name: 'caseStudy', title: 'Case study', default: true },
    { name: 'internal', title: 'Internal', visibility: 'private' },
  ],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'caseStudy' }),
    defineField({ name: 'summary', type: 'text', group: 'caseStudy' }),
    defineField({ name: 'budget', type: 'number', group: 'internal' }),
    defineField({ name: 'internalNotes', type: 'text', group: ['caseStudy', 'internal'] }),
  ],
})
```

In the Studio: **Schema › the type › Settings › Tabs**, switch **Private** on for a tab or a fieldset. For one field, open it and switch on **Who reads it › Private field**. Deploy the schema.

**2. Check who reads them.** The permission is `content:private-fields`:

- **Have it:** owner, admin, developer, editor and contributor. Agents with one of these roles.
- **Do not have it:** viewer, anonymous visitors, and tokens with `content:read` alone, such as the website's read token.

To give it to a token or a custom role, add `content:private-fields` to its permissions. Never give it to a website token.

**3. Read as the website.** The private fields are absent. A projection that names one gets `null`:

```bash
curl "$SEPARE_URL/p/$PROJECT/v1/data/query/production" \
  -H "Authorization: Bearer $READ_TOKEN" \
  --data-urlencode 'query=*[_type == "project"][0]{title, budget}'
# → "result": { "title": "Calibration lab for Harbour Works", "budget": null }
```

The same query with an editor's token returns the budget.

**What readers without the permission never learn.** The field does not exist for them anywhere:

- Documents, queries and `GET /data/doc`, on every perspective (drafts and releases too).
- Filters and ordering: `*[budget > 1000]` matches nothing, `order(budget)` sorts by nothing.
- `->`, `...`, `select()` and `coalesce()`.
- Search: private fields are not indexed for anyone. Search only finds a document by its public fields.
- History, revisions and diffs; validation messages leave out the value.
- Webhooks without **Include private documents**, and plugins' `onPublish` hooks without `includePrivate`.
- Exports by non-admins, `llms.txt` and `schema.json` for anonymous readers.
- Live events, the activity log and notifications: the names of changed private fields are left out.

**Writes.** A writer without the permission edits the public fields. Leave the private fields out: their stored values are kept. Sending another value, or unsetting one, is refused:

```json
{ "error": { "code": "private_field_forbidden",
  "message": "Writing the private field \"budget\" of \"project\" needs the permission content:private-fields",
  "details": { "type": "project", "fields": ["budget"], "required": "content:private-fields" },
  "hint": "Leave the private fields out (their stored values are kept), or write with a role or token that has content:private-fields (…)" } }
```

A new document may bring private values, such as a website form that fills them.

**In the Studio.** A crossed-out eye and **Private** mark private tabs, fieldsets and fields. Point at it: "Not on the website; only people and tokens allowed to read private fields". People without the permission see **Hidden** instead of the value, in the editor and in lists.

**Agents.** `get_schema` marks private fields with `[private]`. `get_document`, `query` and `search_documents` follow the agent's role like any other read.

**In the demo:** the client projects (`project`, **Content › Client projects**) show a case study on the website (`/work`) and keep the budget, the client contact and internal notes in the private **Internal** tab. Sign in as a viewer (`ines@example.com`) to see **Hidden**.

Reference: [Private fields](../../reference/schema/fields.md#private-fields) and [Permissions](../../reference/permissions.md#private-fields).

### Templates

A [template](../notion-style-pages/templates.md#templates) of any type is private, whatever its type and its own visibility. On top of that:

- Only principals with `content:write` on its type list, read and use it. A token with `content:read` alone, such as a website's read token, never gets one: not by query and not by id.
- A template of a private type, or one set private, also needs the grant for that type's private content, like the page would.
- Queries, views, page trees and search leave templates out for everyone. The templates routes and `list_templates` list them.

### How the Studio shows them

The Studio marks private types and private datasets with a small crossed-out eye: in the Content pane, list and page headers, the editor header (a **Private** badge), new-document menus, type pickers, the command palette, the Schema list and the dataset switcher. Point at it or focus it for what private means. See [How the Studio shows private types and datasets](../studio/lists-and-views.md#how-the-studio-shows-private-types-and-datasets).

Private documents get the **Private** badge in the editor header and the crossed-out eye in document lists. Lists of types with per-document visibility have a **Visibility** filter: all, public or private documents.

### What is and is not exposed

"Anonymous" here means any principal without `content:read` on the dataset: visitors, your public website, a write-only token, or a token scoped to a different dataset. API tokens with `content:read` but **without a grant** for a private type are treated like anonymous readers for that type everywhere below. The documents, their files and their counts do not exist for them. [Private documents](#private-documents) of a type with per-document visibility count as private documents everywhere below.

Readers with `content:read` (users, and tokens granted the type) see everything below, except where noted.

- **Queries** such as `*[...]`, `*[_type == "lead"]` and `*[_id == "<id>"]`: private documents do not exist for anonymous readers.
- **Counts and tests**: `count(*)`, `select()`, `defined()`, `match` and boolean tricks do not count private documents for anonymous readers. For example:

  ```groq
  count(*[email == "x"]) > 0
  ```

- **`->` dereference**: `null` for anonymous readers, resolved for readers.
- **`references()`** and `*[references(^._id)]`: private referrers do not exist for anonymous readers.
- **`GET /data/doc/<ids>`** (SDK `getDocument(s)`): private documents are omitted for anonymous readers, returned for readers.
- **Response `cacheTags`**: never contain private ids for anonymous readers.
- **ETag and CDN cache**: anonymous responses do not change on private writes. There is no cache churn, and no signal that someone submitted a form. Reader responses are not cached.
- **`llms.txt` and `schema.json` with `exposeSchema`**: anonymous readers get the schema without private types, their fields and reference targets. Only the input contract of anonymous forms is listed. Readers get the full schema, with private types marked.
- **Asset documents of private files**: invisible to anonymous readers (`*[_type == "separe.fileAsset"]` skips them). Readers see them with `url: null`.
- **Public CDN `/images/...` and `/files/...`**: private files are not there (404). Readers use signed URLs only (`/files/private/…`, 5 minutes, image sizes with transform parameters, never cached outside the browser's memory). See [Private files](../images-and-media/other-files-and-privacy.md#private-files).
- **Webhooks**: not sent for private documents, and projections dereference private documents to `null`, unless the hook has **Include private documents**. A published document that becomes private reaches the other hooks as `unpublished`, and one that becomes public as a new document.
- **URLs**: private documents have none. The route resolver answers 404, and sitemaps, `separe::url()` and `llms.txt` leave them out.
- **MCP**: write-only tokens get no tools, resources or prompts. Readers see private documents, and private types are marked in tool descriptions.

Files and folders of the media library that you make private yourself follow the same rules, with a grant of their own: [Private files and folders](../images-and-media/private-files.md).

How it works: every read goes through one in-memory view of the dataset. Principals without `content:read` get the published view with private documents removed. Query features cannot reach around the filter, because the documents are simply not there. The test suite (`test/private-forms.test.ts`) tries each path in the list.

### Tokens and private data

Who reads private types:

- **Signed-in user (Studio)**: as the role allows. Built-in roles read all, except that a viewer reads no form submissions. Custom roles read their read scope.
- **Form submissions**: every reader also needs `content:private-fields` (contributor and up; a custom role or token that grants it). See [Form submissions](../../reference/permissions.md#form-submissions).
- **API token with `content:read`**: only the types its `types.read` names, including the private documents of types with per-document visibility. The default (`["*"]`) names none.
- **API token with `admin`**: all.
- **Personal agent token, OAuth connection**: only when its own type scope names them, and never more than the user's role (both scopes apply). Personal tokens use **Read private data** (`types.read: null`). For OAuth connections, edit the backing token under **Settings › API › Connections**.
- **Write-only token (`content:create`)**: never.

To grant private reads:

- **Private media files:** the entry `separe.privateMedia` in `types.read`, or the checkbox **Private media files** in the same place as the types ([Who opens a private file](../images-and-media/private-files.md#who-opens-a-private-file)).
- **When you create a token:** **Settings › API › Tokens › Advanced › Document types** (tick the type), or `"types": { "read": ["*", "lead"] }` in `POST /v1/projects/:id/tokens`.
- **Later:** **Settings › API › Connections › Agent permissions**, or `PATCH /v1/projects/:id/tokens/:tokenId` with `types` in a Studio session.

Only document types of the schema and `separe.privateMedia` can be named, and you can only grant what you can read yourself. Give the grant to tokens that process submissions, such as a triage agent or a CRM sync. Never give it to a website's read token. Tokens that work with Submissions or `list_submissions` need the form type in `types.read` and the permission `content:private-fields`. Admin tokens do not.

**Roles.** Custom roles with a read list (**Settings › Members › Roles**) apply to private types everywhere, including published reads of a public dataset. A "Blog editor" role that cannot read `lead` sees no leads in queries, Submissions, signed URLs or MCP. Private files follow the documents that use them.
