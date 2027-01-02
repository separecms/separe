---
updated: 2027-01-02
---

# Plugin API: the plugin context, jobs and widgets

The services a plugin reaches through its context (`ctx.routes`, `ctx.assets`, `ctx.llm` and the others), background jobs and dashboard widgets.

The API version and the index of every extension point are on the [Plugin API](../plugin-api.md) page.

**On this page**

- [The plugin context](#the-plugin-context)
- [Background jobs](#background-jobs)
- [Dashboard widgets](#dashboard-widgets)
- [Digest sections](#digest-sections)

## The plugin context

Every hook, validator, route and tool receives a context for the project (and dataset) it runs in. It acts with the permissions of the principal that triggered it, so a plugin never does more than its caller may.

Identity and settings:

- **`plugin`**: `{ name, version, apiVersion }`.
- **`project`**: `{ id, name, settings, locales, defaultLocale, modules }`. `modules` says which [optional modules](../../self-hosting/modules.md) are on.
- **`organization`**: `{ id, slug, name, only }`, the project's organization. `only` is `true` while the server has no other one. A plugin with one credential for the whole server checks it, so an organization never reads another's data.
- **`dataset`**: `{ name, visibility }`, or `null` where the plugin runs for the project and not for one dataset.
- **`options`**: effective options, secrets included. `image` options carry their asset's `url`, `width`, `height` and `alt`.
- **`siteOptions(site?)`**: the options of one site, its [per-site values](options-and-hooks.md#per-site-options) over the project-wide ones. Without a site, the project-wide options.
- **`brand`**: the project's own [brand](../../guides/branding.md), without its organization's: `{ name, logo, logoDark, mark }`.
  - A part the project did not set is `null`. An image has its public `url` and `png` (a PNG copy 96 px high).
  - `await ctx.brand.read('logo')` returns the bytes of the PNG copy, or `null`.
- **`publicUrl`**: the server's public address (`SEPARE_PUBLIC_URL` or the stored site address), without a trailing slash. Build absolute URLs of the plugin's routes with it: `` `${ctx.publicUrl}/plugins/seo/${ctx.project.id}/…` ``.
- **`actor`**: `{ kind: 'user' | 'token' | 'anonymous' | 'system', id, label }`.
  - A personal agent token acts as its user (`via: 'agent'`).
  - `label` names the actor for records a plugin keeps: the user's name (or email), the token's label, `System` or `Anonymous`.
- **`can(permission, scope?)`**: does the caller hold `permission` in this dataset?
  - `scope` asks about another dataset or one document type: `ctx.can('content:read', { dataset: 'staging', type: 'post' })`.
  - `id` asks about one document, for a caller with a [limit on changes](../permissions.md#write-scope): `ctx.can('content:publish', { type: 'post', id })`. With `id: '*'` it asks about every document: `false` when the limit leaves some out. Content writes check the limit themselves. Ask when your plugin changes something about a document outside its content.
  - Use it when the plugin keeps records about documents in `ctx.store`, such as a history. The store is per project, but a token or role can be limited to some datasets or types. Show each caller only the documents its scope covers.

Storage and logging:

- **`cacheDir`**: a folder for files the plugin can always recompute (rendered images, exports): `<data dir>/cache/plugins/<plugin>/<projectId>`. The plugin creates it when it writes. It is not backed up.
- **`store`**: per-project key/value storage: `get(key)`, `set(key, value)`, `delete(key)`, `list(prefix?)`. JSON values up to 256 KB, kept in the admin database.
- **`log`**: `info`, `warn`, `error`. Warnings and errors show up in the plugin's health.
- **`cache`**: [a cache per plugin and project](#ctxcache).
- **`audit(action, details?, target?)`**: [an audit log entry](#ctxaudit).
- **`jobs`**: [durable background jobs](#background-jobs): schedule, retry with backoff, run every N, cancel.

Content and schema:

- **`content`**: `query(groq, params?, perspective?, opts?)`, `getDocument(id)`, [`memo(key, compute, opts?)`](#ctxcontentmemo), `actions(actions, opts?)`, `mutate(mutations, opts?)`. `null` without a dataset.
  - `query(…, 'published', { visibility: 'public' })` reads only what an anonymous visitor may see of what the caller reads: no private types, documents or fields. Use it for everything a website publishes, because the website calls with its own token.
  - A parameter holds at most 64 KB of JSON (`400 param_too_large`), about 1,600 ids. Read a longer list in parts. For a few documents, `*[_id == $id]` per id is the fastest: it reads one document, and `_id in $ids` reads the whole dataset.
- **`schema`**: [the project schema](#ctxschema) as the caller may see it.
- **`routes`**: [the route index](#ctxroutes). `null` without a dataset.
- **`assets`**: [the media pipeline](#ctxassets). `null` without a dataset.

Services:

- **`llm`**: [the server's LLM](#ctxllm).
- **`fetch(url, init?)`**: [outbound HTTP](#ctxfetch) pinned to the manifest's hosts.
- **`configure({ options })`**: [change the plugin's own options](#ctxconfigure).
- **`plugins`**: other plugins in this project.
  - `enabled(name)`, `list()`: which other plugins are on.
  - [`callTool(name, args)`](#ctxpluginscalltool).
  - [`call(plugin, method, path, { query, body })`](#ctxpluginscall).

### `ctx.routes`

The project's route index as the caller sees it, like the [route resolver API](../../guides/urls-and-routing.md#6-resolving-urls). Private types and private documents are never indexed. Published routes of a public dataset are readable by anyone. Drafts (`perspective: 'drafts'`) and private datasets need `content:read`, and the read scopes of roles and tokens apply to them.

**`resolve`** returns what `GET …/routes/:dataset/resolve` returns: `status` (200, a redirect or 404), `kind`, `id`, `lang`, `url`, `canonical`, `alternates`, … Previous paths and managed redirects apply.

```text
resolve(path | { path, host?, site?, lang? }, { perspective? })
```

**`docUrls`** returns a document's URL per language: `{ id, groupId, type, site, urls: { [lang]: { url, path, fallback? } } }`.

```text
docUrls(id, { site?, perspective? } | site)
```

**`list`** returns routed documents, like `GET …/routes/:dataset/list`.

```text
list({ site?, lang?, type?, offset?, limit?, perspective? })
```

**`sitemapRows({ site?, origin? })`** returns the published sitemap rows before plugin `sitemap` hooks, with `id`, `type`, `lang` and `kind`.

**`sites()`, `site(id?)`** return `{ id, url, defaultLanguage, languages }` per site.

### `ctx.assets`

Uploads and asset edits go through the same pipeline as the media library, as the caller. `assets:write` is checked, files are sniffed, metadata is stripped and identical files deduplicate.

**`upload`** returns `{ document, deduplicated }`.

```text
upload(bytes | url | { url }, { kind?, filename?, title?, altText?, visibility?, derivedFrom? })
```

- Bytes are a `Uint8Array`, `Buffer` or `ArrayBuffer`.
- A URL is imported like `POST …/assets/import`, and the core SSRF guard applies.
- `visibility: "private"` stores a [private file](../../guides/images-and-media/private-files.md).
- `derivedFrom` is the id of the asset the new file was made from (an edited image, a cut-out). When that asset is private, the new file is private too. Pass it for everything you make from a file of the library.

**`get(id)`** returns the asset document with the caller's read rules, or `null`. A [private file](../../guides/images-and-media/private-files.md) of the library has `visibility: "private"`: check it before you use a file in something public. It also returns `null` for documents that are not assets.

**`update(id, set)`** patches editable metadata through `ContentService`, with history and webhooks. The keys are `title`, `altText`, `altTextI18n`, `description`, `tags`, `creditLine`, `source`, `license`, `hotspot`, `crop` and `folder`. Other keys fail with `400 bad_request`.

**`read(id, { maxBytes?, allowPrivate? })`** returns `{ bytes, mimeType, document }`, the original file.

- Private assets are readable only for plugins with [`includePrivate`](options-and-hooks.md#private-documents-in-hooks). Otherwise it fails with `403 plugin_private_asset`.
- A private file of the library also needs `allowPrivate: true` (or `includePrivate`). It says that the plugin checked `visibility` and does not make the file public. The caller's read rules still apply.
- A file larger than `maxBytes` (default 100 MB) fails with `413 too_large`.

**`replace(id, bytes, { scope?, dryRun?, filename? })`** saves bytes as the next version of a library file, like [Replacing a file](../../guides/images-and-media/library.md#replacing-a-file).

```text
replace(id, bytes, { scope?: 'all' | 'drafts', dryRun?, filename? })
  → { previousId, newId, scope, documents, aspectRatioChanged, dimensions?, asset?, dryRun }
```

- The new asset inherits the metadata, every reference is repointed, and the old file stays as an earlier version.
- `scope: "all"` (the default) also rewrites published documents and needs `content:publish`. `"drafts"` changes only drafts.
- `dryRun: true` returns the plan and writes nothing, with `needs` (the permissions it takes) and `allowed`. When `allowed` is `false`, `required`, `denied` (the document versions) and a `hint` say why.
- `bytes` may be `null` on a dry run: it checks the documents, the permissions and the current version before the new file exists.
- A refused replace is refused before anything is uploaded (`403 forbidden`). When the documents cannot be changed after the upload, the uploaded file is removed again.
- Only the file in use can be replaced (`409 not_current_version`).

The activity log names the plugin for its `upload` and `update` writes. They do not run its own hooks again ([Hooks](options-and-hooks.md#hooks)).

### `ctx.llm`

The server's LLM, with structured output and vision. It is set in [Server admin › AI](../../guides/ai.md) (the main model and its fallbacks), and the environment can override it. A plugin that uses it declares `llm` in its [manifest](../plugin-catalog.md#the-manifest).

```js
if (ctx.llm.available) {
  const { text, costUsd } = await ctx.llm.complete({ system: 'Write one sentence.', input: `Summarize: ${doc.title}` })
  const { output } = await ctx.llm.vision({ input: 'Describe the image', images: [{ mediaType: 'image/jpeg', data: base64 }], jsonSchema })
}
```

- **`complete({ system?, input, jsonSchema?, images?, maxTokens?, instructions? })`**: without `jsonSchema`, the answer is text (`result.text`). With one, `result.output` matches it.
- **`vision(...)`**: the same, with `images` required.
- **`instructions`**: `"all"` (the default) or `"none"`.
  - `"all"`: the project's [instructions](../../guides/ai-instructions.md) for the surface `plugin` come after the plugin's own `system`: the locked ones, then the always-on ones of the server, organization, project and dataset.
  - `"none"`: only the plugin's `system`. Use it where tone rules do not belong, such as a focal point, a classification or a JSON extraction.
  - Another value answers `400 bad_request`. An admin keeps an instruction away from plugins with `appliesTo.surfaces`.

  ```js
  const { output } = await ctx.llm.complete({ system: 'Return the dominant colour.', input, jsonSchema, instructions: 'none' })
  ```

- **Results** carry `usage` (`inputTokens`, `outputTokens`), `model`, `provider` and `costUsd`.
  - `model` and `provider` are the ones that answered. A [fallback](../../guides/ai/models.md#models-and-fallbacks) may answer instead of the main model.
  - The cost is what the provider reported (OpenRouter), else the model's price set in Server admin › AI, else `null` ([Costs](../../guides/ai/models.md#costs)).
- **Every call** needs a signed-in caller. Public routes cannot spend LLM calls (`401`).
  - It takes one slot of the caller's [AI action rate limit](../../guides/ai-agents.md#rate-limits-and-type-scopes) (`429 rate_limited`).
  - It is recorded as an audit entry `plugin.<name>.llm` with the model, usage and cost, but never the prompt.
- **`usage(days?)`** returns calls, tokens and cost per day for the plugin in the project.
- **`record({ kind, provider, model, costUsd?, count?, status? })`** reports a call the plugin made to another AI service, such as an image provider. It lands in the project's [AI log](../../guides/ai/projects.md#the-ai-log) as `plugin:<name>`, so Settings › AI › Usage shows it and the project's AI budget counts its cost. It needs a caller:

  ```js
  ctx.llm.record({ kind: 'image', provider: 'openai', model: 'gpt-image-1', count: 2, costUsd: 0.08 })
  ```

  Ask **`budgetRefusal`** before such a call: `{ code: 'ai_budget_exceeded', message, hint }` once the project's AI budget is used up, else `null`. It also answers on a server without an LLM.
- **AI governance**: the project's [AI governance](../../guides/ai/projects.md#projects) applies.
  - The caller needs `ai:use` in the project, and the project needs AI on. Instance admins are excepted.
  - The project's own models and budget (per day, week or month) apply.
  - Every call is in the project's [AI log](../../guides/ai/projects.md#the-ai-log) as `plugin:<name>`.
  - `available` is true only when **this caller** may use AI now. Otherwise calls fail with `409 llm_not_configured` (no LLM), `403 ai_disabled`, `403 ai_forbidden` or `402 ai_budget_exceeded`. Check `available` first.
  - `refusal` says why not: `{ code, message, hint }` with one of those codes (or `module_disabled`), and `null` while `available` is true. Pass it on to the caller.
  - These codes pass through a plugin's errors unprefixed ([Errors](packaging.md#errors-pluginerror)).
  - `model` and `provider` name the project's main model.
  - `ctx.llm.action` with the plugin's own `provider` adapter (a mock, another model) spends nothing of the server's and is not governed.
- **`canSeeImages`**:
  - `true` when a model in Server admin › AI accepts images;
  - `false` when none does. Then `vision()` fails with `422 llm_vision_unavailable`;
  - `null` when unknown: an LLM set in the environment, or models not marked.

  Images go only to models that accept them ([Images](../../guides/ai/models.md#images-vision)). Use your own vision provider when it is `false`.

**Core AI actions**. `ctx.llm.action(request, { provider? })` runs the pipeline behind [`run_agent_action`](../../guides/ai-agents.md) as the caller.

- The actions are `generate`, `transform`, `translate`, `summarize`, `seo`, `altText` and `describeImage`.
- It uses an output schema from the content model and validation with one retry, and writes to **drafts** only.
- The request is the `run_agent_action` request (`documentId`, `paths`, `instruction`, `locale`, `from`, `to`, `path`, `maxLength`, …) plus `context`. `context` is reference material (up to 24,000 characters). It goes into a `<context>` block that the system prompt marks as data.

```js
const r = await ctx.llm.action({
  action: 'transform',
  documentId: 'hello-world',
  paths: ['title'],
  instruction: 'Shorter',
  context: 'Voice: plain English',
  dryRun: true,
})
// r.changes: [{ path: 'title', label: 'Title', before: 'Hello world', after: 'Hello' }], r.proposalId, r.usage, r.costUsd
ctx.llm.applyProposal(r.proposalId) // writes exactly that change to the draft; or ctx.llm.discardProposal(r.proposalId)
```

- With `dryRun: true` nothing is written. `proposalId` applies the same change later, without a new model call. Only the principal that previewed it can apply it, once, within 30 minutes. Someone else's or an unknown one fails with `404 proposal_not_found`, a decided one with `409 proposal_decided` and an old one with `410 proposal_expired`. Proposals are stored, so a restart does not lose them.
- The prompt is the `action` surface's: the project's instructions for AI actions and the built-in `actions` agent apply, like in the Studio.
- Without `dryRun` it writes at once.
- Fields and types with `options.aiAssist.exclude` are never written (`422 ai_excluded`) and never sent to the model.
- `provider` runs the same pipeline with another model adapter, for example a mock in tests:

  ```text
  { name, model, complete({ system, input, jsonSchema, images?, maxTokens? }) }
  ```

- It needs a dataset and a signed-in caller, and takes one slot of the AI action rate limit.
- It is recorded in `usage()` and as `plugin.<name>.llm`, with `kind: "action"` and the instruction's length and hash, never its text.
- A token's drafts become draft reviews in All tasks, like every agent write.

### `ctx.schema`

The project's schema with plugin types, as the content pipeline uses it, with sugar types expanded.

- `types()` and `type(name)` return copies. `type(name)` is `null` for unknown types.
- `version` is the schema version.

- `publicFields(type, doc?)`: the top-level fields anybody may see, whoever asks: no private fields and nothing that reads them. With a document, fields that its `hidden` conditions hide are left out too.
- `isPublic(doc)`: whether anybody may read the document.

Use the last two for what a plugin draws or sends in public, such as a picture: an admin who opens the preview then sees what a visitor gets.

`titleField(type)` names the field that holds the title of a type's documents: the title field of its editor, else the field `preview.select.title` names, else the first of `title`, `name`, `label`, `heading`, `headline` and `siteName`. `null` for a type without one. Use it instead of a list of your own, so your plugin names documents like the Studio does.

Callers without `content:read` in the dataset, such as anonymous callers of public routes, get the public schema: no private types and no references to them.

Who wrote a document, read as the core reads it (feeds, author archives) from the type's [byline](../schema/field-types.md#byline), else its single author field:

```js
ctx.schema.authorsOf(doc)            // [{ ref: 'mira-novak', role: 'author', roleTitle: 'Author' }, { ref: 'sam-okafor', role: 'photos', roleTitle: 'Photos' }]
ctx.schema.authorship('post')        // { field: 'byline', kind: 'byline', to: ['author'], roles: [{ value: 'author', title: 'Author' }, …] }
```

- `authorsOf(doc, { fallback? })`: the credits in display order, each person once per role. A single author reference gives role `author`. `fallback` names the author field of a type that has no byline and no field named `author`.
- `authorship(type, { fallback? })`: where the people are (`kind`: `byline`, `reference` or `references`), their document types and the roles. `null` when the type has none.

### `ctx.plugins.callTool`

Runs an MCP tool of **another** plugin enabled in the project, as the caller, in the same dataset:

```js
await ctx.plugins.callTool(name, args)
```

- The tool's `permission` is checked (`403`), and its own limits, audit entries and errors apply.
- A tool that is not offered answers `404 not_found`. That happens when the plugin is off, or offers no tools until it is configured.
- A plugin's own tools answer `400`. Call your code directly.

For example, a plugin that checks a document's SEO before it reports:

```js
ctx.plugins.callTool('seo_audit', { id })
```

### `ctx.plugins.call`

Runs a route of **another** plugin enabled in the project, in-process and as the caller:

```js
await ctx.plugins.call(plugin, method, path, { query, body })
```

The plugin must declare the plugins it calls. Admins see them in Settings › Modules & plugins (`calls` in `GET /v1/projects/:pid/plugins`):

```js
export default definePlugin({
  name: 'newsletter', version: '1.0.0',
  calls: ['seo'],          // or "calls": ["seo"] in manifest.json
  routes(router, api) {
    router.get('/:pid/teaser', async (c) => {
      const ctx = api.context(c, { permission: 'content:read' })
      const meta = ctx.plugins.enabled('seo')
        ? (await ctx.plugins.call('seo', 'GET', `/${ctx.project.id}/meta`, { query: { id: c.req.query('id') } })).data
        : null
      return c.json(teaser(ctx, meta))
    })
  },
})
```

- `path` is relative to the target's routes (`/plugins/<plugin>`), and includes the project id its routes expect.
- `query` is added, and this context's dataset is passed on as `dataset`.
- Methods: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`. `body` is sent as JSON.
- The target route sees the caller's access as it is, and runs its own permission checks. An anonymous website request stays anonymous, and a token keeps its scopes.
- Calls stay in the caller's project (`403 forbidden` for another project).
- It resolves with `{ status, headers, data }`. `data` is parsed when the answer is JSON.
- An error answer throws with the target's status, `code` and `hint`.
- Denials:
  - a plugin it does not declare: `403 plugin_call_not_declared`. The hint says to add it to `calls`;
  - a target that is off in the project: `404 plugin_disabled`. Check `ctx.plugins.enabled(name)` first;
  - its own routes: `400`;
  - a route the target does not have: `404 not_found`;
  - plugins calling each other in a circle: `508 plugin_call_loop`.
- `api.cache` answers of the caller cover the settings of the plugins it declares. So a change to the called plugin's options is a new ETag.
- A nested call does not count as another API request of the organization.

### `ctx.fetch`

`fetch(url, init?)` returns a standard `Response`, through the core outbound guard:

- **Host pinning.** Only these hosts are allowed:
  - the hosts the [manifest](../plugin-catalog.md#the-manifest) declares in `network.hosts`: `api.example.com`, `*.example.com`, or `*` for any public host;
  - the host of each URL option named in `network.optionHosts` (an admin-set base URL);
  - with `network.siteHosts: true`, the hosts of the project's own site URLs (Settings › Websites);
  - any public host while the option named in `network.anyHostWith` is on.

  `init.allowedHosts` narrows the list further for one call. Other hosts fail with `403 plugin_host_not_allowed` and the allowed list. A plugin without a manifest, or without `network.hosts`, cannot call out.
- **SSRF guard.** Private, loopback and link-local addresses are refused at connect time (`private_address`, DNS rebinding included). Only `http` and `https`, no credentials in URLs, no redirects.
  - The operator allows private addresses with `SEPARE_ALLOW_PRIVATE_NETWORK=1`.
  - Unset, they are allowed only when the server's public URL is a loopback address (local development), as for webhooks and automation steps.
  - Send every URL an admin or user entered through `ctx.fetch`, never through the global `fetch`. The global one has no guard.
- **Budgets.**
  - `timeoutMs`: default 30 s, at most 300 s. Over it: `504 plugin_fetch_timeout`.
  - `maxBytes`: default 5 MB, at most 50 MB. Over it: `413 too_large`.
  - Network failures: `502 plugin_fetch_failed`.
- `init` takes `method`, `headers` (an object or `Headers`) and `body` (a string or bytes).

### `ctx.audit`

`audit(action, details?, target?)` writes an entry to the project's [audit log](../../guides/access-control.md#audit-log) for the acting principal.

- The action is prefixed with `plugin.<name>.`: `ctx.audit('generate')` → `plugin.ai-assets.generate`.
- Details are redacted like core entries: keys such as `apiKey`, and token-looking values, become `[redacted]`. Never put full prompts or personal data in them.
- `target` is `{ type, id }`.

### `ctx.cache`

A cache per plugin and project, in the server's memory, for computed answers (an `llms.txt`, an audit, a provider lookup):

- **`get(key)`**: the value, or `undefined`.
- **`set(key, value, { ttl?, tags?, keepOnPublish? })`**: JSON values up to 256 KB. `ttl` is in seconds (default 300, at most a day).
- **`wrap(key, fn, opts?)`**: the cached value, or `fn()`'s result, stored.
- **`delete(key)`, `invalidate({ tag? })`**: drop one entry, every entry, or those with a tag.

When entries go:

- Entries are dropped when anything is **published** in the project, or a published document is deleted, unless set with `keepOnPublish`.
- Entries with `keepOnPublish` tagged `doc:<id>` or `type:<type>` are still dropped when that document, or a document of that type, is published.
- Changing the plugin's options empties its cache in that project. A restart empties all of it.
- At most 500 entries and 8 MB per plugin and project. The least recently used go first.

### `ctx.purge`

`ctx.purge(tags)` drops public answers of the project from its CDN by tag, now and once more a moment later. Use it for a change that is no publish:

```js
ctx.purge(['seo', 'doc:hello-world'])
```

- The tags are the ones the plugin's routes set with [`api.cache()`](routes-and-tools.md). Up to 100 in one call.
- It returns `false` when the project has no purge target ([Performance and caching](../../self-hosting/performance-and-caching.md)) or the dataset is private.
- An anonymous caller gets `401`.

### `ctx.content.memo`

`memo(key, compute, { perspective? })` keeps a value computed from content, such as an index of the documents that have a field, and updates it after writes instead of reading everything again:

- **The value lives with the caller's view of the dataset** (`perspective`, default `"drafts"`). Callers who see different documents (a custom role with a type scope, an anonymous caller) never share it.
- **Until the next write**, a call returns the value without running `compute`.
- **After writes**, `compute` gets `{ value, changed }`: the previous value and the `_id`s of the documents that changed, came or left since (base ids in the drafts perspective). Read those documents again and update the value.
- **`compute` gets nothing** on the first call, and after a change too large to follow (an import, a bulk write, a dataset copy, a restart). Compute the value from scratch then.
- `compute` may update `value` in place. If it throws, the next call passes the same value and ids again. Return copies of what callers keep.
- Inside an AI tool call it always runs `compute`.
- At most 64 keys per view; the least recently used go first.

```js
const kp = ctx.content.memo('keyphrases', (prev) => {
  const read = (q, params) => ctx.content.query(q, params, 'drafts')
  if (!prev) return new Map(read('*[defined(seo.focusKeyphrase)]{_id, "k": seo.focusKeyphrase}').map((d) => [d._id, d.k]))
  for (const id of prev.changed) {
    // `_id == $id` is one lookup; `_id in $ids` reads every document.
    const d = read('*[_id == $id && defined(seo.focusKeyphrase)][0]{_id, "k": seo.focusKeyphrase}', { id })
    if (d) prev.value.set(id, d.k)
    else prev.value.delete(id)
  }
  return prev.value
})
```

### `ctx.configure`

`configure({ options })` merges `options` into the plugin's **project** options and saves them. Use it from tools and routes whose permission is `admin`:

- Values are validated like a settings page write (`422 invalid_options`), the plugin's `checkOptions` included.
- Secrets work as there: a string sets one, `null` clears it.
- Only callers with `admin` may call it (`403` otherwise).
- It returns `{ options, secrets }`, with secrets masked.
- It records `plugin.<name>.configure` in the audit log and empties the plugin's cache.

```js
{ name: 'seo_set_title_template', permission: 'admin', inputSchema, run: ({ template }, ctx) => ctx.configure({ options: { titleTemplate: template } }) }
```

## Background jobs

`ctx.jobs` runs a plugin's work in the background: once, later, or every N. Jobs are stored in the database, so they survive a restart, and a failed run is retried with backoff. Use it instead of your own `setInterval` or `setTimeout` in `setup()`.

Declare the handlers on the definition, then schedule them from any context (a route, a tool, a hook):

```js
export default definePlugin({
  name: 'crm-sync',
  version: '1.0.0',
  includePrivate: true,
  jobs: {
    push: {
      permission: 'content:private-fields', // reads the submission
      retries: 5,
      backoffMs: [60_000, 600_000, 3_600_000], // then every hour (the last delay repeats)
      async run({ ctx, payload, attempt }) {
        const lead = ctx.content.getDocument(payload.id)
        if (!lead) return // deleted since: nothing to do
        const res = await ctx.fetch('https://crm.example.com/api/leads', { method: 'POST', body: JSON.stringify(lead) })
        if (res.status === 400) throw new PluginError(422, 'crm_sync_rejected', 'The CRM refused the lead', { retry: false })
        if (!res.ok) throw new Error(`CRM answered ${res.status} (try ${attempt})`)
      },
    },
    cleanup: ({ ctx }) => ctx.store.delete('stale'),
  },
  hooks: {
    onPublish({ ctx, documents }) {
      for (const d of documents) if (d._type === 'lead') ctx.jobs.schedule('push', { id: d._id }, { key: `push:${d._id}` })
    },
  },
  routes(router, api) {
    router.post('/:pid/cleanup', (c) => c.json(api.context(c, { permission: 'admin' }).jobs.every('cleanup', 24 * 3600_000)))
  },
})
```

The handlers in `jobs` (a function is short for `{ run }`):

- **`run({ ctx, signal, payload, attempt, job })`**: the work. `ctx` is the plugin context of the job's project and dataset. `signal` is an `AbortSignal`, aborted when the run is over its `timeoutMs`: pass it to `ctx.fetch` or stop at the next step. `attempt` is 1 on the first try. `job` is `{ id, name, key, recurring, runs, createdAt }`.
- **`permission`**: checked when the job is scheduled and again before every run, in the job's dataset. A job that reads form submissions declares `content:private-fields` (it reads content too).
- **`retries`**: tries after the first failed one, 0 to 10. Default 3.
- **`backoffMs`**: the delay before each retry, 1 s to a day. The last delay repeats. Default 30 s, 5 min, 30 min.
- **`timeoutMs`**: one run's time budget, 1 s to 15 min. Default 5 min. Over it, `signal` is aborted and the run counts as failed with `plugin_job_timeout` once the handler returns. The job is not run again until then: a handler that ignores the signal holds its job.

The calls:

- **`schedule(name, payload?, { delayMs?, at?, key?, dataset? })`**: run once, now or later (at most a year ahead). With a `key`, an earlier job of that key is replaced: one job per key. The payload is JSON, up to 64 KB: pass ids, not documents.
- **`every(name, intervalMs, { key?, payload?, firstDelayMs?, firstRunAt?, dataset? })`**: run every `intervalMs` (a minute to a year) until cancelled. The first run is one interval from now unless `firstDelayMs` or `firstRunAt` says otherwise. The key defaults to the name, so calling it again changes the series instead of adding one. Calling it again with the same interval keeps the next run, so a plugin may call it on every request.
- **`cancel(idOrKey)`**: cancel a pending job. `false` when there is none.
- **`get(idOrKey)`**, **`list({ status?, name?, limit? })`**: the plugin's jobs in this project: `status` (`pending`, `done`, `failed`, `cancelled`), `running`, `attempts`, `runs`, `nextRunAt`, `lastRunAt`, `lastError { code, message }` and `runAs`.

`dataset` defaults to the context's dataset; `null` runs the job without one (`ctx.content` is then `null`).

How jobs run:

- **Who they act as.** A job runs as the caller that scheduled it (the user, the project token or the agent credential), with no more than that context could do: the same permissions, datasets and document types. A plugin tool without a permission runs read-only, so the jobs it schedules are read-only too. The access is resolved again before every run. When that principal was revoked, expired, disabled or removed from the project, the job fails with `plugin_job_run_as_missing`. When it lost the job's `permission`, the job fails with `forbidden`. A job scheduled by the server itself (a hook of a scheduled publish) gets the permissions of that context.
- **Who can schedule.** An `onPublish` hook of a website form submission (the anonymous intake) can: its job gets only its declared `permission`, in its dataset; a job without one gets no rights. Other anonymous callers cannot (`401`): schedule from a route or tool with a permission. Organization and instance tokens and "see as" sessions cannot either (`403 plugin_job_principal`), because their access cannot be checked again later.
- **Namespaces.** A job belongs to one plugin and one project. `ctx.jobs` sees only its own plugin's jobs in its project, and names must be handlers that plugin declares (`400 plugin_job_unknown`).
- **Waiting.** A handler that waits for capacity throws with `defer` (ms): `new PluginError(429, 'my_limit', 'Over the daily cap', { defer: 3_600_000 })`, or any error with a numeric `defer`. The job runs again then, and no attempt counts. AI calls of a job (`ctx.llm`) have their own rate per project and plugin (10 a minute), never the scheduling person's; over it the job is deferred to the next minute the same way.
- **Failures.** A thrown error is retried with the backoff. After the last retry the job is `failed`. A `PluginError` with `{ retry: false }` (or any error with `retry = false`) fails at once. A failed run of a recurring job does not end the series: the next run is one interval later. Errors other than `PluginError` also show in the plugin's health.
- **One run at a time.** One worker per server process looks for due jobs every 5 seconds, runs up to 8 at once without waiting for slow ones, and claims each with a lease that it renews while the run goes on, so two processes on one database never run the same job at once. When a process dies mid-run, another one takes the job over after 20 minutes.
- **A new schedule during a run.** Scheduling a key again while its job runs keeps the new schedule: the outcome of the run in progress is dropped, and the new job runs after it. A pending job keeps the principal that scheduled it, and a new schedule of its key never widens its rights: it keeps what both callers could do.
- **Plugin off, project read-only.** While the plugin is off for the server or the project, its jobs wait and are looked at again every hour. So do the jobs of an archived project or a suspended organization. A frozen dataset's jobs are looked at again every minute. Waiting counts no attempt. Uninstalling the plugin cancels its pending jobs.
- **Limits.** 1,000 pending jobs per plugin and project (`429 plugin_jobs_limit`). Finished, failed and cancelled jobs are deleted after 7 days.

Project admins see and cancel a plugin's jobs with `GET` and `DELETE /v1/projects/:pid/plugins/:name/jobs` ([HTTP API](../http-api/schema-and-structure.md#plugins-and-taxonomies)); agents call them with `call_api`.

## Dashboard widgets

A plugin adds widgets to the instance, organization or project dashboards. The server defines the widget and its data, and the Studio module draws it. On a dashboard nobody arranged, the widget shows after the built-in ones wherever the plugin is on and `visible` allows it. On a project dashboard a project admin arranged, it is in the catalogue to place. Agents read its data with `get_widget_data` ([Dashboards](../../guides/dashboards.md)).

```js
export default definePlugin({
  name: 'reading-time',
  // …
  dashboardWidgets: [{
    name: 'longest-reads',
    scope: 'project',
    title: 'Longest reads',
    description: 'The documents that take the longest to read, with their word count and reading time.',
    category: 'editorial',
    width: 6,
    settings: {
      type: 'object', additionalProperties: false,
      properties: {
        types: { type: 'array', items: { type: 'string' }, title: 'Document types', 'x-options': 'types' },
        limit: { type: 'integer', minimum: 3, maximum: 10, default: 5, title: 'Rows' },
      },
    },
    visible: (access) => access.can('content:read'),
    data: (ctx, settings) => ({ documents: longest(ctx, settings) }),
  }],
})
```

The keys of a widget:

- **`name`**: `^[a-z][a-z0-9-]{0,47}$`, unique per scope. The widget's id is `<plugin>.<name>`, for example `reading-time.longest-reads`.
- **`scope`**: `instance` (All organizations, the superadmin's), `organization` or `project`. A widget belongs to one scope; declare one per scope for several.
- **`title`**: its name on its card, up to 60 characters.
- **`description`**: one sentence for people and agents, up to 300 characters.
- **`category`**: `technical`, `marketing` or `editorial`.
- **`width`**: the columns it takes of the dashboard's 12-column grid on a desktop, 3 to 12 (default 6, half the row). On an arranged project dashboard, a project admin changes it. `size: 'half'` or `'full'` is read as 6 or 12.
- **`settings`**: a JSON schema of type `object`: the parameters `data` takes. A placed widget's settings (Edit dashboard draws the form from the schema) come on top of each property's `default`; `get_widget_data { settings }` reads the widget with other values. Both are checked against the schema (`400 invalid_widget_settings`). In the form, `x-options: "types"` offers the project's document types, `"sites"` its sites and `"views"` its shared saved views; `x-widget: "markdown"` makes a text area.
- **`visible(access, info)`**: return `false` to keep the widget away from this viewer. The widget shows only where the plugin is on, whatever this returns.
- **`data(ctx, settings)`**: what the card shows, as JSON. The Studio module gets it as `data`, and agents read the same with `get_widget_data`. A widget without `data` returns its settings as `{ configuration }`.

`access` (the same for built-in widgets):

- **`scope`**, **`person`** (a user id, or `null` for a token that acts for nobody), **`superadmin`**, **`role`** (the project role, or the organization role).
- **`can(permission)`**: in a project, a project permission (`content:read`, `analytics:read`, `admin`, …). In an organization, `admin` (the administrator role), `activity:read` and `content:read` (in some project of it). On the instance, `admin`.
- **`moduleOn(name)`** and **`pluginOn(name)`**: the module or plugin is on here.

`info` is `{ scope, project, organization, options }`: the project or organization (`{ id, name }`, else `null`) and the plugin's options there.

`ctx` of `data`:

- **In a project**: the plugin context of the project and the dataset the dashboard reads ([The plugin context](#the-plugin-context)), read-only: its writes are refused.
- **Elsewhere**: `{ plugin, options, log, organization }`, with the instance options.
- **Always**: `ctx.dashboard`, with `scope`, `id` (the organization or project, `null` on the instance), `person` and `call({ method: 'GET', path, query })`, an HTTP API route run in-process as the viewer. A widget only reads: any other method is refused with `403 widget_call_read_only`, and the project context's writes are refused too.

Rules:

- **Visibility decides.** A widget the viewer may not see never shows, and its data answers `403 dashboard_widget_hidden`. When the plugin is on again, the widget is back in its place.
- **Failures stay in the card.** A throwing `visible` hides the widget and counts in the plugin's health. A throwing `data` shows the error in the card (`500 plugin_error`, or your `PluginError`).
- **Declare it.** List `dashboardWidgets` (and `studio.dashboardWidgets`) in the manifest's `extensionPoints` and the ids in `provides.dashboardWidgets`. A plugin that adds widgets is listed under **Widgets** in Server admin › Modules & plugins. One that also extends the system is in both lists. A plugin that only adds widgets may say `"category": "widgets"`.

## Digest sections

A widget with a `digest(ctx, settings, period)` function is also a section of the [digests](../../guides/digests.md) of its scope: administrators pick it in **Add a section** next to the built-in ones, and agents see it in `list_digest_sources`. At each run the server calls it once per recipient with that person's access, as on their dashboard: `visible` decides first, and `ctx` (with `ctx.dashboard.call`) reads as that person.

```js
dashboardWidgets: [{
  name: 'longest-reads',
  scope: 'project',
  // … title, settings, visible, data as above
  digest: (ctx, settings, period) => {
    const docs = longest(ctx, { ...settings, changedSince: period.from })
    if (!docs.length) return { empty: true, blocks: [] }
    return {
      empty: false,
      blocks: [{ kind: 'list', items: docs.map((d) => ({ text: d.title, label: `${d.minutes} min`, url: d.url })) }],
    }
  },
}]
```

- **`period`**: `{ from, to, ms }`, ISO times of this recipient's period and its length in milliseconds. The period before is `from - ms` to `from`.
- **The answer**: `{ empty, blocks, link?, note? }`.
  - `empty: true` when nothing happened in the period: the section is left out, and a recipient whose every section is empty gets no email.
  - `note: true` for a note that never makes a digest worth sending on its own.
  - `link`: `{ label, url }`, where the section lives in the Studio (an absolute `http(s)` URL).
- **Blocks**, up to four, drawn the same in HTML, plain text and Markdown:
  - `{ kind: 'list', items: [{ text, label?, url? }], more? }`: up to 20 items; `more` counts the rest.
  - `{ kind: 'counts', counts: [{ label, value, change? }] }`: up to 6 numbers; `change` is a fraction against the period before (`0.25` is +25 %), or `null`.
  - `{ kind: 'rows', rows: [{ label, value }] }`: up to 12 label and value pairs.
  - `{ kind: 'text', markdown }`: paragraphs, `-` lists, `**bold**` and `[links](https://…)`.

Rules:

- **Bounded.** The server cuts what a section returns to the limits above and drops unknown block kinds and links that are not `http(s)`, so no plugin makes an email that clips or carries a script link. A section without blocks is empty.
- **Failures stay in the section.** A throwing `digest` marks the section `error` in the preview and the history, counts in the plugin's health, and the other sections still go out.
- **Only while on.** A plugin that is off for a project, or a widget the person may not see, leaves the section out (`unavailable`, `hidden`).
- **Example:** the first-party SEO insights plugin's `search` widget (`plugins/seo-insights/index.js`).
