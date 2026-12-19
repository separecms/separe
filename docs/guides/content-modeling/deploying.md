---
updated: 2026-12-19
---

# Content modeling: deploying and evolving a schema

Lock a type, change a schema without breaking content, deploy it from code with its config file and CI, and hand it between code and the Studio.

Where the schema lives, the design principles and the other parts of a model are on [Content modeling](../content-modeling.md). Every option of every field type is in the [schema reference](../../reference/schema.md).

**On this page**

- [Locked types](#locked-types)
- [Evolving a schema](#evolving-a-schema)
- [Deploying the schema](#deploying-the-schema)
- [Owner: code or live](#owner-code-or-live)

## Locked types

Lock a document type when its documents are finished and must stay as they are: published policies, the archive of a past event, signed terms. Every write to a locked type's documents is refused, for everyone:

- people in the Studio, admins and instance admins included;
- API tokens, MCP agents and the AI assistant;
- automations, plugins, releases, scheduled publishes, imports and bulk actions.

Reads keep working: the website, GROQ, the delivery API, search and feeds. Comments and discussions on the documents keep working too.

This is the **Type locks** module. It is on by default ([Modules](../../self-hosting/modules.md)).

### Lock a type in the schema

Set `options.locked` on the type and deploy:

```ts
export const policy = defineType({
  name: 'policy',
  type: 'document',
  options: { locked: true },
  fields: [/* … */],
})
```

```bash
npx separe schema deploy
```

The demo's `policy` type is locked this way.

- Only document types can be locked, and not form types (close a form with `form.enabled: false` instead).
- Changing the schema is not editing content: the schema owner can still deploy changes to a locked type.
- A change that rewrites stored documents is a content write. Renaming a field of a locked type (`rename_field`) is refused; unlock the type first.

To write documents of a new locked type (a first import, a seed), deploy the type without `options.locked`, write the documents, then deploy it with the lock.

### Lock and unlock in the Studio

A project admin locks or unlocks any document type without a deploy:

- **Schema › the type**: **Lock the type** in the type's **⋯** menu. A locked type shows a notice with **Unlock…**; a lock from code says **Locked in the schema**.
- **The notice on a locked type's documents**: **Unlock…** for 1 hour, 8 hours or 24 hours, or until locked again.

A temporary unlock ends by itself: "Unlocked until 15:00, then locked again". **Lock now** ends it early.

Editors and other members see the padlock and the notice, but no control.

### What people see

- A padlock next to the type in Content and in the Schema list, and in the header of its document list.
- No **New** button for the type, and its rows have no write actions.
- The editor of its documents is read-only: a notice at the top says the type is locked, who locked it, or until when it is unlocked. Fields, **Publish**, **Delete**, **Duplicate** and the other write actions are disabled.

### Over HTTP and MCP

Read the state of every locked type (members who read content):

```http
GET /v1/projects/<project>/type-locks
GET /v1/projects/<project>/type-locks/<type>
```

Lock, unlock, or unlock until a time (project admins). `"dryRun": true` in the body reports the change:

```http
PUT /v1/projects/<project>/type-locks/<type>
Content-Type: application/json

{ "locked": false, "until": "2026-12-01T15:00:00Z", "note": "Fix a typo in section 2" }
```

- `{ "locked": true, "note": "…" }` locks it.
- `{ "locked": false }` unlocks it until an admin locks it again.
- `until` goes only with `locked: false`, must be in the future and at most 30 days ahead.

Return to the schema's `options.locked`:

```http
DELETE /v1/projects/<project>/type-locks/<type>
```

Agents use `set_type_locked` (`type`, `locked`, `until?`, `note?`, `reset?`, `dryRun?`), a project admin's tool. Unlocking needs `confirm: true`. `get_schema` marks locked types, so an agent knows before it writes.

### What a write gets

Every write to a locked type's documents answers `409 document_type_locked`. Dry runs answer the same, so an agent learns about the lock before it tries:

```json
{
  "error": {
    "code": "document_type_locked",
    "details": { "type": "policy", "source": "schema" },
    "hint": "Reads keep working; nothing was written. …"
  }
}
```

- **Scheduled publishes and releases** that reach a locked type fail at their time: the schedule shows **Failed**, the release goes back to active with the error, and the person who scheduled it gets the failure notice. Making a schedule or adding a release version for a locked type is refused at once.
- **Bulk actions** skip the locked type's documents with this code and go on with the others.
- **Imports** of an archive with the type's documents are refused before anything is written. **Promote** into a dataset is refused when it would change them.
- **Restoring a snapshot or a backup** is not refused: it brings the data back as it was. Restoring selected documents is refused like any edit.
- The lock is the project's, in every dataset. Overrides are stored with the project, travel in snapshots and backups, and are not part of a settings file.

Who locked and unlocked a type is in the activity log (`type.locked`, `type.unlocked`).

### When the module is off

With **Type locks** off for a project (or its organization, or the server), nothing is locked:

- Every write passes. The Studio shows no padlock, notice or control.
- `…/type-locks` answers `404 module_disabled`, and `set_type_locked` is hidden.
- `options.locked` stays valid in the schema. A deploy and `get_schema` warn that it has no effect.
- The Studio's locks are kept and come back when the module is on again.
- Turning the module off warns which types it unlocks.

For a whole dataset at once (a content freeze before a launch), [freeze the dataset](../datasets.md#freeze-a-dataset) instead.

## Evolving a schema

Separe classifies every schema change and tells you what it would break before saving. For example, add a required `description` to `category` and run the diff:

```bash
npx separe schema diff
```

```text
Schema diff: /site/separe.config.ts → https://cms.example.com (project a1b2c3d4) (server version 6, owner code)

     CHANGE                PATH
  ~  field_required_added  category.description  BREAKING

Impact:
  TYPE      DOCUMENTS  WOULD FAIL  SAMPLE
  category  2          2           guides, news

1 change(s), 1 breaking, 2 document(s) would fail validation.
Deploying needs --force (documents would fail validation).
```

- **Safe changes** deploy directly: new types and optional fields, relaxed constraints, new list options or reference targets, new titles and descriptions, toggling `localized`.
- **Removed fields** are not breaking. Documents keep their values, shown as `unknown_field`. When stored documents still hold values, the deploy reports a `fields_removed_with_data` warning with the counts. Move the values first (see renaming below), or keep the field. [Data integrity](../data-integrity.md) lists what a change left behind and cleans it up on request.
- **Breaking changes** that would make existing documents invalid stop the deploy with the same report. The CLI exits with code `2`, and HTTP answers `409 schema_breaking_change`. Fix the content first, or deploy with `--force` and fix it afterwards.
- **A breaking change that no existing document fails**, say a new required field on a type without documents, deploys without `--force`. It returns a `breaking_change_saved` warning.
- **After every deploy**, all documents are re-validated in the background. The Studio dashboard and this route list the documents that now fail:

  ```http
  GET /p/<project>/v1/data/issues/<dataset>
  ```

**Renaming a field.**

1. Rename it in code.
2. Move the values. The command moves them in every dataset, drafts too, and takes a snapshot first:

   ```bash
   npx separe-server migration rename-field --type post \
     --from summary --to excerpt --no-schema --dry-run
   ```

   `--no-schema` moves only the values, because the code already has the new name. Run it again without `--dry-run`.

See [Renaming a field](../../self-hosting/backups-and-migration.md#10-renaming-a-field).

**Changing content in bulk.** Write a migration with `defineMigration` from `separe/migrate`, and run it on the server:

```bash
npx separe-server migration run migration.js --dry-run
```

See [Migrations as code](../../self-hosting/backups-and-migration.md#9-migrations-as-code).

## Deploying the schema

### The config file

`separe.config.ts` sits at the root of the site.

- `.ts`, `.mts`, `.mjs`, `.js` and `.json` are accepted, in that order.
- Node runs it without a build step, so relative imports keep their extension (`./schema/post.ts`).
- The config may also export a function (sync or async) that returns it.

```ts
// separe.config.ts
import { defineConfig } from 'separe/schema'
import { defineStructure } from 'separe/structure'
import { author, post } from './schema/index.ts'
import { contact } from './schema/forms.ts'
import dashboard from './separe.dashboard.ts'

export default defineConfig({
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: 'production',
  api: { url: process.env.SEPARE_URL!, tokenEnv: 'SEPARE_SCHEMA_TOKEN' }, // tokenEnv defaults to SEPARE_TOKEN
  schema: [author, post, contact],
  structure: defineStructure((S) => S.list().title('Content').items([
    S.documentTypeListItem('post'),
    S.documentTypeListItem('author'),
  ])),          // optional: the Studio's Structure
  dashboard,    // optional: the project dashboard, defineDashboard() from separe/dashboard
  plugins: [],  // optional: plugins this site expects
})
```

- **`projectId`, `dataset`**: The target project and its default dataset.
- **`api.url`**: The server. `--url` overrides it. `SEPARE_URL` is used only when `api.url` is not set.
- **`api.tokenEnv`**: The environment variable that holds the deploy token (default `SEPARE_TOKEN`). The token needs `schema:write`, the **Developer** role.
- **`schema`**: The content model: an array of types, `{ types }` or `defineSchema(...)`.
- **`structure`**: The Studio's [Structure](../structure.md): `defineStructure(...)`, a builder function or plain JSON.
- **`dashboard`**: The project dashboard: `defineDashboard(...)` from `separe/dashboard`, or `null` for the default one ([Define the dashboard in code](../dashboards.md#define-the-dashboard-in-code)).
- **`plugins`**: On a server, the instance plugins. In a site, the plugins `separe deploy` compares with the server ([Plugins](../../extending/plugins.md)).

The helpers come from `separe/schema`. They return their argument unchanged and give you autocompletion. They also catch mistakes when the config loads, such as a field without `type`, a duplicate type name or a validation function:

- **`defineType(type)`**: A `document` or `object` type, with `fields` defaulting to `[]`.
- **`defineField(field)`**: A field. Needs `name` and `type`.
- **`defineArrayMember(member)`**: A member of an array's `of`. For inline objects, `name` becomes the item `_type`.
- **`defineSchema(types | { types })`**: `{ types }`. Rejects duplicate names.
- **`defineForm(form)`**: A private type for one website form ([Forms](../forms.md)).
- **`defineStructure(builder)`**: The Studio's Structure, from `separe/structure` ([Structure](../structure.md)).
- **`defineConfig(config)`**: The config.

Validation rules are [rule objects](../../reference/schema/fields.md#validation-rules):

- constraints: `required`, `min`, `max`, `regex`, …
- GROQ-lite expressions: `{ expr, message }`
- plugin validators: `{ plugin: 'reading-time.length', options: { max: 2000 } }`

The full typings are in `sdk/schema.d.ts`.

### diff and deploy

```bash
npx separe schema diff              # the changes and their impact; nothing is saved
npx separe schema deploy            # dry run first, then apply
npx separe schema deploy --dry-run  # print the plan only
npx separe schema deploy --force    # apply even when existing documents would fail validation
```

- The diff runs on the server as a dry run, so **impact** counts the real documents that would fail.
- `deploy` follows the same rule as the API (`POST /v1/projects/:pid/schema/deploy`). A breaking change that would make existing documents fail stops with exit code `2`, unless you pass `--force`. Any other change deploys.

`separe deploy` deploys the schema together with the rest of the repository: the settings file, the automations and the dictionary ([Project settings as code](../settings-as-code.md)). It checks every part before it saves one:

```bash
npx separe deploy --dry-run   # every part; nothing is saved
npx separe deploy
```

[Evolving a schema](#evolving-a-schema) explains the change classes. The full list is in [Schema changes and impact](../../reference/schema/checks-and-changes.md#schema-changes-and-impact).

### The Structure deploys with it

`schema deploy` sends the config's `structure` with the schema, with the same token.

- Without a `structure` key, it resets the project to the default Structure: singletons first, then one list per document type.
- `--structure structure.ts` deploys a Structure from another file.
- `--skip-structure` leaves the stored one alone.
- An invalid Structure fails the command with exit code `1` after the schema is deployed, listing the paths.

How to write one: [Structure](../structure.md).

### The dashboard deploys with it

With a `dashboard` key, `schema deploy` sends the project dashboard too, and the diff lists its added, removed, changed and moved sections and widgets.

- Without a `dashboard` key, the dashboard is left alone.
- `--skip-dashboard` leaves it alone too.
- An invalid dashboard fails the command with exit code `1` after the schema is deployed, naming the widget's path.
- A deployed dashboard is managed in code: the Studio shows it read-only. A dashboard an admin arranges in the Studio stops the deploy with exit code `2` until you pass `--takeover`.

How to write one: [Dashboards › Define the dashboard in code](../dashboards.md#define-the-dashboard-in-code).

### Start from an existing schema

```bash
npx separe schema pull --out schema.ts     # defineType / defineField / defineForm code
npx separe schema pull --out schema.json   # plain JSON

# JSON Schema 2020-12 of the documents
npx separe schema pull --format json-schema --out documents.schema.json

# the stored Structure as JSON
npx separe schema pull --format structure --out structure.json

# the project dashboard as a defineDashboard module
npx separe schema pull --format dashboard --out separe.dashboard.ts
```

Import the pulled module as `schema` in `separe.config.ts`. `schema diff` then reports no changes, because the diff compares values, not key order.

Types contributed by plugins are never pulled. The Studio's **Schema › Code** tab shows the same module.

### Types for your code

```bash
npx separe typegen --out separe.types.ts

# also type defineQuery() results
npx separe typegen --out separe.types.ts --queries 'app/**/*.{ts,tsx}'
```

Typegen asks the server for the types of the deployed schema, so run it after `separe schema deploy`. Where `@separecms/server` is installed, it reads the local `separe.config.ts` instead, with no running server and no token, like `sanity typegen`. `--queries` types the results of `defineQuery()` queries ([TypeScript types](../typescript.md)).

### Targets and flags

Every `schema` command takes the same target flags. The order of precedence ([CLI: target order](../../reference/cli.md#target-order)):

1. flags;
2. the config;
3. `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN`, also read from `.env.local` and `.env`;
4. a stored `separe login`.

The flags:

- **`--config <file>`**: the config file. Default: `separe.config.*` in the current directory.
- **`--url <url>`, `--project <id>`, `--token <token>`**: a remote server.
- **`--schema <file>`**: use this schema instead of `config.schema`. A `.json` file, or a module whose default export is a schema.
- **`--json`**: machine-readable output:

  ```text
  { version, saved, changes, breaking, impact, forceRequired, warnings, owner, structure?, dashboard? }
  ```

- **`--exit-code`**: `diff` only. Exit `1` when there are changes.
- **`--force`, `--dry-run`, `--takeover`**: `deploy` only. `--takeover` replaces a live schema or dashboard and makes the code the owner.
- **`--structure <file>`, `--skip-structure`**: `diff` and `deploy`. Use this Structure, or leave the stored one alone.
- **`--skip-dashboard`**: `diff` and `deploy`. Leave the project dashboard alone.
- **`--out <file>`, `--format ts|json|json-schema|structure|dashboard`**: `pull` only.
- **`--dashboard`**: `owner` only. Show or change who owns the project dashboard instead of the schema.

Exit codes:

- **`0`**: success, or no changes.
- **`1`**: an error (invalid schema, Structure or dashboard, network or auth failure), or `diff --exit-code` found changes.
- **`2`**: `deploy` refused. Documents would fail validation without `--force`, or the schema or dashboard is edited live without `--takeover`.

A config that cannot be loaded (a missing package, a syntax error) prints the error with a hint and exits `1` ([CLI reference](../../reference/cli/content.md#schema)).

### CI

Check the schema on every pull request and deploy it from the main branch. Put a token with the **Developer** role in the CI secrets:

```yaml
# .github/workflows/schema.yml
name: schema
on:
  pull_request:
  push:
    branches: [main]
jobs:
  schema:
    runs-on: ubuntu-latest
    env:
      SEPARE_SCHEMA_TOKEN: ${{ secrets.SEPARE_SCHEMA_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx separe schema diff
      - if: github.ref == 'refs/heads/main'
        run: npx separe schema deploy   # exit 2 when documents would fail validation or the schema is edited live
```

### A working example

`examples/next-site` in the Separe repository keeps the demo project's whole model as code:

- `separe.schema.ts`: site settings, authors, a topic taxonomy, translated posts, a page builder, redirects and a field showcase;
- forms in `lib/forms.ts`;
- scripts that load `.env.local`:

  ```bash
  npm run schema:diff
  npm run schema:deploy
  ```

Against a fresh demo project (`npm run demo`), the diff reports no changes. `npm test` checks that it stays that way.

## Owner: code or live

Every project has one schema owner (`settings.schemaOwner`):

- **`code`**: the repository changes the schema and the Structure, through `separe schema deploy`. Live writes are refused with `409 schema_managed_in_code`.
- **`live`**: the Studio, MCP and the HTTP schema routes change them. `separe schema deploy` is refused with `409 schema_managed_live`, unless you pass `--takeover`.

**A new project starts `live`.** Projects created in the Studio, with `POST /v1/projects`, the MCP tool `create_project` or `separe-server init` are editable in the Studio right away. A website that keeps its schema in code deploys it:

- **The first deploy takes the project over.** While nothing was modeled live yet (no schema version, no Structure), `separe schema deploy` needs no `--takeover`: the deploy saves the schema and sets the owner to `code`. Its result says `firstDeploy: true`.
- **After live changes**, a deploy is refused as above, so live work is never replaced by accident.
- The demo project starts as `code`.

"Live writes" are every schema change that does not come from a deploy:

- the Studio;
- `PUT` and `PATCH /v1/projects/:pid/schema`, and `PUT` / `DELETE /v1/projects/:pid/schema/types/:name`;
- the MCP tools `upsert_type`, `delete_type`, `add_field_member`, `update_structure` and `create_form`;
- field changes through `update_form`, and `rename_field` with the schema.

Form settings (notifications, origins, retention) are not schema. They stay editable under either owner.

A dry run of a live write still runs while the owner is `code`: `PUT …/schema?dryRun=true`, `PUT …/schema/types/:name?dryRun=true` and `upsert_type { dryRun: true }` answer the change list and the impact, with the warning `schema_managed_in_code` first. An agent can check a definition this way before a developer adds it to `separe.config.ts`. A project without a local config gets the deployed types as code with `separe schema pull --out schema.ts`.

### Hand the schema to the Studio

A project that is managed in code but has no repository can hand the schema to the Studio. That is a project built by an agent over MCP, or by people who never touch code. An admin does it, with a dry run first:

```bash
npx separe schema diff                                                          # shows the owner
npx separe api PUT schema/owner --data '{"owner": "live", "dryRun": true}'     # what changes hands
npx separe api PUT schema/owner --data '{"owner": "live"}'
```

Other ways to do the same:

- **Edit in the Studio** on the Schema screen;
- the MCP tool `set_schema_owner` (project admins);
- the same request over HTTP:

  ```http
  PUT /v1/projects/<project>/schema/owner
  Content-Type: application/json

  { "owner": "live", "dryRun": true }
  ```

With the owner `live`, edit the schema here:

- **Studio**: **Schema › Edit JSON**. The whole schema as JSON with live validation. Saving shows the changes and their impact first.
- **MCP**: `upsert_type` and `delete_type`, each with `dryRun: true` first. `upsert_type { types: [...] }` sets up several types in one step, references among them included (the whole schema at once: `call_api` `PUT …/schema` with `confirm: true`). They need a token with `schema:write`.
- **HTTP API**: the whole schema, several types or one type, with `?dryRun=true` to preview:

  ```http
  PUT /v1/projects/<project>/schema
  PATCH /v1/projects/<project>/schema
  PUT /v1/projects/<project>/schema/types/<name>
  ```

These write the same JSON that `defineType` produces. Over the wire, a field is:

```json
{ "name": "title", "type": "string", "validation": { "required": true } }
```

### Back into code

1. Pull the live schema:

   ```bash
   npx separe schema pull --out schema.ts
   ```

2. Deploy it with `--takeover`. This replaces the live schema and makes the code the owner again:

   ```bash
   npx separe schema deploy --takeover
   ```

Without `--takeover`, a deploy over a live schema exits `2` and changes nothing.

To hand the schema back without deploying:

```bash
npx separe api PUT schema/owner --data '{"owner": "code"}'
```
