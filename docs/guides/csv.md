---
updated: 2026-12-08
---

# CSV import and export

Move content between Separe and spreadsheets. Export what a list or a view shows as a CSV file, edit it in Excel, Numbers or Google Sheets, and import it back. An import creates documents, or updates the ones that already exist.

In the Studio: [Work with lists, filters and views](../manual/lists-and-filters.md).

Everything here runs with your permissions. You only export what you can read, and you only import into types you can write.

## Export a view or a type

In the Studio:

- **A database view** of a [Notion-style type](notion-style-pages/database-views.md#database-views): open the view's menu (the `⋯` next to its tab) and choose **Export CSV**. The file has exactly what the view shows: its filters, sort and columns, every page of them, also the changes you have not saved.
- **Any type**: open its list in **Content**, then the list menu (`⋯`), **Export CSV**. The file has every top-level field of every document.

What the file looks like:

- The first columns are `_id` and the title. The header row has field names, so an import maps the file back by itself.
- References and people are ids. Lists are joined with `; `. Localized fields are in the project's default language.
- Text a spreadsheet would run as a formula (it starts with `=`, `+`, `-` or `@`) gets a leading `'`. The import removes it again.
- One file holds up to 50,000 rows.
- Private documents you cannot read are never in it, and every export is recorded in the [activity log](activity.md).

Agents use the MCP tool `export_csv`. Over HTTP:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/datasets/production/views/default.contact.table/export" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "allFields": true }' \
  -o contacts.csv
```

## Import a CSV file

1. Open the type's list menu (`⋯`) or a database view's menu, and choose **Import CSV…**.
2. Drop the file, or choose it. Commas, semicolons and tabs all work; the first row names the columns.
3. Check the mapping. Columns match fields by name or title. Change a column's field, or skip it.
4. Under **Rows that exist**, choose how to treat rows whose document is already there (see below).
5. For each reference column, choose how its cells name the other document: by id, or by one of its fields.
6. Read the check: how many rows are new, how many update a document, and every row with an error.
7. Choose **Import**. Rows with errors stop the import, unless you tick **Skip the rows with errors**.

How cells become values:

- Numbers: `1.5` or `1,5`.
- Yes or no: `yes`, `no`, `true`, `false`, `1`, `0`.
- Dates: `2026-11-24`. Dates with a time: ISO 8601, such as `2026-11-24T09:30:00Z`.
- Lists: values separated by `;`.
- Localized fields: the project's default language. Name a column `title.de` or `title (de)` for another language.
- Empty cells are left out. An update keeps the stored value.

The documents are created as drafts. Tick **Publish the imported documents** to publish them in the same step; that needs the right to publish.

## Update rows that exist (upsert)

To update documents instead of creating copies, the type needs a field that identifies a document, such as an email or a product code. Mark it unique in the schema:

```ts
defineField({ name: 'email', type: 'email', validation: { unique: true } })
```

Slugs are unique without it. Deploy the schema, or add the rule in **Schema** when the schema is edited live:

```bash
npx separe schema deploy
```

Then choose **Update the document with the same email** under **Rows that exist**. A row whose email is new creates a document; a row whose email exists sets its cells on that document's draft. Two stored documents with the same value cannot be matched: remove the duplicate first.

A match is a document the unique rule would call a duplicate: the same language (`_lang`), a shared site (`_sites`) and never a template. Values compare as they are stored, and cells lose their surrounding spaces before they are compared.

The same works without a file:

- Over HTTP ([reference](../reference/http-api/documents.md#upsert-and-csv-import)):

  ```http
  POST /p/:projectId/v1/data/upsert/:dataset
  ```

- For agents: the MCP tool `upsert_documents`, with `documents` (JSON) or `csv` (CSV text). Run it with `dryRun: true` first.
- In [automations](automations.md): the step `content.upsert` keeps one contact per email address when forms arrive.

## References by a unique field

A CSV from another system rarely has Separe's ids. Name the referenced document by one of its own fields instead. For contacts with a `company` reference and companies with a unique `domain`:

```csv
name,email,company
Ada Lovelace,ada@example.com,example.com
```

In the Studio, choose **Domain** for the company column. Over HTTP or MCP, send:

```json
{ "references": { "company": "domain" } }
```

A cell that matches no company, or more than one, is an error of that row.

## Errors

A check lists errors per row, with the line number in the file:

- A cell that is not a number, a date or a yes or no.
- A reference that matches no document you can read, or several.
- Validation of the type: a required field left empty, a value already used by another document.

Fix the file and choose it again, or skip those rows. Nothing is written until you import, and an import is one transaction: all rows, or none.
