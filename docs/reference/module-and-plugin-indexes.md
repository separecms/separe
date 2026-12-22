---
updated: 2026-12-22
---

# Module and plugin indexes

Two JSON files describe every [module](../self-hosting/modules.md) and every first-party [plugin](../extending/plugins.md) of a Separe release, with their changelogs. A website builds its module and plugin pages from them, and a plugin registry can serve the same shape.

**On this page**

- [Where the files are](#where-the-files-are)
- [modules.json](#modulesjson)
- [plugins.json](#pluginsjson)
- [Module changelogs](#module-changelogs)
- [Generate them yourself](#generate-them-yourself)

## Where the files are

Both files are in the repository, next to the release notes:

- `docs/releases/modules.json`: the modules.
- `docs/releases/plugins.json`: the plugins in `plugins/`.

The release writes both files. At a release tag they describe that release. Between releases they still describe the last one, so read them at a tag.

Both files share these top-level fields:

- **`format`**: `1`. A change that removes or renames a field raises it.
- **`kind`**: `"modules"` or `"plugins"`.
- **`version`**, **`date`**: the Separe release the file describes, and its date.

Links inside Markdown text are relative to the repository root, as in `CHANGELOG.md`.

## modules.json

```json
{
  "format": 1,
  "kind": "modules",
  "version": "0.204.0",
  "date": "2026-12-17",
  "categories": [{ "id": "collaboration", "title": "Collaboration", "description": "Talking about content and the project with the team" }],
  "modules": [
    {
      "name": "notes",
      "title": "Notes",
      "summary": "Private team notes in notebooks, linked to documents",
      "description": "…",
      "whenOff": "…",
      "offSummary": "…",
      "category": "collaboration",
      "requires": [],
      "defaultOn": false,
      "instanceOnly": false,
      "manage": null,
      "docs": { "page": "guides/notes", "path": "docs/guides/notes.md", "url": "https://separe.dev/docs/guides/notes" },
      "changelog": [
        {
          "version": "0.204.0",
          "date": "2026-12-17",
          "notes": "docs/releases/0.204.0.md",
          "entries": [{ "kind": "Added", "text": "Note reminders: …" }]
        }
      ]
    }
  ]
}
```

**`categories`**: the groups of the Modules list, in the order the Studio shows them.

Each entry of **`modules`** (11 modules; [Not modules](../self-hosting/modules.md#not-modules) lists the areas that are core or set on their own page):

- **`name`**: the module's switch name, as in `PATCH /v1/instance/modules`.
- **`title`**, **`summary`**, **`description`**: the name, one line for lists, and the full text.
- **`whenOff`**, **`offSummary`**: what keeps working and what stops while the module is off, in full and in one or two sentences.
- **`category`**: one of the `categories` ids.
- **`requires`**: modules it needs to do anything. It can be turned on alone, but stays idle without them.
- **`defaultOn`**: on until an admin turns it off.
- **`instanceOnly`**, **`manage`**: kept in format 1 for readers of earlier files. Every module has all three levels and its switch on the Modules list, so they are always `false` and `null`.
- **`docs`**: its guide. `page` is the docs path, `path` the file in the repository, `url` the page on separe.dev.
- **`parts`**: only for a module with parts (`workspace`): each part's `name`, `title`, `summary`, `description`, `whenOff`, `offSummary`, `defaultOn` and `docs`. A part has no entry and no changelog of its own.
- **`changelog`**: the module's entries, newest first ([Module changelogs](#module-changelogs)).

The fields come from `MODULE_INFO` in `src/modules.ts`, the same text as Server admin › Modules & plugins.

## plugins.json

```json
{
  "format": 1,
  "kind": "plugins",
  "version": "0.204.0",
  "date": "2026-12-17",
  "plugins": [
    {
      "name": "seo", "title": "SEO", "description": "Meta fields, …", "version": "3.28.0",
      "icon": "./icon.svg", "iconUrl": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0i…",
      "category": "seo", "author": { "name": "Jan Horecny", "url": "https://github.com/separecms/separe" },
      "license": "AGPL-3.0-only", "keywords": ["seo", "…"], "homepage": null, "docs": null,
      "compatibility": { "separe": ">=0.80.0 <1.0.0", "pluginApi": 2, "node": ">=24" },
      "permissions": [], "permissionPurposes": {},
      "network": { "outbound": false, "hosts": [], "optionHosts": [], "siteHosts": false, "purposes": {} },
      "extensionPoints": ["options", "…"], "provides": { "mcpTools": ["seo_audit", "…"] },
      "tools": [{ "name": "seo_audit", "title": "Audit", "description": null }],
      "llm": null, "test": null, "instanceOnlyOptions": [], "firstParty": true, "settings": [],
      "origin": "builtin", "builtin": true, "defaultEnabled": true, "kinds": ["extension", "widgets"],
      "about": { "summary": "…", "results": ["The SEO tab and score in the editor", "…"], "guide": "guides/seo" },
      "guide": { "page": "guides/seo", "path": "docs/guides/seo.md", "url": "https://separe.dev/docs/guides/seo" },
      "source": "plugins/seo", "readme": true,
      "changelog": [{ "version": "3.28.0", "date": "2026-12-15", "markdown": "### Changed\n- …" }]
    }
  ]
}
```

Each plugin has the fields of its entry in the [plugin catalog](plugin-catalog.md#catalog-fields) that its manifest gives, without the server's state (status, install, instance and projects). Read that page for `permissions`, `network`, `tools`, `llm`, `test`, `settings` and `kinds`.

Fields only the index has:

- **`origin`**: `builtin` (loads with the server) or `bundled` (ships with the server; an instance admin installs it in Server admin › Modules & plugins).
- **`defaultEnabled`**: on in every project until turned off. `false` keeps it off until a project turns it on.
- **`permissionPurposes`**: the manifest's `permissions` when it names what each permission is for (`{ "refresh the data": "content:write" }`), else `{}`.
- **`provides`**: the manifest's `provides`, as written.
- **`about`**: the manifest's `about`: `summary`, `results` (what it adds), `project` (what a project sets) and `guide`.
- **`guide`**: `about.guide` as `{ page, path, url }`, like a module's `docs`.
- **`source`**: the plugin's folder in the repository.
- **`readme`**: the plugin ships a README.
- **`changelog`**: the released versions of its `CHANGELOG.md`, newest first: `{ version, date, markdown }`, the same entries as `GET /v1/plugins/:name/changelog`.

## Module changelogs

A module ships with the server and has no version of its own. Its changelog is the Separe changelog entries that are about it.

A changelog fragment in `changes/` names its modules on a line of its own, before or after the `Summary:` block:

```markdown
Module: workspace

Summary:
- Added: **Note reminders.** A note reminds its followers on a date.

### Added
- …
```

At release, the summary bullets of every tagged fragment become an entry of each module it names. An entry is `{ version, date, notes, entries }`. `notes` is the release's detailed notes page, and `entries` are the bullets as `{ kind, text }`, with the same kinds and links as `CHANGELOG.md`. The release keeps the entries of earlier releases, newest first. The rules for the tag are in [CONTRIBUTING § Changelog](../../CONTRIBUTING.md#module-tags).

## Generate them yourself

To see the indexes of a checkout between releases, write them to a folder:

```bash
node scripts/modules-index.mjs --out /tmp/separe-indexes
```

Without `--out`, the script rewrites both files in `docs/releases/`. The module changelogs come from the committed `docs/releases/modules.json`, because the fragments are deleted at release.
