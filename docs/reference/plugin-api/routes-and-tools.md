---
updated: 2027-01-02
---

# Plugin API: routes, MCP tools and automation steps

The server extension points a plugin adds to the API and to agents: HTTP routes, MCP tools, automation steps, sitemap entries and file sources.

The API version and the index of every extension point are on the [Plugin API](../plugin-api.md) page.

**On this page**

- [Routes](#routes)
- [MCP tools](#mcp-tools)
- [Automation steps](#automation-steps)
- [Sitemap](#sitemap)
- [File sources](#file-sources)

## Routes

`routes(router, api)` receives a [Hono](https://hono.dev) router mounted at `/plugins/<name>/`. By convention, project-scoped routes start with `/:pid`:

```js
routes(router, api) {
  router.get('/:pid/stats', (c) => {
    const ctx = api.context(c)                                   // content:read by default
    return c.json({ posts: ctx.content.query('count(*[_type == "post"])') })
  })
  router.post('/:pid/rebuild', async (c) => {
    const ctx = api.context(c, { permission: 'content:publish' })
    return c.json({ ok: true })
  })
  router.get('/:pid/feed', (c) => {
    const ctx = api.context(c, { permission: 'public' })         // website-facing: open for a public dataset
    return c.json({ posts: ctx.content.query('*[_type == "post"]{title}', {}, 'published') })
  })
  router.post('/:pid/webhook', async (c) => {
    const ctx = api.context(c, { permission: null })             // open: verify the caller yourself
    return c.json({ received: true })
  })
},
```

`api.context(c, { project?, dataset?, permission? })`:

- resolves the project from the `:pid` param or `?project=`;
- returns `404 plugin_disabled` when the plugin is not enabled there. A plugin that is off for the instance answers `404 plugin_disabled` on every route, before your code runs;
- checks `permission` for the session or bearer token. The default is `content:read`;
- uses `?dataset=` or the project default dataset;
- counts the request once toward the organization's API requests, however often a handler calls it.

Two values open a route to callers without the permission:

- **`permission: 'public'`** is for routes a website reads (metadata, feeds, images).
  - A **public** dataset is open to everyone, as in the delivery API.
  - A **private** dataset needs `content:read`: `401` for anonymous callers, `403` for others.
  - A write-only token answers `403 write_only_token`.
  - `ctx.content` still applies the caller's read rules: anonymous callers get published documents only, and never private types.
- **`permission: null`** checks nothing. Use it for an incoming webhook, and verify the caller yourself. `ctx.content` reads only published content of a public dataset for an anonymous caller, and answers `401` for a private one.

- Cookie-authenticated `POST`/`PUT`/`PATCH`/`DELETE` requests need the `X-CSRF-Token` header, like the rest of the API. The Studio's `usePluginApi` sends it.
- Plugin routes have no CORS headers, so other origins cannot call them from a browser.
- A thrown [`PluginError`](packaging.md#errors-pluginerror) answers with its status, code and hint. Any other error becomes a `500 plugin_error` naming the plugin.
- Anonymous callers of a `public` route share a time budget per network for answers that are built. Call `api.cache(c, ctx)` first: an answer the caller already has is free. A route that limits its own work, with a queue for example, passes `ownLimit: true` and spends nothing.
- `await api.body(c, { optional? })` is the JSON object of the request body. Anything else answers `400 bad_request`. With `optional`, a request without a body is `{}`.
- `api.clientIp(c)` is the caller's IP address as the core sees it. `X-Forwarded-For` counts only from the proxies in [`SEPARE_TRUSTED_PROXIES`](../configuration.md), so a client cannot choose its own address. Use it to rate-limit open and website-facing routes.

### HTTP caching for routes

Plugin routes send no cache headers unless you ask. `api.cache(c, ctx, { tags?, extra? })` gives website-facing routes the same caching as the core delivery API. Call it before expensive work:

```js
router.get('/:pid/llms.txt', (c) => {
  const ctx = api.context(c, { permission: 'public' })
  return api.cache(c, ctx, { tags: ['my-plugin:llms'] }) ?? c.text(buildLlmsTxt(ctx))
})
```

- For an anonymous `GET` on a public dataset it sets:
  - `Cache-Control` from the project's [cache settings](../../self-hosting/performance-and-caching.md#http-caching);
  - a weak `ETag` over the dataset's content version, the request, the plugin's options in effect and `extra`. The options of every level count (Server admin › Modules & plugins, the config file, the project), without secret options;
  - `Cache-Tag` / `Surrogate-Key`.
- It returns a `304` response when `If-None-Match` matches.
- The tags are `separe:<projectId>`, the dataset tag `separe:<projectId>:ds:<dataset>`, `separe:<projectId>:plugin:<name>`, and each of your `tags` moved into the project's namespace:
  - `my-plugin:llms` is sent as `separe:<projectId>:my-plugin:llms`;
  - a leading `separe:` is dropped first, so `separe:geo` becomes `separe:<projectId>:geo`.
- A plugin can never send or purge a tag of another project ([Cache tags carry the project](../../self-hosting/performance-and-caching.md#cache-tags-carry-the-project)).
- Tags are letters, digits, `_`, `:`, `.` and `-`, at most 100 characters. Others are left out.
- Website code that tags its own fetches of the route (Next.js `next.tags`) uses the same strings: `` `separe:${projectId}:my-plugin:llms` ``.
- Any other request gets `Cache-Control: private, no-store` and `null`.
- Error responses are never cached, even after `api.cache` set public headers.
- A publish changes the content version, so ETags change and CDN tags purge with the rest of the dataset.

## MCP tools

`mcpTools(tc)` returns tools for the MCP server at `/mcp`. They are listed only for projects where the plugin is enabled, and only when the token holds `permission`.

Plugin tools are not in the default `core` [toolset](../mcp-tools.md#toolsets).

- Each plugin's tools form a toolset named after the plugin (`…/mcp?toolsets=core,ai-assets`).
- `list_plugin_catalog` is in the `instance` toolset. Plugins switch with `update_settings` section `plugins` at each scope.
- `tools/call` runs them by name from any connection.
- `get_project_context` counts them under `toolsets.available` (`tools: true` names them).
- A [custom MCP server](../../guides/mcp-servers.md#choose-the-tools) offers no plugin tools.

```js
mcpTools: (tc) => [{
  name: 'word_count_report',                      // must start with "<plugin name, - → _>_"
  title: 'Word count report',                     // shown by MCP clients (default: derived from the name)
  description: 'Word counts of the latest posts.',
  inputSchema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
  permission: 'content:read',
  run: ({ limit = 10 }, ctx) => ctx.content.query(`*[_type == "post"] | order(_updatedAt desc)[0...${limit}]{_id, wordCount}`),
}],
```

- **Arguments.** The server checks a call against `inputSchema` before `run`: required arguments and their basic types, and, when the schema is closed (`additionalProperties: false`), no other top-level argument (`400 invalid_arguments`, with the tool's arguments in the hint). An open schema (no `additionalProperties: false`) passes every argument to `run`. Close it unless the tool takes free-form keys.
- **Read-only tools.** A tool whose `permission` is a read permission (`content:read`, `analytics:read`, `automations:read`, `email:read`, `activity:read`), or that has none, runs with the caller's access without its write permissions. `ctx.content.mutate`, `ctx.content.actions`, `ctx.assets.upload` and `ctx.assets.update` are then refused with `403 forbidden`, and `ctx.plugins.callTool` and `ctx.plugins.call` reach only what a reader may. Give a tool that writes content the permission it needs (`content:write`, `content:publish`, `assets:write`). Its own data (`ctx.store`, `ctx.cache`) stays writable.
- **Annotations.** Every tool is listed with `title` and `annotations` (MCP behaviour hints). The defaults follow `permission`. No permission or a read permission means `readOnlyHint: true`, and anything else a non-destructive write. `openWorldHint` defaults to `false`. Override them with `annotations: { destructiveHint, openWorldHint, … }`, for example `openWorldHint: true` for a tool that calls an external service. A tool with a write permission is never read-only: `readOnlyHint: true` is ignored there.
- **Agent policies.** A tool with a write permission counts as `content.write` too, and as `content.publish` for a caller that may publish. "Ask before publishing" then holds it for that caller, and "Ask before every change" holds it for everyone ([MCP: agent policies](../mcp-tools/policies.md#agent-policies)).
- **`tc`** has `project`, `options`, `permissions` (of the token), `digest` (the compact schema digest, handy for descriptions) and `llm: { available, model }`.
- **Names.** Tool names must be snake_case and start with the plugin name in snake case (`seo-insights` → `seo_insights_…`). Others are refused and logged. The description is suffixed with `(plugin: <name>)`.

- **A picture.** A result with `image: { mimeType: 'image/jpeg', base64 }` at its top level reaches the client as an MCP image, so a model can look at it. The text of the result has no bytes.
- **Errors.** A thrown [`PluginError`](packaging.md#errors-pluginerror) becomes an `isError: true` result with `{ error: { code, message, hint } }`, like core tool errors. Do not return error objects as successful results.
- **Confirmation**. `confirm: true` on a tool, or `confirmFor(args)` for some calls, makes callers pass `confirm: true` (or `dryRun: true`), like the core tools that replace or remove data. The server adds `confirm` to the input schema and answers `confirmation_required` without it.
- **Untrusted output and egress**. `untrustedOutput: true` marks a tool that returns text from outside the project's team (search queries, fetched pages, what visitors sent). `egress: true` marks a tool that sends data out of Separe. The tools of a plugin whose manifest declares `network.outbound` count as egress unless a tool says `egress: false` (a tool that only reads stored data). An egress or open-world tool counts as untrusted output too, unless it says `untrustedOutput: false`. After an AI run (the assistant, a custom agent) called an untrusted tool, it has read text from outside: from then on its egress calls, open-world tools (`openWorldHint: true`) and publishing wait for a person ([Untrusted content](../../guides/custom-agents.md#untrusted-content)).
- **Sensitive arguments.** Every call of a tool that is not read-only is written to the audit log with its arguments. `sensitiveArgs: ['prompt', 'apiKey']` keeps those arguments out of the log and of approval summaries. The entry stores `{ redacted: true, chars, sha256 }` instead, where `sha256` is a 16-character SHA-256 prefix.

## Automation steps

`automationSteps` adds step types to [automations](../../guides/automations/flows.md#plugin-steps). Each step becomes the type **`plugin:<plugin>/<name>`**. It is listed by `list_automation_step_types` and in the Studio's step palette, under the plugin's title.

A step type exists only in projects where the plugin is enabled. Anywhere else, validation answers `unknown_step_type` with a hint to enable the plugin. A run of an automation whose plugin was disabled later fails the same way.

Write a step with `defineStep` from `separe/schema`. This one is the *Post to a chat webhook* step of the [example plugin](../../../examples/plugins/automation-step-example/index.js):

```js
import { definePlugin, defineStep } from 'separe/schema'

const chatPost = defineStep({
  name: 'chat-post',                         // the type is plugin:automation-step-example/chat-post
  title: 'Post to a chat webhook',
  summary: 'Post a message to Slack or another Slack-compatible chat.',                         // people read this
  description: 'Posts a message to a Slack-compatible incoming webhook. Returns { status, ok }.', // agents read this
  group: 'outbound',                         // palette group (default 'plugin')
  sideEffect: 'external',                    // none | content | external
  dryRun: 'skip',                            // run | simulate | skip
  mockOutput: (input) => ({ ok: true, status: 200 }),
  withSchema: {
    type: 'object', additionalProperties: false, required: ['url', 'text'],
    properties: {
      url: { type: 'string', format: 'uri', title: 'Webhook URL', 'x-secret': true }, // may hold { "secret": "NAME" }
      text: { type: 'string', maxLength: 4000, title: 'Message', 'x-ui': 'textarea' },
      username: { type: 'string', maxLength: 80, title: 'Sender name', 'x-advanced': true },
    },
    examples: [{ url: { secret: 'SLACK_WEBHOOK_URL' }, text: { expr: '"Published: " + $trigger.document.title' } }],
  },
  outputSchema: { type: 'object', properties: { ok: { type: 'boolean', title: 'Posted' }, status: { type: 'integer', title: 'HTTP status' } } },
  async run(ctx, input) {
    const url = ctx.secret(input.url)        // input.url is "[secret:SLACK_WEBHOOK_URL]"
    const res = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: input.text }), signal: ctx.signal })
    if (!res.ok) throw new Error(`the webhook answered HTTP ${res.status}`)
    return { ok: true, status: res.status }
  },
})

export default definePlugin({ name: 'automation-step-example', version: '1.0.0', automationSteps: [chatPost] })
```

An automation uses it like any built-in step:

```json
{
  "id": "notify",
  "type": "plugin:automation-step-example/chat-post",
  "with": {
    "url": { "secret": "SLACK_WEBHOOK_URL" },
    "text": { "expr": "\"Published: \" + $trigger.document.title" }
  }
}
```

### The step definition

- **`name`**: `^[a-z][a-z0-9-]{0,47}$`, unique within the plugin.
- **`title`**: the step's name in the palette and on the canvas, in plain words (*Post to a chat webhook*).
- **`summary`**: one sentence for people, at most 200 characters. The palette and the step dialog show it. Without one, they show the first sentence of `description`.
- **`description`**: for agents. Say what the step does, when to use it and what it returns.
- **`group`**: palette group: `logic`, `content`, `ai`, `people`, `outbound` or `plugin` (default).
- **`sideEffect`**: `none`, `content` or `external`. External steps make enabling the automation from an agent credential wait for a person, like `http.request`.
- **`withSchema`**: JSON Schema (type `object`) of `with`.
  - Values may also be `{ "expr": … }`.
  - Mark fields that accept `{ "secret": "NAME" }` with `"x-secret": true`.
  - The resolved input is checked against it before `run`.
  - The Studio builds the step's form from it. Describe each field for people: [Forms for plugin steps](#forms-for-plugin-steps).
- **`outputSchema`**: JSON Schema of the output (`$steps.<id>`), for validation of later expressions, the Studio and agents. A field's `title` labels it on a run's page.
- **`needs`**: permissions the automation's run-as credential needs, for example `["content:read"]`.
- **`dryRun`**: what happens in a dry run. A step with side effects cannot use `run`.
  - `run`: no side effects, runs as usual.
  - `simulate`: runs with `ctx.dryRun` true. Only `GET` and `HEAD` go out through `ctx.fetch`.
  - `skip`: does not run. The output is `mockOutput` plus `mocked: true`.
- **`mockOutput`**: the output of a skipped dry run: JSON, or a function of the input.
- **`run(ctx, input)`**: the step. It returns the output (JSON, at most 256 KB). `input` is the resolved `with`, and secrets appear in it as `"[secret:NAME]"`.

### Forms for plugin steps

The Studio opens every step in a dialog with a form built from `withSchema`. Each field may carry form hints, the same ones the built-in steps use:

- **`title`**: the label. Without one, the key in words: `webhookUrl` reads *Webhook URL*.
- **`description`**: help under the field.
- **`"x-ui"`**: the control. The value it stores is in brackets:
  - `text`: one line of text, values can be inserted (a string);
  - `textarea`: long text that keeps its line breaks (a string);
  - `switch`: yes or no (a boolean);
  - `document`: the document that started the run, the loop's item, a document picked from a list, or a value (a document id);
  - `type`, `types`: document types of the project (a name, a list of names);
  - `field`: a field of the type that the sibling named in `"x-type-from"` holds (a field name);
  - `locale`, `locales`: languages of the project (a code, a list of codes);
  - `timezone`: a time zone (an IANA name);
  - `dataset`: a dataset of the project (a name);
  - `member`, `members`: people of the project (a user id, a list of ids);
  - `channel`: a notification channel (its id);
  - `datetime`: a date and time, picked or from a value (ISO 8601);
  - `duration`: a number and a unit (an ISO 8601 duration such as `P7D`);
  - `keyValue`: name and value rows (an object);
  - `json`: JSON, for anything else;
  - `hidden`: not shown.
- **`"x-advanced": true`**: the field sits under **More options**. Use it for optional fields most automations leave as they are.
- **`"x-labels"`**: words for `enum` values, such as `{ "low": "Low priority" }`.
- **`"x-multiline": true`**: long text, as `textarea`.
- **`examples`** on `withSchema`: one complete example. Its plain values are the fields' placeholders.

A field without hints still gets the best form its schema allows:

- strings, numbers, yes or no, and `enum` choices get their usual controls;
- a `oneOf` or `anyOf` list of `const` values, each with a `title`, is a choice in words;
- `format: "date-time"` is a date picker;
- keys say what some fields hold: `documentId` is a document, `documentTypes` document types, `language` or `locale` a language, `timezone` a time zone, and `message`, `text`, `body` or `prompt` long text;
- an object with `properties` is a group of fields, and a list of such objects is a list of small forms with **Add**, **Remove** and move buttons;
- an object of plain values (`additionalProperties` a string, number or boolean schema) is name and value rows;
- `const` and `readOnly` fields are hidden;
- with more than four fields and none marked `"x-advanced"`, optional fields that have a `default` sit under **More options**.

Anything else is a JSON field. The [example plugin](../../../examples/plugins/automation-step-example/index.js) describes its fields this way.

### The step context (`ctx`)

- **`options`**: the plugin's effective options in the run's project, plugin option secrets included.
- **`secret(name)`**: the plain value of a project [automation secret](../../guides/automations/runs-and-security.md#secrets), by name or by its `"[secret:NAME]"` placeholder.
  - Only secrets the step's `with` references in an `x-secret` field are readable. Anything else throws `secret_not_allowed`.
  - Values are scrubbed from the output and errors.
- **`fetch(url, init?)`**: `fetch` through the outbound SSRF guard.
  - Private, loopback and link-local addresses are refused (`private_address`), unless `SEPARE_ALLOW_PRIVATE_NETWORK` allows them or the server runs on a loopback public URL.
  - Redirects are not followed, and a call takes 30 s at most.
  - Writes carry `Idempotency-Key`.
  - In a dry run only `GET` and `HEAD` are sent. Other methods throw `dry_run_side_effect`.
- **`email.send({ to, subject, text, html?, replyTo? })`**: sends through the project's [email settings](../../self-hosting/email.md) (sandbox, suppressions, retries).
  - It resolves with the [email log](../../self-hosting/email.md#the-email-log) entry `{ id, status, to, error? }` (source `plugin`).
  - 1 to 20 recipients.
  - A retried step does not send twice.
  - In a dry run it throws `dry_run_side_effect`.
- **`log`**: the plugin's logger. Warnings and errors show up in the plugin's health.
- **`signal`**: aborted when the step times out (`timeoutSeconds`, `step_timeout`) or the run is cancelled (`run_cancelled`). Pass it to `fetch`, and stop work when it fires.
- **`idempotencyKey`**: `runId:stepId[@iteration]:attempt`. It stays the same when a crashed attempt resumes. Send it to APIs that deduplicate.
- **`dryRun`**: true in a dry run, unless the step is in `perform`.
- **`attempt`**: the attempt number (retries).
- **`run`, `automation`, `project`, `dataset`, `step`**: ids only.
- **`context()`**: the [plugin context](context.md#the-plugin-context) (content, llm, store, audit, schema, …), acting as the automation's **run-as credential** in the run's dataset. Reads and writes follow that credential's permissions, validation and history. Writes carry the automation's tag, exactly like the built-in `content.*` and `ai.*` steps.
- **`transactionId`**: a content transaction id derived from `idempotencyKey`. Pass it to `ctx.content.actions(actions, { transactionId })`, so a resumed attempt does not write twice (`transaction_exists`).

**Errors.**

- A throw fails the step with `plugin_step_failed`. The message names the step type, and the details name the plugin and step.
- A plain `Error` counts as a server-side failure (status 502, retried when the step sets `retry`). It is recorded in the plugin's health.
- The step's `onError` (`stop`, `continue`, `goto:<step>`) applies as for built-in steps.
- Nothing a step does can crash the server or other runs.

**Registration.** Definitions are checked when the plugin loads, by `definePlugin` and by the server. An invalid step keeps the whole plugin from loading, with the reason under Settings › Modules & plugins and in the log. `GET /v1/projects/:pid/plugins/:name` lists the types under `provides.automationSteps`.

## Sitemap

`sitemap({ ctx, site, entries })` adjusts what the core sitemap endpoints publish for a site. The endpoints are `GET /p/:pid/v1/routes/:dataset/sitemap.xml` and `…/sitemap`. `entries` are built from the route index, one per URL, with the document behind it:

```js
sitemap({ ctx, site, entries }) {
  // entries: [{ url, id, type, lang, kind, lastModified?, changeFrequency?, priority?, alternates: { languages }, images? }]
  const hidden = new Set(ctx.content.query('*[_id in $ids && hideFromSitemap == true]._id', { ids: entries.map((e) => e.id).filter(Boolean) }, 'published'))
  return { entries: entries.filter((e) => !hidden.has(e.id)), pageSize: 5000 }
},
```

- Return the entries to publish: an array, or `{ entries, pageSize, servedFrom }`. `undefined` keeps them.
- `images` (absolute URLs) become `<image:image>` entries.
- `pageSize` (up to 50,000) sets when `sitemap.xml` becomes a sitemap index. A file is also split before it passes 50 MB.
- `servedFrom` is `"website"` (default: the index points at `<site URL>/sitemap.xml?page=n`) or `"separe"` (the index points at Separe's route).
- Archives get `lastmod` after the hooks: the newest `lastModified` of the listed documents of their type and language.
- The result is computed once per input (content, routing, schema, redirects, plugin settings) and serves every file of the index.
- It may be async. It runs with the caller's permissions (`ctx.content`), only in projects where the plugin is enabled, in load order.
- `kind` says what the URL is: `document`, `archive`, `app` (an app route, `id` null and `type` empty) or `root` (a language root without a front page document: the homepage). Entries a hook adds may leave it out.
- `id`, `type`, `lang` and `kind` are removed from the response, so the JSON keeps Next's `MetadataRoute.Sitemap` shape.
- Private types, fallback pages and previous paths never reach the hook.
- A hook that throws is recorded in the plugin's health and skipped. The sitemap is served without its changes.
- Plugin settings are part of the sitemap's ETag. Per-site values (each plugin's `sites` option) count only for their own site, so a change to one site's values leaves the other sites' sitemaps cached.

The built-in [SEO plugin](../../guides/seo/sitemaps.md#sitemap) uses it for SEO › Sitemap settings.

## File sources

`fileSources` adds the files a plugin keeps to [Attachments](../../guides/images-and-media/other-files-and-privacy.md#attachments) (Media › Attachments, `GET /v1/projects/:pid/files`, the MCP toolset `media`), next to comment attachments and form uploads. They get the same filters, previews, ZIP downloads, copy to the library and activity log.

```js
fileSources: [{
  name: 'contracts',                      // the source id is "<plugin>.<name>": "vault.contracts"
  label: 'Signed contracts',              // the source badge
  description: 'Contracts the vault keeps.',
  deleteRule: 'The contract is removed from the vault.',
  list: async (ctx) => (await ctx.store.list('contract:')).filter((c) => c.dataset === ctx.dataset.name).map((c) => ({
    id: c.id, name: c.file, mimeType: 'application/pdf', size: c.size, createdAt: c.at,
    state: 'live', uploadedBy: c.userId, usedIn: [{ label: c.title }], subjects: [c.signerEmail],
  })),
  read: async (ctx, id) => fetchBytesFromTheVault(id),   // Uint8Array, ArrayBuffer or null
  delete: async (ctx, ids) => removeFromTheVault(ids),   // the ids it deleted
}],
```

- **The shape:** `name`, `label`, `list(ctx)` and `read(ctx, id)`; `description`, `deleteRule` and `delete(ctx, ids)` are optional. Without `delete`, files cannot be deleted from Attachments.
- **Access:** every function runs with the caller's [context](context.md#the-plugin-context) for one dataset (`ctx.dataset`). The server has already checked `files:manage` there. Return only the files the caller may see (`ctx.can`).
- **A file:** `{ id, name, mimeType, size, createdAt, state?, uploadedBy?, usedIn?, subjects? }`.
  - `id`: unique in the source and dataset, up to 200 characters.
  - `state`: `live` (the default), `trashed`, `history`, `pending` or `unused`. Anything else is `live`.
  - `uploadedBy`: a user id (`usr_…`), shown by the people rules; anything else is dropped.
  - `usedIn`: `[{ label, documentId?, documentType? }]`. With a document, the Studio links to it.
  - `subjects`: email addresses the file is about, for the "files of this person" filter.
- **Checked by the server:** names and labels are cut to size and control characters removed. A `mimeType` that is not a plain MIME type becomes `application/octet-stream`. At most 10,000 files per list. `read` hands over at most 50 MB.
- **Served safely:** files are always private (signed URLs or a caller with `files:manage`), with `nosniff` and a sandboxing CSP; only raster images, video, audio and PDFs open inline.
- **Failures:** a function that throws is recorded in the plugin's health. The list then shows no files of that source, and the other sources stay.
- **Storage:** the plugin keeps its own bytes, so they do not count toward the organization's storage quota, and the orphans report does not scan them.
- **The activity log** records deletes (`file.deleted`) and copies (`file.copied_to_library`); the plugin does not need to.
