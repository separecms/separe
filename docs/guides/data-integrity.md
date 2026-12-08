---
updated: 2026-12-08
---

# Data integrity

Find and clean up what stored documents hold that the schema no longer describes. Read this page after you removed, renamed or retyped a field, or removed a type. For content rules such as required fields, read [Validation codes](../reference/validation-codes.md) instead.

**On this page**

- [The rule](#the-rule)
- [What the check finds](#what-the-check-finds)
- [In the document editor](#in-the-document-editor)
- [In the Schema screen](#in-the-schema-screen)
- [Before you save a schema change](#before-you-save-a-schema-change)
- [From the command line](#from-the-command-line)
- [For agents](#for-agents)
- [Over HTTP](#over-http)
- [How a clean-up writes](#how-a-clean-up-writes)
- [Permissions](#permissions)
- [Health and doctor](#health-and-doctor)
- [What it does not do](#what-it-does-not-do)

## The rule

A schema change never changes or deletes stored content. This is the same rule as in Sanity.

- Remove a field, and the documents keep its values.
- Change a field's type, and the documents keep the old values.
- Remove a type, and its documents stay in the dataset.

Separe shows this data and removes it only when you ask. Every removal is a normal write, with a history entry you can restore.

## What the check finds

The check compares the shape of each stored document with the schema. It reports seven kinds of issue.

| Kind | What it is | Clean-up |
|---|---|---|
| `unknown_field` | A value the schema has no field for | Removes the value |
| `wrong_type` | A value that does not fit the field type | Resets (removes) the value |
| `unknown_member` | A list item of a type the list does not allow | Removes the item |
| `missing_key` | A list item without `_key`, or sharing one | Assigns a new key |
| `invalid_option` | A value outside the field's options | Resets the value, or removes the item |
| `unknown_type` | A document of a type the schema no longer has | None |
| `missing_reference` | A reference to a document or asset that does not exist | Removes the reference, only when named |

Some details:

- `unknown_field` covers every level: the document, objects, list items, and a language the project no longer has.
- `wrong_type` also covers a malformed date, time, URL, email, colour, location or country code.
- A weak reference to a missing document is reported with severity `info`. A clean-up leaves it alone.
- Content rules are not part of the check. A missing required field or a text that is too long is [validation](../reference/validation-codes.md).
- A draft and a published version are two stored versions. The check counts each one.

## In the document editor

A document with stray data shows it under the form.

The document list marks it first. An amber warning mark with a count sits next to the document, like the red count of validation errors. Hover it to read what it counts. Other warnings, such as a long title, do not mark the row.

1. Open the document in **Content**.
2. Scroll to **Unknown fields found**. Each entry shows the path and the stored value.
3. Choose what to do with a value:
   - **Remove** deletes it.
   - **Move to field…** moves it to an empty field that accepts it. The menu lists only fields the value fits.
   - **Remove all** deletes every unknown value. A dialog lists the paths first.

A value that does not fit its field shows **Invalid value** in the field itself, with the stored value and **Reset value**. A value of the wrong type takes the place of the input. The same values are listed under **Invalid values** below the form, where a list item of a removed type has **Remove item**.

Each action is an ordinary edit of the draft. It is saved with the draft, it appears in **History**, and the published version changes when you publish.

**Developer info** in the panel explains where unknown fields come from. Usually a field was removed or renamed, or the document was written with a schema that is not deployed here.

## In the Schema screen

The Schema screen shows the stray data of the whole project.

- A notice under the header counts the affected documents per dataset, and names documents of types the schema no longer has.
- The list of types shows a count next to each affected type.
- Each document type has a **Data check** tab in the type builder.

To clean up a type:

1. Open **Schema**, select the type and choose **Data check**.
2. Pick the dataset when the project has more than one.
3. Read the counts per kind and open a document in **Affected documents** to see its issues and stored values.
4. Choose **Clean up…** next to a kind, or **Clean up all…** for every kind at once.
5. Read the dry run. It lists the stored versions that would change and the ones that would be skipped, with the reason.
6. Choose which stored versions to change: drafts and published versions, drafts only, or published versions only.
7. Run the clean-up.

**Clean up all…** leaves missing references alone. Remove those with their own **Clean up…**.

A clean-up never makes a published version worse. A version that was already invalid, for example after a field became required, is still cleaned, and its other errors stay. Cleaning one kind at a time works too.

## Before you save a schema change

The review before a save counts what the change leaves behind.

- **Studio:** **Review and save** in the type builder and **Review & save** in the JSON editor show how many stored documents will hold data the new schema does not describe, per kind and type.
- **Command line:** `schema diff` and `schema deploy` print a warning with the count per kind.

  ```bash
  npx separe schema diff
  ```

  The warning:

  ```text
  → ! This change leaves data the schema does not describe in stored documents
      (unknown_field 5); 4 stored document version(s) hold such data afterwards.
  ```

- **API and agents:** a dry run of a schema save returns the same numbers in `dataIntegrity`.

  ```http
  PUT /v1/projects/:projectId/schema/types/post?dryRun=true
  ```

  The answer:

  ```text
  → {
      "saved": false,
      "changes": [...],
      "dataIntegrity": {
        "documents": 4,
        "issues": 9,
        "kinds": { "unknown_field": 5, "wrong_type": 2, "unknown_member": 1, "invalid_option": 1 },
        "types": { "post": { "documents": 4, "issues": 9, "kinds": { ... } } },
        "added": { "documents": 4, "issues": 9 },
        "addedKinds": { ... },
        "hint": "Nothing is removed by a schema change. ..."
      }
    }
  ```

In `dataIntegrity`:

- **`documents`**, **`issues`**, **`kinds`**, **`types`**: the affected types under the new schema, all datasets, drafts and published versions.
- **`added`**, **`addedKinds`**: what this change adds to what the current schema already reports.

To keep a field's values under a new name, rename the field instead of removing and adding it. The type builder's **Rename** and the MCP tool `rename_field` move the values.

## From the command line

The check and the clean-up are API routes. Call them with [`separe api`](../reference/cli/content.md#api).

Check a dataset:

```bash
npx separe api GET '/p/{project}/v1/data/integrity/production'

# One type, two kinds
npx separe api GET '/p/{project}/v1/data/integrity/production' \
  --query type=post --query kinds=unknown_field,wrong_type
```

The check never writes.

Clean up a type, dry run first:

```bash
# Dry run
npx separe api POST '/p/{project}/v1/data/integrity/production/clean' \
  --data '{"type": "post", "kinds": ["unknown_field"], "dryRun": true}'

# Write
npx separe api POST '/p/{project}/v1/data/integrity/production/clean' \
  --data '{"type": "post", "kinds": ["unknown_field"]}'

# Two documents, drafts only
npx separe api POST '/p/{project}/v1/data/integrity/production/clean' \
  --data '{"ids": ["post-1", "post-2"], "kinds": ["wrong_type"], "versions": "drafts"}'
```

A clean-up without `dryRun` writes at once. The body and the report are in the [HTTP API reference](../reference/http-api/documents.md#data-integrity).

## For agents

Two MCP tools cover the same ground.

- **`check_data_integrity`** reads. Without `id` it returns the report of a dataset or a type. With `id` it returns both stored versions of one document with the stored values. With `documents` it checks JSON you are about to write.
- **`clean_up_document_data`** writes. It takes `ids` or `type`, and `kinds`. Run it with `dryRun: true` first.

A typical run:

```text
check_data_integrity { "type": "post" }
clean_up_document_data { "type": "post", "kinds": ["unknown_field"], "dryRun": true }
clean_up_document_data { "type": "post", "kinds": ["unknown_field"] }
```

For one document, `paths` resolves single issues and `move` moves an unknown value to a field:

```text
clean_up_document_data {
  "ids": ["post-1"],
  "move": [{ "from": "subtitle", "to": "tagline" }],
  "dryRun": true
}
```

Each issue carries a `keyedPath` and a `hint`. The `keyedPath` works in `paths` here and in the `unset` of a patch. A clean-up by type handles 200 stored versions per call. Repeat it with `cursor` set to the answer's `next` while `remaining` is above 0.

Under the agent policy, a clean-up that can change published versions counts as publishing. With **Ask before publishing** it waits for a person, unless you pass `versions: "drafts"`.

## Over HTTP

Read the report of one type:

```http
GET /p/:projectId/v1/data/integrity/:dataset?type=post
```

Clean it, with a dry run first:

```http
POST /p/:projectId/v1/data/integrity/:dataset/clean
Content-Type: application/json

{ "type": "post", "kinds": ["unknown_field", "wrong_type"], "dryRun": true }
```

Send the same body without `dryRun` to write. Every route (one document, documents as given, the project's counts) with its parameters and answers: [HTTP API: Data integrity](../reference/http-api/documents.md#data-integrity).

## How a clean-up writes

- **Each stored version is patched as it is.** A draft stays a draft. A published version stays published, and the website sees the change at once. No draft is created or published.
- **Through the normal write pipeline.** Each stored version is one transaction: validation, a history entry, webhooks, live events and the activity log. A published version fires the `published` webhook event.
- **History keeps the values.** The revision has the kind `cleanup`. It is never merged with the edit before it, so the version that still holds the removed values can be restored.
- **A published version must not get worse.** The clean-up may not add an error at a path that had none. Errors the version already had stay, and one error may replace another at the same path (a reset wrong-type value of a required field becomes "required").
- **A version that would get worse is skipped** and listed with the reason, for example when removing the only item of a required list. Clean its draft, fix what validation reports and publish.
- **Idempotent.** A second run changes nothing and lists nothing.
- **Guarded.** A version that someone edits while the clean-up runs is skipped. Run the clean-up again.
- **Documents of a removed type are never touched.** Add the type back, or delete the documents.

## Permissions

| Action | Permission |
|---|---|
| Check | `content:read` on the dataset |
| Clean drafts | `content:write` |
| Clean published versions | `content:write` and `content:publish` |
| Project-wide counts | `schema:write` |

- The check answers through the caller's own view. A role or token with a type scope sees its types only. Private types and private documents stay hidden without the grant.
- A type outside the caller's scope answers `404`, like a type that does not exist.
- A caller that does not see every document gets no reference checks, and cannot clean up `missing_reference`. A hidden document must not look like a missing one.
- Without `content:publish`, published versions are skipped with the reason code `forbidden`.
- A type outside a token's write scope is skipped with the reason code `type_not_allowed`.
- Anonymous requests get `401`. A dry run needs `content:write` too.

## Health and doctor

The check `data_integrity` counts stray data across all projects. It is read-only.

```bash
npx separe-server doctor --only data_integrity
```

- **Server admin › Health** shows the same check, with a link to the Schema screen of each affected project.
- Agents read it with `get_instance_status { part: "health" }`.
- It warns when a project holds issues of severity error or warning. It never fails: stray data does not break the server.
- From the command line it is skipped while the database has pending migrations.

## What it does not do

- **No automatic clean-up.** Not on a schema save, not on a deploy.
- **No conversion of values.** A value of the wrong type is reset, not converted. Convert values with a patch or a migration script before you clean up.
- **No clean-up of removed types.** Delete those documents with the usual tools, or add the type back.
- **No check of marks in rich text.** Decorators are an open set, so a mark without a definition cannot be told from a custom decorator.
