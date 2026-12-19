# Schema and forms without a repository

A new project's schema and Structure are edited **live**: `upsert_type` and the tools below apply. A website that deploys its schema owns it in **code**: a coding agent changes `separe.config.ts` in the site's repository (client skills `separe-content-modeling` and `separe-best-practices`), and live writes answer `409 schema_managed_in_code` (a dry run still answers the change, with that code as its first warning; without a local config, `separe schema pull --out schema.ts` writes the deployed types as code). The first `separe schema deploy` to a new project makes the code the owner. `get_schema` reports the `owner`. Ask the user where the site's code is before you change anything here. Guides: [Owner: code or live](../../../docs/guides/content-modeling/deploying.md#owner-code-or-live), [Forms: without a repository](../../../docs/guides/forms.md#without-a-repository).

The schema tools are in the toolset `schema` (with `set_schema_owner` and `set_type_locked`; the form tools are in `forms`).

## Edit a live schema; take a code-managed one over (only with the user's agreement)

A new project is already live: skip step 1. A project managed in code is taken over only when it has no repository and the user agrees:

1. `set_schema_owner` with `owner: "live"` and `dryRun: true`, show the note, then `confirm: true`.
2. Look first: `get_schema` (the digest), with `type` and `format: "full"` for the type you edit, and `format: "field-types"` for a field type you have not used here. `query` a few documents (`perspective: "raw"`) to see real values.

