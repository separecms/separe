---
updated: 2026-12-19
---

# HTTP API: forms and submissions

Website forms, their settings and Submissions.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Forms and submissions](#forms-and-submissions)

## Forms and submissions

Public form submissions into private types, and the Submissions screen that reads them. Guide: [Forms](../../guides/forms.md); errors: [Forms and private files](error-codes/media-and-forms.md#forms-and-private-files).

These routes belong to the `forms` [module](../../self-hosting/modules.md#forms-and-submissions-forms-on-by-default), on by default. While it is off, every route under `/p/:projectId/v1/forms/…` and `/v1/projects/:projectId/forms…` answers `404 module_disabled`. The private file routes (`…/assets/private-url/…`, `/files/private/…`) stay available.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| POST | `/p/:projectId/v1/forms/:dataset/:type` | A, T | none, or a token with `content:create` for the type (or `content:write` + `content:publish`) | Submit a form: JSON, `application/x-www-form-urlencoded` or `multipart/form-data` (files). |
| GET | `/p/:projectId/v1/forms/:dataset` | S, T | `content:read` | `{ forms, unread }`. |
| GET | `/p/:projectId/v1/forms/:dataset/submissions` | S, T | `content:read` | The submissions of every form you may read in one list, newest first, [paged](../http-api.md#paged-lists). |
| GET | `/p/:projectId/v1/forms/:dataset/:type/submissions` | S, T | `content:read` | The submissions, newest first, [paged](../http-api.md#paged-lists). |
| GET | `/p/:projectId/v1/forms/:dataset/:type/export` | S, T | `content:read` | Download as CSV, or JSON with `?format=json`. |
| PATCH | `/p/:projectId/v1/forms/:dataset/:type/submissions` | S, T | `content:publish` | Triage several submissions: status, assignee and follow-up date. |
| POST | `/p/:projectId/v1/forms/:dataset/:type/submissions/:id/notes` | S, T | `content:publish` | `{ text }` (up to 4,000 characters): add an internal note → `201 { note, transactionId }`. |
| DELETE | `/p/:projectId/v1/forms/:dataset/:type/submissions/:id/notes/:key` | S, T | `content:publish` | Delete a note: its author, or an admin → `{ deleted }`. |
| POST | `/p/:projectId/v1/forms/:dataset/:type/submissions/delete` | S, T | `content:publish` | `{ ids }` (1 to 1000): erase submissions with their history and uploaded files → `{ deleted }`. |
| POST | `/p/:projectId/v1/forms/:dataset/:type/test` | S, T | `content:write` (and write access to the type) | Send a test submission through the real intake (validation, consent, files, first status, notification email, `submitted` webhook). |
| GET | `/p/:projectId/v1/assets/private-url/:dataset/:assetId` | S, T | `content:read` | A signed URL `{ url, expiresAt }` for a private file. |
| GET | `/files/private/:projectId/:file?exp=&sig=` | signature | – | The private file. `403 invalid_signature`, `410 url_expired`, `404` for unknown files. |

- **POST `/p/:projectId/v1/forms/:dataset/:type`**: answers `201 { ok, id }`.
  - Reserved fields: `_page`, `_formTitle`, `_site`, `_lang`, `_captcha`, `_screen`, the captcha providers' token fields and the honeypot.
  - `_screen` is the visitor's screen size, `"<width>x<height>"`, each 1–16384. Anything else is `422 invalid_screen`.
  - With a token, `X-Separe-Client-IP` and `X-Separe-Client-User-Agent` name the visitor (rate limits; the [client details module](../../guides/client-details.md)).
  - An `Idempotency-Key` header (1–200 printable ASCII characters) makes a retry safe: the same key answers `200 { ok, id, replayed: true }` with the first submission. While the first request still runs, the answer is `409 idempotency_in_progress`.
  - A reference field takes a document id or `{ _ref }`; with `multiple`, a JSON array or a repeated input. Each id must name a published document of a `to` type that anonymous visitors can read, in this dataset.
  - Otherwise the answer is `422 validation_failed` with `reference_missing` (the same for an unknown id, a draft and a private document), `reference_type`, `duplicate_reference` or `max` ([Link the document the page shows](../../guides/forms.md#link-the-document-the-page-shows)).
  - Files count toward the organization's `storageBytes` quota (`409 quota_exceeded`).
  - A body over the form's limits is `413 too_large`; another content type is `415 unsupported_media_type`; an origin the form does not allow is `403 origin_not_allowed`.
  - `OPTIONS` answers the CORS preflight for allowed origins.
- **GET `/p/:projectId/v1/forms/:dataset`**: every form type, each with:
  - counts per status and per form key;
  - `unread` (submissions in its first status), `assignedToMe` (open items assigned to you) and `latest` (newest `receivedAt`);
  - its endpoint, settings and embed `snippets` `{ html, fetch, server, next }`.

  The top-level `unread` sums them: the Studio's Submissions badge.
- **GET `/p/:projectId/v1/forms/:dataset/submissions`**: the Studio's **All forms** and **Assigned to me** views. It searches every form type whose private type your credential may read; the others are left out without an error.
  - Filters: `q`, `status`, `from`, `to` and the work queue filters below. `sort`: `received` (the default), `status` or `followUp`; `pageSize` up to 200.
  - The answer is `{ submissions, total, forms, page, pageSize, pages, sort, order }`. Each submission keeps its `_type`; `forms` counts the matches per form type.
- **GET `/p/:projectId/v1/forms/:dataset/:type/submissions`**: filters are `?status=&form=&q=`, plus the period, the field filters and the work queue filters below. A token whose type scope does not name the type gets `403 private_type_not_granted`; a caller without `content:private-fields` (a viewer) gets `403 form_submissions_forbidden`.
  - `from` and `to`: when it was received, as ISO 8601 dates or times (both ends included; a date alone in `to` includes that whole day, UTC). A value that is not a date, or `from` after `to`, answers `400 bad_request` with a hint.
  - `field.<name>=<value>,<value>`: the form's own text and select fields (a submission matches when the field holds one of the values exactly; a multi-select matches when one of its values does). A field the form does not have, or one of another kind, answers `400 bad_request`; `details.fields` lists the fields you can filter by.
  - `facets=1` adds `facets: { <field>: [{ value, count }] }`: the values of each filter field under the other filters, the 50 most common.

  ```bash
  # Newsletter signups for Events received in November, with the counts of each field's values
  curl "$SEPARE/p/$PROJECT/v1/forms/production/newsletter/submissions?field.topics=Events&from=2026-11-01&to=2026-11-30&facets=1" \
    -H "Authorization: Bearer $TOKEN"
  ```

- **GET `/p/:projectId/v1/forms/:dataset/:type/export`**: takes `?status=&form=&assignee=&due=&q=&from=&to=` and the `field.<name>` filters, so it exports what the list shows. `?ids=<id>,<id>` exports only those submissions (1–1000; one id names the file after it).
- **PATCH `/p/:projectId/v1/forms/:dataset/:type/submissions`**: the body is `{ ids, status?, assignee?, followUp?, dryRun? }`. Send at least one of `status`, `assignee` and `followUp`. The server keeps them in `_submission` with the status, so GROQ reads them too (`_submission.assignee == $me`).
  - `assignee`: the user id or email address of a project member whose role may read the form (an address matches only people with access to the project; the error echoes what you sent), `"me"` (the person your credential acts for) or `null` to unassign. Anyone else is `422 invalid_assignee`. A new assignee other than you gets an email with a link to Submissions, never the submitted data. `_submission.assignedAt` and `assignedBy` record the change.
  - `followUp`: a date (`YYYY-MM-DD`) or `null` (`422 invalid_follow_up`).
  - The answer is `{ updated, transactionId }`; `dryRun: true` only counts the submissions that would change.
- **Work queue filters** of the list and the export: `assignee=me` (yours), `none` (unassigned), `any` (assigned) or a user id; `due=true`: open submissions whose follow-up date is today or earlier. Open means not in a closing status (`resolved`, `done`, `closed`, `spam`, `archived`, `rejected`; for other custom statuses, the last one). `sort=followUp` lists the earliest follow-up first.
- **Client details**: with the [client details module](../../guides/client-details.md), each submission of the list and the JSON export has `_client: { browser, os, device, country, ip, screen?, at }` (`ip` truncated or `h:…` hashed; left out for MCP and in-process calls). The CSV export adds `client.browser`, `client.os`, `client.device`, `client.country`, `client.ip` and `client.screen`. `_client` is added when read: it is not part of the document, its history or GROQ.
- **Notes**: `_submission.notes` is a list of `{ _key, text, by, at }`. A note that an automation's `submission.update` step wrote also has `automation: { id, title }`, and `by` is the automation's run-as credential; the Studio shows the automation as the author. Notes never leave Submissions: the submitter does not see them, and they are erased with the submission. At most 200 per submission (`422 too_many_notes`), 4,000 characters each (`422 note_too_long`).
- **POST `/p/:projectId/v1/forms/:dataset/:type/test`**: the body is `{ fields? }`, your values merged over generated sample values. Required file fields get a small PDF. A reference field gets the id of a published document of its type.
  - It skips captcha, origin and `requireToken`. It is rate limited per caller, 5 per minute.
  - The submission is stored with `_submission.test: true` and `via: "api"`.
  - The answer is `201 { ok, id, type, dataset, sent, notified, studioUrl }`. Validation errors are as for visitors.
- **GET `/files/private/:projectId/:file?exp=&sig=`**: raster images (JPEG, PNG, WebP, GIF, AVIF) take the [image transform](assets.md#asset-cdn) parameters after `exp` and `sig`, for example `&w=320&h=320&fit=crop&auto=format`. The signature covers the file and the expiry, not the parameters. Under load the answer is never `503`: WebP for AVIF, or the stored file, with `X-Image-Fallback` ([Private files](../../guides/images-and-media/other-files-and-privacy.md#private-files)).
  - Variants are made in memory and never written to the shared image cache, so erasing a file leaves no copy behind.
  - Every response is `Cache-Control: private, no-store` with `nosniff`, `Referrer-Policy: no-referrer` and a sandboxing CSP. `dl` downloads the stored original and ignores transform parameters.
  - Bad transform parameters answer `400` only after the signature checked out.
- **GET `/p/:projectId/v1/assets/private-url/:dataset/:assetId`**: only for files the caller can read.
  - A private file (a form upload, a file of a private document): valid 5 minutes, or `?ttl=` seconds (1–3600).
  - An image or file of a **private dataset**: a signed URL on its usual `/images/…` or `/files/…` address, valid `?ttl=` seconds (60–86400, default 3600).
  - `404` for assets of public datasets (their URLs need no signature).

### Create and change forms

A form is defined by the website. Pass the fields and rules of its `<form>`, and Separe creates a private type with the form enabled and validation that mirrors those rules. Templates are optional starting points.

Guide: [Let an agent set up your form](../../guides/forms.md#let-an-agent-set-up-your-form). MCP: `create_form`, `update_form`, `get_form` and `send_test_submission`.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| POST | `/v1/projects/:projectId/forms` | S, T | `schema:write` | Create a form on a project whose schema is edited live (`409 schema_managed_in_code` otherwise: use `defineForm` in code). |
| POST | `/v1/projects/:projectId/forms/from-html` | S, T | `content:read` | `{ html }` → `{ fields, notes, action }`. |
| GET | `/v1/projects/:projectId/forms/:type` | S, T | `schema:write`, or `content:read` with the type's grant | One form as a field list: `{ type, title, enabled, fields, form, settings, owner, endpoint: { url, snippets } }` (`?dataset=` for the endpoint). |
| PATCH | `/v1/projects/:projectId/forms/:type` | S, T | `schema:write` | Change a form. Settings change at any time, also while the schema is managed in code. |

- **POST `/v1/projects/:projectId/forms`**: the new type gets the schema part. `notify`, `origins` and `retentionDays` become the form's settings, with the default statuses and rate limit (change them with `PATCH …/forms/:type`). It is saved through the schema write path (history, audit, events). The body:

  ```text
  { title?, fields | html, typeName?,
    notify?, notifyIncludeData?, notifyWebhook?,
    origins?, retentionDays?, dataset?, dryRun? }
  ```

  - `{ forms: [ … ] }` creates several.
  - `fields` is `[{ name, type, title?, required?, min?, max?, pattern?, options?, consent?, description?, to?, multiple? }]`. `type` is one of `string`, `text`, `email`, `phone`, `url`, `number`, `boolean`, `date`, `select`, `file` and `reference`.
  - A `reference` field needs `to`: a document type or a list of them. Each must be a public document type of the schema: a private type, a form or an unknown type is `400 invalid_form_fields` at `fields[i].to`. `multiple: true` takes a list of ids; `min` and `max` then count documents (`max` default 10, at most 20). It is stored as a weak reference, or an array of them.
  - `html` is the form's markup or JSX, read into fields (see `from-html`).
  - Without `fields` or `html` the answer is `400 invalid_form_fields`. Examples for a site without a form: the `separe-admin` skill, `references/form-examples.md`.
  - The answer is `201`, or `200` with `dryRun`:

    ```text
    { types, endpoints: [{ type, dataset, url, snippets }],
      saved, dryRun, version, changes, warnings, notes? }
    ```

  - Errors: `400 invalid_form_fields`, `400 invalid_form_settings`, `400 invalid_type_name` and `409 form_type_exists` (with `details.suggestion`).
- **POST `/v1/projects/:projectId/forms/from-html`**: the fields of the first `<form>`: input types, `required`, `minlength`/`maxlength`, `min`/`max`, `pattern`, select and radio options, required checkboxes as consent, and labels.
  - Hidden, submit, password and spam-trap inputs are skipped.
  - Names with `-` are renamed to camelCase and listed in `notes`.
- **GET `/v1/projects/:projectId/forms/:type`**:
  - `settings` are the form's operational settings: `notify`, `origins`, `retentionDays`, `captcha`, `statuses`, `rateLimit`, `successRedirect` and `errorRedirect`. They are project settings, never in the schema.
  - `form` is the schema's part of the form (`enabled`, `honeypot`, uploads, `requireToken`). No key is in both.
  - `owner` is the schema owner. While it is `"code"`, the fields change in code.
  - Who reads it: callers with `schema:write`, who can change the form anyway, and callers who read the form's submissions (`content:read`, `content:private-fields` and the type's private grant).
  - A credential with `content:read` but without the grant gets `403 private_type_not_granted`. The `hint` names the fix: add the type to its type scope.
  - A credential with `content:read` but without `content:private-fields` gets `403 form_submissions_forbidden`. The `hint` names who has it.
  - Without `content:read` the answer is `403 forbidden`. A type that is not a form is `404 form_not_found`.
- **PATCH `/v1/projects/:projectId/forms/:type`**: changes settings and fields. Also takes `dryRun?`, `force?` and `dataset?`.
  - Settings: `{ notify?, notifyIncludeData?, notifyWebhook?, origins?, retentionDays?, statuses?, captcha?, rateLimit?, successRedirect?, errorRedirect? }`. `null` removes one. Invalid values are `400 invalid_form_settings` with paths.
  - `notifyIncludeData: false` emails only a link to the submission. `notifyWebhook: false` turns the `submitted` webhook event off for this form. `true` or `null` restores either.
  - `notify` is a list of email addresses, or the stored shape that `GET` returns in `settings.notify`: `{ emails?, includeData?, webhook? }`. Keys left out keep their value; the flat flags win over the object's keys.
  - Fields: `{ fields?, title?, enabled?, studioCreate? }`. They are schema changes, allowed only while the schema is edited live. Otherwise `409 schema_managed_in_code`.
  - `fields` is the whole list, in the shape `GET` returns: a field left out is removed (stored submissions keep its values), a new name is added, a known name is changed.
  - `studioCreate: true` lets project admins add a submission by hand in the Studio; `false` removes it ([Add a submission by hand](../../guides/forms/submissions.md#add-a-submission-by-hand)).
  - An unknown key is `400 bad_request`; `details.known` lists the keys.
  - The answer:

    ```text
    { type, settings, fields, saved, dryRun, changes,
      breaking, forceRequired, impact, warnings, endpoint }
    ```

Submission validation errors (`422 validation_failed`) carry `field`, the field's title, next to `path` and `message`, so a website can show "Email: Must be a valid email address" as is.
