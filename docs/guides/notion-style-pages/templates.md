---
updated: 2026-12-08
---

# Notion-style pages: templates

Start pages from templates: the templates dialog, placeholders, default templates, repeating templates, and templates over HTTP and for agents. Templates work for every document type, not only Notion-style ones.

The type option, its fields and the other pages of this guide are on [Notion-style pages](../notion-style-pages.md).

## Templates

A template is a page that new pages start from: meeting notes, a project brief, a weekly report. It holds properties, text and, in a page tree, child pages. A new page from it is a copy, with dates, people and the parent filled in.

A template is an ordinary document of its type with the system field `_template: true`. No schema change is needed:

- **Always private and out of every list.** Websites never see it, and no query, view, page tree or search returns it, also for editors ([Where templates never appear](#where-templates-never-appear)). Writing one starts no automation.
- **For writers only.** Only people and agents with `content:write` on the type list, read and use templates. A token with `content:read` alone gets `403`.
- **It stays a template.** `_template` is set when the document is created and never changes. A page becomes a template only as a copy (**Save as template**), and a template becomes a page only as a copy (**New from template**).

Every document type can have templates, except singletons (per-site ones too), form submission types, taxonomies and the built-in types (media, notes and notebooks) (`422 templates_not_supported`).

### New from a template

**New ▾** is a split button wherever pages of a type are created:

- the page sidebar's **New page**;
- **New** above a database;
- **New** in the desk's document list of a type;
- **⌘K**: **New Handbook page** uses the type's default template, and each template has a row of its own (**New Handbook page: Meeting notes**).

The button creates a page from the default template, or a blank page when there is none. The arrow opens the menu:

- **Blank page**: an empty page.
- **Templates**: each with its icon, name and description. Point at one (or move to it with the arrow keys) to see a preview next to the menu: the properties it sets, the start of its text and its child pages. Pick it to create the page and open it.
- **New template**: a blank template of the type, opened in the editor.
- **Templates…**: the [Templates dialog](#the-templates-dialog).

A page made from a template of a page tree lands at the top level, or under the page it was made from. Its child pages come along, in their order.

The keyboard: the arrow is a menu button. `Enter` or `↓` opens it, `↑` `↓` move, `Enter` picks, `Esc` closes. At phone width the menu has no preview; the Templates dialog shows one.

### Save a page as a template

1. Open the page.
2. Open the document menu (the **⋯** button next to **Publish**) and choose **Save as template…**.
3. Give it a name and, if you like, a one-sentence description for the New menu.
4. In a page tree, leave **Include child pages** on to copy every page below it.
5. Choose **Save template**.

The page itself does not change. The copy is a draft marked as a template. Then replace the values that should fill in later with [placeholders](#placeholders).

### The templates dialog

**New ▾** › **Templates…** lists the templates of the type with a full preview. For the selected template:

- **Use template** (or `Enter`, or a double click): a new page from it.
- **Edit**: open it in the editor, like any page.
- **Make default** / **Remove default**: the [type's default](#default-templates).
- **Use in this view**: the open view's own template (opened from a database or a desk list). Save the view to keep it.
- **Duplicate**: a copy of a template that has no child pages. The copy is a template too.
- **Delete…**: asks first. The template goes to the Trash with its child pages. Pages made from it stay as they are.

**New template** at the bottom starts a blank one. The list is a listbox: `↑` `↓`, `Home` and `End` move, `Enter` uses the selected template. With more than six templates a search box filters them. At phone width the preview sits under the list.

### Edit a template

A template opens in the editor like any page, with **Template** next to its title and a bar above the fields:

- **Use template**: a new page from it.
- **Make default** / **Remove default**.
- **All templates**: the Templates dialog.

In a template, each date, date-time, person and reference input has a **{ }** button: **Fill in on use**. It puts a placeholder in the value. A value that holds a placeholder shows as a chip, such as **Today + 7 days** or **You**, with **×** to clear it.

A template's child pages are templates too. Its **Child pages** list shows them, and **Add child page** adds another one. A page cannot sit under a template, and a template's page cannot sit under a page (`422 template_parent`).

Publishing a template is allowed and changes nothing for readers: it stays private. New pages copy what the editor shows, the draft when there is one.

### Placeholders

Values in a template that fill in when a page is made from it:

- **`"@me"`**: in a `user` field (one or several). The person who creates the page. A project token, or an automation, is nobody: the value stays empty.
- **`"@today"`**, **`"@today+7d"`**, **`"@today-1d"`**: in a `date` or `datetime` field. That day, in the project's time zone (`settings.timeZone`, UTC without one). A `datetime` gets the start of that day.
- **`"@now"`**: in a `date` or `datetime` field. The moment the page is created (a `date` gets today).
- **`"$parent"`**: in a reference and a list of references, as `{ "_type": "reference", "_ref": "$parent" }`. The page the new page is created under. For a type without a tree, it is the page it is created from (`parent` of the request). Without one the reference is removed.

A placeholder with nothing to resolve to leaves the value empty. Text never holds placeholders: `"@today"` in a title or in the body stays as it is.

A template validates with sample values for its placeholders, so `"@today"` in a date field is not an error. Slugs are unique among templates and among pages separately: a template never blocks a page's slug. A new page from a template gets its slugs again from its own title.

There are no text placeholders such as `{{title}}`. Whoever creates the page sets its title and other values at once: the Studio opens the new page to rename it, and the API, `create_document` and the automation step take `attributes`.

### Default templates

- **Per type**: one template per type and dataset is the default. **New** and **New page** start from it; **Blank page** in the menu still makes an empty page. Set it with **Make default** in the Templates dialog or the template's bar. It is a setting of the type in the dataset, kept next to its saved views: nothing in the schema changes.
- **Per view**: a saved view can name its own template, `template` in the view. The view's **New** uses it instead of the type's default. Choose it in the Templates dialog with **Use in this view**, then save the view.

A default that is deleted, or stops being a template, is ignored.

### Repeat a template

An [automation](../automations.md) with a `schedule` trigger and the step `content.from_template` makes a page from a template on a schedule, such as weekly meeting notes every Monday:

```json
{
  "id": "weekly-editorial-notes",
  "title": "Weekly editorial notes",
  "trigger": { "type": "schedule", "cron": "30 8 * * 1", "timezone": "Europe/Bratislava" },
  "steps": [{
    "id": "notes",
    "type": "content.from_template",
    "with": {
      "template": "handbook-template-meeting-notes",
      "parent": "handbook-meeting-notes",
      "attributes": { "title": "Weekly editorial" }
    }
  }]
}
```

- `template`: the template's id. `parent`: the page it goes under. `attributes`: values set on the new page. `publish: true` also publishes it.
- `"@me"` stays empty: an automation is nobody.
- The new page's id is stable per run step, so a retry does not make a second page.
- A dry run creates nothing and shows the page it would make.

See [Automations reference: content.from_template](../../reference/automations.md#contentfrom_template).

### Where templates never appear

- Queries, views, page trees, desk lists, counts and search, for everyone. Templates are not indexed.
- The website: the public API, sitemaps, `llms.txt`, feeds, share images, webhooks without private data and the CDN.
- The calendar and the calendar feeds, for everyone.
- The live stream: only people and agents who may list templates hear of a change to one, and never with the document or routes tags a website revalidates on.
- History and release lookups for read tokens.
- Release versions: a version is a template exactly when its document is.
- Page moves: moving a page renumbers pages only, and a template's pages move among templates.

### Templates over HTTP

List the demo handbook's templates:

```bash
curl -s "$SEPARE/v1/projects/$PROJECT/datasets/production/templates?type=handbook" \
  -H "Authorization: Bearer $TOKEN"
```

Make a project brief under the page *Meeting notes*, as a dry run first:

```bash
curl -s -X POST \
  "$SEPARE/v1/projects/$PROJECT/datasets/production/templates/handbook-template-project-brief/use" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
        "parent": "handbook-meeting-notes",
        "attributes": { "title": "Spring campaign" },
        "dryRun": true
      }'
```

The bodies, answers and errors: [HTTP API: Templates](../../reference/http-api/datasets.md#templates).

### Templates for agents

- **`list_templates`** `{ type?, dataset? }`: the templates with their previews and placeholders, and each type's default.
- **`create_document`** `{ type, template, parent?, attributes? }`: a new draft from a template. `template: "default"` uses the type's default (a plain create when it has none).
- **`create_template`** `{ pageId, title?, description?, children?, id?, dryRun? }`: save a copy of a page as a template.
- **`upsert_view`** takes `template`: a view's own template.
- **The type's default** has no tool of its own. Use `call_api`, with `dryRun: true` first. `"template": null` removes the default:

  ```json
  {
    "name": "call_api",
    "arguments": {
      "method": "PUT",
      "path": "/v1/projects/<project>/datasets/production/types/handbook/default-template",
      "body": { "template": "handbook-template-page" },
      "dryRun": true
    }
  }
  ```

Edit a template with `edit_document` and delete it with `delete_document`. Queries never return templates: `list_templates` lists them, `get_document` reads one. See [MCP tools](../../reference/mcp-tools/content.md#templates).