To move the project into a repository later, the coding agent runs `npx separe schema pull --out separe.schema.ts`, then `npx separe schema deploy --takeover` (this replaces the live schema; only with the user's agreement). A new project nothing was modeled in yet needs no `--takeover`: its first deploy makes the code the owner.

## Change a type

1. Write the **full** type definition (the call replaces the type), starting from the `get_schema` full output, as JSON. Model with Sanity's types ([Content modeling](../../../docs/guides/content-modeling.md)):

   ```json
   { "name": "post", "type": "document", "fields": [{ "name": "title", "type": "string", "validation": { "required": true } }] }
   ```

2. `upsert_type` with `definition` (one type) or `types` (several) and `dryRun: true`. Show the user `changes`, `impact`, `forceRequired`, `warnings` and `dataIntegrity` (the stored documents the change leaves with data the schema no longer describes, per kind), then run it without `dryRun`.
3. A change that makes existing documents fail is refused with `schema_breaking_change` unless `force: true`; force only after the user agreed and knows which documents fail.
4. `validate_documents` (no arguments) to confirm nothing unexpected broke.
5. When `dataIntegrity.added.issues` was above 0: nothing was removed. `check_data_integrity` with the `type` lists the documents; clean up only what the user no longer needs (`clean_up_document_data`, `dryRun: true` first; [Data integrity](../../../docs/guides/data-integrity.md)).

## Set up several types at once

A new model (a blog: `post`, `author`, `category`) is one call, not one per type: `upsert_type` with `types: [...]` and `dryRun: true`, then without `dryRun`. The types are checked together with the rest of the schema, so a `post` that references an `author` in the same call is valid in any order; one invalid type rejects the whole call and nothing is saved. Types the call does not list are kept.

A `422 invalid_schema` lists each problem with `path`, `code` and `hint`; fix those paths and resend the whole list. `unknown_reference_target`: create the type it names in the same call. `invalid_rule`: write `validation` as an object (`{ "required": true }`, `{ "min": 1, "max": 80 }`), never as a Sanity rule function.

Type options agents often need, in the same definition:

- `visibility: "private"` for internal records (a handbook, notes): the website and its tokens never read them, and they get no SEO or share images. Tokens that should read them name the type in `types.read` ([Private types](../../../docs/guides/access-control/private-content.md#private-types)).
- `tree: { maxDepth }` for nested pages, and `editor: { mode: "document", properties, icon, cover }` for Notion-style pages (every type has table, board, list, gallery, calendar, timeline, map, chart and form views in its document list). The dry run reports `editor_enabled`; `get_schema` then marks the type `[document-mode]` ([Notion-style pages](../../../docs/guides/notion-style-pages.md#make-a-type-notion-style)). `editor: { mode: "article", lead, panels }` gives long articles a writing canvas with a sidebar; panels place the other fields in the sidebar or below ([Article layout and panels](../../../docs/reference/schema/types.md#article-layout-and-panels)).
- `rollup` (`options: { relation, calc, property?, where? }`) and `formula` (`options: { expression, returns }`) for computed properties: open tasks, a total, an overdue flag. Nothing is stored. Try one with `call_api` `POST /v1/projects/<project>/schema/types/<type>/computed-preview { field, definition }` before `upsert_type`: it answers the problems with `code` and `hint` (`rollup_calc_mismatch`, `formula_cycle`, …), the compiled `groq` and the value on one document. Then `query_view` filters and sorts by it and `get_document { format: "text" }` shows it ([Rollups and formulas](../../../docs/guides/notion-style-pages/connected-pages.md#rollups-and-formulas)).

A person who would rather click can build a new type in the Studio: **Schema › Add document type** ([Studio: Add a document type](../../../docs/guides/studio.md#add-a-document-type)). It sends the same JSON as `upsert_type`, with the same dry run first. On a schema managed in code it only shows the code to paste, so suggest it when the user wants to see the type before it lands in their repository.

The whole schema, removing the types it does not list: `call_api` `PUT /v1/projects/<project>/schema { schema: { types } }` with `dryRun: true`, then `confirm: true`. Rename a field: `rename_field` with `dryRun: true`, then `confirm: true` (it takes a snapshot first; never rename by add + delete, the values would be orphaned). Delete a type: `delete_type`, `dryRun: true`, then `confirm: true`. Earlier versions: `get_schema { format: "versions" }`.

`rename_field` reaches nested fields: `source` is a name or a path (`seo.title` for a field of a group, `steps[].title` for a field of each list item, `sections[hero].title` when a list has several item types), and `to` is the new name. With `type` set to a reusable group (an object type) the values move in every type that uses or includes it; the dry run lists the places in `sites`. Renaming a custom profile field moves the values on every profile (`profiles` in the result); snapshots do not cover profiles.

`rename_field` never merges two fields. A `target` that the list already has, or that documents already hold a different value under, answers `409 conflict` (`details.documents`), in the dry run too, and nothing is written. Tell the user; merging two fields is a migration that moves the values, then the old field is removed. A rename that stopped half-way can be run again.

With the schema in code, a field rename still moves values here: rename it in code first, then `rename_field` with `schema: false`.

Someone else may edit the same type (a person in the Studio's builder, another agent). Pass `ifVersion` to `upsert_type` with the schema version you read (`get_schema`): when the type changed since, the call answers `409 schema_type_changed` and writes nothing. Read the type again, apply your change to it and resend.

Fields that several types share flat (not nested under a field) are an object type that each type lists in `include: ["<object type>"]` ([Schema: include](../../../docs/reference/schema/types.md#include)). A type the project's own Content structure does not open yet needs an item there: `update_structure`.

People edit the same types in the Studio's type builder (Schema › **Edit fields**); it saves through the same dry run. With the AI module on, `call_api` `POST /v1/projects/<project>/schema/propose { prompt, type? }` asks the project's own model for a definition and writes nothing; prefer modeling the type yourself and use it only when the person asks for the project's model.

## Website forms

Forms are defined in the site's code with `defineForm` (client skill `separe-best-practices`, reference `forms`). Form **settings** are not code and change at any time, whoever owns the schema; on a **live** schema the fields change here too.

1. `get_form` with the `type`: fields, settings, the schema owner, the endpoint and snippets.
2. Settings: `update_form` with `type` and `notify` (email addresses, at most 50; or the `{ emails, includeData?, webhook? }` object `get_form` returns), `notifyIncludeData` (`false`: emails carry only a link, no field values), `notifyWebhook` (`false`: no `submitted` webhook event for this form), `origins`, `retentionDays`, `statuses`, `captcha` (`null` removes one), `dryRun: true` first.
3. New form on a live schema: `create_form` with `title` and `fields` (or `html` with the site's markup, then read `notes`), `dryRun: true` first. A field that names the document the page shows is `{ "name": "listing", "type": "reference", "to": "listing" }` (`to`: a public document type or a list of them from `get_schema`; `multiple: true` and `max` for several ids); the site sends the id in a hidden input. `form_type_exists`: use `details.suggestion` as `typeName`. `invalid_form_fields`: fix the listed paths. No form on the site yet: adapt one of the [form examples](form-examples.md) (contact, newsletter, quote, job application, event registration).
4. Changed fields on a live schema: `get_form`, edit its `fields` list, then `update_form` with that whole `fields` list (a field left out is removed), `dryRun: true` first. `forceRequired: true` means stored submissions would fail the new rules: save with `force: true` only after the user agrees.
5. Test: `send_test_submission` with the `type` sends sample values through the real pipeline (validation, notification, webhook) and marks the submission as a test.
6. A write-only token for the website: a person creates it in Settings › API › Tokens (tokens are [Studio only](../../../docs/reference/permissions.md#agent-boundaries)). Tell them the shape: `permissions: ["content:create"]` and `types: { write: ["contact", …] }`; the secret goes into the site's `SEPARE_FORMS_TOKEN`.
7. Triage when the user asks: `list_submissions` (`assignee: "me"`, `due: true` for the work queue) and `update_submission_status` (status, `assignee` as a member's user id or `"me"`, `followUp` as `YYYY-MM-DD`). A new assignee gets an email. `add_submission_note` records what was done (internal; the submitter never sees it). Both write tools need `content:publish`.
8. Export when the user asks: `call_api` `GET /p/<project>/v1/forms/<dataset>/<type>/export` (CSV, or `format: "json"`; `status`, or `ids` for 1–1000 chosen submissions). A token needs the form type in `types.read` and the permission `content:private-fields`.
9. Submissions come from the form. Never create one with `create_document` or a mutation: it answers `403 submission_create_denied` unless you act as a project admin. To let project admins add one by hand in the Studio (a booking taken by phone), `update_form` with `studioCreate: true` (a schema change; in code, `studioCreate: true` in `defineForm`).

Forms are the `forms` module (on by default). While it is off, the intake and Submissions answer `404 module_disabled` and the form tools are gone; submissions stay readable as documents. Turning it back on is an admin decision ([modules-and-plugins](modules-and-plugins.md)).

Submissions are personal data: never copy them into content, prompts or logs.

## Locked types

A locked document type refuses every write to its documents, for everyone (`409 document_type_locked`). The schema locks it with `options: { locked: true }`; an admin overrides it with `set_type_locked` (toolset `schema`, module `type_locks`):

1. `set_type_locked` with `type`, `locked: true` and an optional `note`: locks it.
2. `set_type_locked` with `locked: false` and `until` (an ISO time, at most 30 days ahead): unlocks it for a while; it locks again by itself. Without `until` it stays unlocked.
3. `set_type_locked` with `reset: true`: back to the schema's `options.locked`.

Unlocking needs `confirm: true`: run it with `dryRun: true` first and tell the user which type becomes writable and until when. `call_api` `GET /v1/projects/<project>/type-locks` lists who locked which type and why ([Locked types](../../../docs/guides/content-modeling/deploying.md#locked-types)).
