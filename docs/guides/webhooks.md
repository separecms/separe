---
updated: 2026-12-23
---

# Webhooks

Webhooks tell other systems when published content changes, so they can rebuild a static site, revalidate Next.js pages, purge a CDN or notify a chat channel. This page shows how to create one, rebuild a site with a deploy hook, filter it and verify its signature. Every field, header, verifier and retry is listed in the [Webhooks reference](../reference/webhooks.md).

In the Studio: [Publish, unpublish and take back changes](../manual/publish.md).

Separe sends a signed HTTP POST for every published, unpublished or deleted document that matches your filter, and retries failed deliveries. Webhooks can also report form submissions, releases and analytics alerts.

**On this page**

- [Creating a webhook](#creating-a-webhook)
  - [Private addresses](#private-addresses)
  - [The signing secret](#the-signing-secret)
- [Rebuild the website: deploy hooks](#rebuild-the-website-deploy-hooks)
- [Wait for more changes](#wait-for-more-changes)
- [Events](#events)
- [Filter and projection](#filter-and-projection)
- [Verifying signatures](#verifying-signatures)
- [Retries and failures](#retries-and-failures)
- [Testing and debugging](#testing-and-debugging)
- [Recipes](#recipes)

## Creating a webhook

1. In the Studio, open **Settings › API › Webhooks › New webhook**. Or use the API (permission `admin`), or `call_api` over MCP:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/hooks" \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{
       "name": "Next.js revalidate",
       "dataset": "production",
       "url": "https://www.example.com/api/revalidate",
       "events": ["published", "unpublished", "deleted"],
       "filter": "_type in [\"post\", \"page\"]",
       "projection": "{_id, _type, \"slug\": slug.current}"
     }'
   ```

   The answer (`201`):

   ```text
   {
     "hook": { "id": "whk_…", …, "secretHint": "gPDf", "secretSet": true },
     "secret": "nFKb8V3t…gPDf"
   }
   ```

2. Copy the `secret` into the receiving service right away. It is shown only once ([The signing secret](#the-signing-secret)). The framework guides call it `SEPARE_WEBHOOK_SECRET`.
3. Click **Send test** to check the receiver ([Testing and debugging](#testing-and-debugging)).

What else to know:

- Each webhook watches one dataset.
- `headers` adds request headers, for an endpoint you do not control. In the Studio, write one `Name: value` per line. The values are encrypted and never shown again: the webhook lists only the names. To change one, send it again; **Remove** deletes a saved header.
- To change a webhook later, click its pencil icon (**Edit webhook**), or send `PATCH /v1/projects/:id/hooks/:hookId`. Everything except the dataset and the secret can change.
- Changes to documents of [private types](access-control/private-content.md#private-types) are left out, and projections dereference private documents to `null`. To include them, set `includePrivate: true` (**Include private documents** in the Studio). Subscribing to `submitted` is enough for form submissions.
- [Private fields](access-control/private-content.md#private-fields) are left out of the payload the same way, also for public documents. `includePrivate: true` delivers them.
- [Private documents](access-control/private-content.md#private-documents) of public types are left out the same way. A published document that becomes private reaches hooks without private data as `unpublished`, with its last public version, so the website can drop it. One that becomes public arrives as a new document.

The [fields table](../reference/webhooks.md#fields) has every default.

> [!NOTE]
> Webhook URLs must resolve to public addresses, or the answer is `400 private_address`. See [Private addresses](#private-addresses).

### Private addresses

- On a local instance (`SEPARE_PUBLIC_URL` on `localhost`), private addresses are allowed. `http://localhost:3000/api/revalidate` works in development.
- In production, if your site runs on the same private network (for example another Docker container), allow private addresses:

  ```bash
  SEPARE_ALLOW_PRIVATE_NETWORK=1
  ```

- Webhooks do not follow redirects.

See [Security: outbound requests](../self-hosting/security.md#outbound-requests-ssrf).

### The signing secret

Without `secret`, Separe generates one. To choose your own, send at least 16 random characters:

```bash
openssl rand -hex 32
```

The secret is shown **once**, in the create response. Every other response has `"secret": null`, `"secretSet": true` and `secretHint`, the last four characters. With the hint you can tell which secret a receiver has.

**Storage.** The secret is stored sealed with `SEPARE_SECRET_KEY` (AES-256-GCM). Without the key it is stored as plain text. Plain-text secrets are sealed when the server starts with the key set. If the key changes, the list shows `secretError` and deliveries fail, because nothing is sent unsigned. Then rotate the secret.

**Rotate a lost or leaked secret** in one of these ways:

- **Rotate** in the Studio.
- Over HTTP, with `{}` for a random secret or `{ "secret": "…" }`:

  ```http
  POST /v1/projects/:id/hooks/:hookId/secret
  ```

- `call_api` over MCP, with `confirm: true`.

The new secret is returned once and used immediately, so update the receiver at the same time. Deliveries it rejects in between are retried. `PATCH` cannot change the secret (`400`).

## Rebuild the website: deploy hooks

A static website rebuilds when its host gets a request on a deploy hook URL. In Separe, a deploy hook is a webhook. A preset fills in what each host needs.

1. Create the deploy hook in your host:
   - **Vercel:** Project › Settings › Git › Deploy Hooks.
   - **Netlify:** Site configuration › Build & deploy › Build hooks.
   - **Cloudflare Pages:** Workers & Pages › your project › Settings › Builds › Deploy hooks.
2. In the Studio, open **Settings › API › Webhooks › New webhook**.
3. Under **Send to**, pick the host, for example **Vercel deploy hook**.
4. Paste the URL and click **Create webhook**.

The preset names the webhook, picks the events `published`, `unpublished` and `deleted`, and waits 30 seconds for more changes ([Wait for more changes](#wait-for-more-changes)). Separe checks that the URL belongs to the host you picked.

Over the API (permission `admin`, or `call_api` over MCP), send `preset` and the URL:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/hooks" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "preset": "vercel",
    "dataset": "production",
    "url": "https://api.vercel.com/v1/integrations/deploy/prj_…/…"
  }'
```

The presets are `vercel`, `netlify`, `cloudflare-pages` and `github-dispatch`. Any field you send wins over the preset, for example `"debounceSeconds": 60` or a `filter`.

### GitHub Actions

GitHub builds the site in a workflow that runs on a `repository_dispatch` event.

1. Create a fine-grained token on GitHub for the repository, with **Contents: read and write**.
2. Pick **GitHub Actions deploy hook** under **Send to**.
3. Enter the repository (`owner/name`) and the token. The event type is optional (default `separe_publish`).

Over the API:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/hooks" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "preset": "github-dispatch",
    "dataset": "production",
    "repo": "acme/website",
    "token": "github_pat_…",
    "eventType": "separe_publish"
  }'
```

Separe sends `POST https://api.github.com/repos/acme/website/dispatches` with the token in the `Authorization` header (stored encrypted, never shown again) and this body:

```json
{
  "event_type": "separe_publish",
  "client_payload": { "_id": "post-1", "_type": "post" },
  "_operation": "published"
}
```

The workflow listens to it:

```yaml
on:
  repository_dispatch:
    types: [separe_publish]
```

### See what was sent

- The project dashboard has a **Webhook deliveries** card for admins: the last deliveries of every webhook, what waits and what failed.
- **Deliveries** on a webhook's card lists all of them. A delivery that waits has **Send now**.
- Agents and scripts read the same list:

  ```http
  GET /v1/projects/:id/hooks/deliveries
  ```

## Wait for more changes

Publishing ten documents in a minute should start one build, not ten. Set `debounceSeconds` (**Wait for more changes** in the Studio):

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/hooks/$HOOK" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "debounceSeconds": 30 }'
```

How it works:

- A change starts the wait. A change during the wait replaces the waiting delivery and starts the wait again.
- When nothing changed for that long, one delivery goes out with the body of the last change.
- A delivery that is already being sent is never changed. The next change starts a new delivery.
- `0` (the default) sends every change on its own. The longest wait is 3600 seconds.
- **Send now** on a waiting delivery (or `POST /v1/projects/:id/hooks/deliveries/:deliveryId/retry`) sends it at once.

Use a wait for deploy hooks and chat notifications. Do not use one for cache revalidation by document: only the last change's body is sent.

## Events

Events are counted per **published** document. The Studio names them in words (`release.published` is **Release published**, `submitted` is **Form submitted**); the event name is in the tooltip and in every payload.

| Event | Fires when | Document for filter and projection |
|---|---|---|
| `published` | A published document was created or replaced | The new version |
| `unpublished` | The published document was removed and a draft remains | The last published version |
| `deleted` | The published document was removed and no draft remains | The last published version |

A published document is created or replaced by a publish, or by a mutation on a published id.

- Draft writes never fire webhooks. Changes to the media library fire the [media events](#media-events), for webhooks that subscribe to them.
- A request that publishes five documents produces five deliveries.
- `submitted` fires for each new [form submission](forms/submissions.md#notifications-email-and-webhooks).

### Which changes fire events

Every write that changes a published document fires, whoever or whatever makes it:

- the Studio, the HTTP API (`data/mutate`, `data/actions`), MCP tools, agents and the AI assistant;
- plugins (`ctx.content`) and automations (content steps);
- scheduled publishing and published [releases](releases.md);
- restoring a published document from the [Trash](drafts-and-publishing/trash.md);
- [visibility changes](access-control/private-content.md#private-documents) of a document;
- moving pages in a [page tree](content-modeling.md#page-trees), taxonomy terms and bulk edits;
- [document imports](../self-hosting/backups-and-migration.md#move-documents-to-another-project) published with `as=published`, field migrations (`rename-field`) and dataset promotion;
- [Submissions](forms/submissions.md#other-events): status changes and deletions of submissions, for webhooks with private documents only.

Some changes need a switch, or never fire:

- **Dataset imports and snapshot restores** fire only with `notify` (`?notify=1`, `{ "notify": true }`). Without it, a large import does not flood your receivers. Rebuild the site afterwards.
- **Dataset promotion** fires by default. Send `notify: false` to skip it.
- **Drafts and release versions** never fire. Files fire only the [media events](#media-events), never `published` or `deleted`.
- **The dictionary and the redirects** fire `published` with a stand-in document (`separe.dictionary`, `separe.redirects`), so a site can revalidate them. A filter on `_type` leaves them out.

[Live content](live-content.md) streams hear about every one of these changes too, drafts and assets included.

**Release events.** A webhook can also subscribe to [release events](releases.md#webhooks-and-cache-invalidation): `release.published`, `release.scheduled`, `release.unscheduled`, `release.failed`, `release.archived`, `release.unarchived` and `release.deleted`. Their body names the release and its documents (`{ _operation, release, documents }`). Filters and projections do not apply to them. Publishing a release also fires `published` or `unpublished` for each of its documents.

**Schedule and profile events.** These events are not about one published document. Their body is their own, and filters and projections do not apply to them.

- `schedule.failed`: a [single-document schedule](releases.md#scheduling-one-document) could not run. The body names the schedule, its document and the error (`{ _operation, schedule, document, error }`). A private document is named only to webhooks with private data. The person who scheduled it also finds it in [Tasks](ai-agents.md#tasks).
- `ai.run.succeeded`, `ai.run.failed`, `ai.run.waiting`: a [custom agent's](custom-agents.md#notifications-and-webhooks) background run in the dataset finished, failed (also: stopped at a limit, named in `stopped`) or waits for a person. The body never holds the task or the agent's answer. `approval` is there only on `ai.run.waiting`:

  ```text
  {
    _operation,
    run: {
      id, agent: { id, slug, name }, status, trigger, dataset,
      parentRunId, rootRunId, depth, dryRun,
      costUsd, writes, proposals, error, stopped, createdAt, finishedAt
    },
    approval?: { id, tool, reason, expiresAt }
  }
  ```

  A run another agent [delegated to](custom-agents.md#delegation) names its `parentRunId`, the top-level `rootRunId` and its `depth`; for other runs they are `null` and `0`.

- `profile.updated`: a [profile](profiles.md#webhooks) the project's website may read changed. The body names the profile and the fields that changed, never their values (`{ _operation, projectId, profile: { _id, slug, public }, changed, updatedAt }`). It goes to the subscribed webhooks of every dataset of the project.

In the Studio they are under **Schedule and profile events** in the webhook dialog.

### Media events

Four events report changes to the [media library](images-and-media.md) of the webhook's dataset. Use them to purge a CDN when a file changes, to sync a search index or an external DAM, or to post new uploads to a chat.

- `asset.created`: a file was uploaded or imported, or restored from the Trash.
- `asset.updated`: its metadata changed (title, alt text, tags, credit, focal point, …).
- `asset.replaced`: a [replace](images-and-media/library.md#replacing-a-file) or a [version restore](images-and-media/library.md#versions) made a file the new one in use.
- `asset.deleted`: a file was deleted or moved to the Trash.

The body lists the files, one entry each:

```json
{
  "_operation": "asset.replaced",
  "assets": [{
    "_id": "image-5c85…-1200x800-png",
    "_type": "separe.imageAsset",
    "_rev": "…",
    "assetId": "5c85…",
    "originalFilename": "logo-2026.png",
    "mimeType": "image/png",
    "extension": "png",
    "size": 48211,
    "url": "https://cms.example.com/images/k3v9x2ab/production/5c85…-1200x800.png",
    "title": "Logo",
    "tags": ["brand"],
    "dimensions": { "width": 1200, "height": 800, "aspectRatio": 1.5 },
    "previous": {
      "_id": "image-0b76…-1200x800-png",
      "url": "https://cms.example.com/images/…/0b76…-1200x800.png",
      "deleted": false
    },
    "documents": [{ "_id": "home", "_type": "page", "draft": false }]
  }]
}
```

- `asset.updated` adds `changed`: the names of the changed fields, never their values.
- `asset.replaced` adds `previous` (the file it replaced; `deleted` when the replace removed it) and `documents` (the documents that now use the new file). A restore adds `restored: true`.
- **One delivery per change.** A bulk edit of 40 files, or a bulk delete, is one delivery that lists them. A replace is one `asset.replaced`, not an upload plus edits. A replace that deletes the old file also sends `asset.deleted` for it.
- **The filter applies to each file**, with `before()`, `after()` and `delta::*`: `"press" in tags && delta::changedAny(tags)` sends only files that just got the `press` tag. Files the filter leaves out are not listed; with none left, nothing is sent.
- **The projection does not apply.** The body is always the one above.
- **Private files** ([private files of the library](images-and-media/private-files.md), form uploads, files of private documents) reach only webhooks with private data, marked `private: true`. Other webhooks hear `asset.deleted` when a file of the library becomes private, and `asset.created` when it becomes public.
- **Documents of private types** in `documents` are named only to them too.
- **Signing, retries and waiting** work as for document events. `separe-document-id` is the first file's id.

In the Studio they are under **Media events** in the webhook dialog. [Automations](automations/flows.md#triggers) have their own trigger for new files, `asset.uploaded`.

**Alert events.** A webhook picked as an [analytics alert](../self-hosting/analytics.md#alerts) channel also receives `alert.fired`, `alert.resolved` and `alert.test` deliveries with an `alert` object. That happens regardless of its events, filter and projection.

## Filter and projection

Both are GROQ-lite, evaluated against the single document. Dereferences work against the published content.

```text
filter:      _type == "post" && defined(slug.current)
filter:      _type in ["post", "page"] && !(_id in ["home"])
projection:  {_id, _type, "slug": slug.current, "author": author->name}
projection:  {"text": "Published: " + title}
```

- The body is the projection result plus `_operation`.
- If the filter or projection fails to evaluate, the delivery is still sent, with `_id`, `_type` and an `_error` field. Mistakes are then visible in the receiver.
- A query that does not parse is refused when the webhook is saved (`400 query_parse_error`).

### Filter on what changed

A filter can compare the published document before and after the change with [delta-GROQ](../reference/groq-lite.md#delta-functions-webhooks). The hook then fires only for the changes it cares about:

```text
// Title edits, and every create or delete
filter:      _type == "post" && delta::changedAny(title)

// URLs may have changed
filter:      _type in ["post", "page"] && delta::changedAny((slug, parent))

// Skip stock-only updates
filter:      _type == "product" && !delta::changedOnly(stock)

// First publish only
filter:      delta::operation() == "create"

projection:  {
  _id,
  "operation": delta::operation(),
  "oldSlug": before().slug.current,
  "newSlug": after().slug.current
}
```

- `before()` is `null` on the first publish. `after()` is `null` on `unpublished` and `deleted`.
- `delta::operation()` is `create`, `update` or `delete`.
- A selector is a path or a tuple of paths: `title`, `slug.current`, `(title, slug)`, `items[].price`.
- `delta::changedOnly()` ignores `_rev` and `_updatedAt`.
- Form submissions (`submitted`) are creates, so `before()` is `null`.

## Verifying signatures

Every delivery carries a `separe-signature` header:

```text
separe-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>
```

Verify it against the **raw** body, before parsing JSON. Reject timestamps more than five minutes old.

- **JavaScript**: the SDK does it. `readWebhook` from `separe/webhooks` verifies, parses and returns the cache tags the delivery touches. The route for each framework is in [Connect any frontend: caching and revalidation](frontend-integration.md#caching-and-revalidation).
- **Next.js**: `createRevalidateHandler` from `separe/next/revalidate`.
- **Other languages**: verifiers for Node without a framework, Python, PHP, Swift and Kotlin, and the raw-body rules of their frameworks, are in the [Webhooks reference](../reference/webhooks.md#verifiers).

## Retries and failures

- Deliveries are queued in the same transaction as the content change, and survive restarts.
- Several server processes on one database share the queue safely. A process claims a delivery before it sends it, so no delivery goes out twice.
- Any `2xx` counts as delivered.
- Requests time out after 10 seconds. Answer quickly, and do slow work asynchronously.
- A failed delivery is retried five times over about seven hours, then marked `failed`.
- After 50 consecutive failed attempts, the webhook is disabled, and the Studio says so on its card. Re-enable it in the Studio, or with `PATCH` and `{ "enabled": true }`.
- While a webhook is disabled, its queued deliveries wait. They go out when it is enabled again.
- Finished deliveries are deleted after 30 days.

The schedule is in [Retries](../reference/webhooks.md#retries).

## Testing and debugging

- **Send test** in the Studio sends a signed `separe.test` body right away and returns the receiver's status. Over HTTP:

  ```http
  POST /v1/projects/:id/hooks/:hookId/test
  ```

- **Deliveries** in the Studio lists the deliveries with their status, attempts, last error and the receiver's answer ([the log](../reference/webhooks.md#delivery-log-and-test-deliveries)). Over HTTP:

  ```http
  GET /v1/projects/:id/hooks/:hookId/deliveries
  ```

- **Retry** re-queues one delivery:

  ```http
  POST /v1/projects/:id/hooks/deliveries/:deliveryId/retry
  ```

- During local development, point the webhook at `http://localhost:3000/...`. The server sends it from its own machine.

## Recipes

**Revalidate a site's cache.** See [Connect any frontend: caching and revalidation](frontend-integration.md#caching-and-revalidation) and [Next.js: cache tags and revalidation](frameworks/nextjs.md#cache-tags-and-revalidation).

**Rebuild a static site** on Vercel, Netlify, Cloudflare Pages or GitHub Actions: use a preset ([Rebuild the website: deploy hooks](#rebuild-the-website-deploy-hooks)).

```json
{ "preset": "netlify", "dataset": "production", "url": "https://api.netlify.com/build_hooks/<id>" }
```

- The preset waits 30 seconds for more changes, so a burst of publishes is one build.
- The body always includes `_operation` next to your projection. Check the target's documentation if it validates strictly.

**Chat notification** for new posts only:

```json
{
  "name": "Slack",
  "dataset": "production",
  "url": "https://hooks.slack.com/services/…",
  "events": ["published"],
  "filter": "_type == \"post\"",
  "projection": "{\"text\": \"Published: \" + title}"
}
```
