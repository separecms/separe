---
updated: 2026-12-08
---

# Webhooks reference

The delivery contract of [webhooks](../guides/webhooks.md): what Separe sends, how to verify it and how it retries. To set up a webhook, read the [Webhooks guide](../guides/webhooks.md).

The routes that manage webhooks are in the [HTTP API reference](http-api/automations-and-webhooks.md#webhooks). The JavaScript helpers are in the [SDK reference](sdk/frameworks.md#webhooks-any-framework).

**On this page**

- [Fields](#fields)
- [The request](#the-request)
- [The signature](#the-signature)
- [Verifiers](#verifiers)
- [Retries](#retries)
- [Delivery log and test deliveries](#delivery-log-and-test-deliveries)

## Fields

| Field | Default |
|---|---|
| `name` | `Webhook` |
| `dataset` | the default dataset |
| `url` | required |
| `events` | `published`, `unpublished`, `deleted` |
| `filter` | none |
| `projection` | `{_id, _type, _rev, "slug": slug.current}` |
| `headers` | `{}` |
| `secret` | random |
| `includePrivate` | `false` |
| `debounceSeconds` | `0` |
| `enabled` | `true` |

- **`name`**: the label in the Studio, at most 200 characters.
- **`dataset`**: the one dataset the webhook watches. It is set when the webhook is created; `PATCH` cannot change it (`400`).
- **`url`**: an `http://` or `https://` URL. It must resolve to a public address, or it is refused with `400 private_address`. The exception is a server that allows private addresses ([outbound requests](../self-hosting/security.md#outbound-requests-ssrf)). Redirects are not followed.
- **`events`**: the events that trigger a delivery. Besides the defaults:
  - `submitted`, a form submission ([forms](../guides/forms/submissions.md#notifications-email-and-webhooks));
  - the release events `release.published`, `release.scheduled`, `release.unscheduled`, `release.failed`, `release.archived`, `release.unarchived` and `release.deleted` ([Events](../guides/webhooks.md#events));
  - `schedule.failed`, a single-document schedule that could not run, and `profile.updated`, a changed profile ([Events](../guides/webhooks.md#events)). Their bodies are their own: filters and projections do not apply.
  - the media events `asset.created`, `asset.updated`, `asset.replaced` and `asset.deleted` ([Media events](../guides/webhooks.md#media-events)). The body is `{ _operation, assets: [...] }`; the filter applies to each file, the projection does not.
  - [Comments](../guides/comments.md) send no webhook: they are private and never leave the server. Agents read them over MCP (`list_comments`), and the [activity log](../guides/activity.md) records `comment.created` and `comment.resolved`.
- **`filter`**: a GROQ-lite condition evaluated against the document. [Delta functions](groq-lite.md#delta-functions-webhooks) are allowed. A filter that does not parse is refused with `400 query_parse_error`.
- **`projection`**: the shape of the JSON body. `_operation` is always added. Include `_id` and `_type` when the receiver derives cache tags from the body.
- **`headers`**: extra headers, for example `{ "Authorization": "Bearer …" }` for an endpoint you do not control. An object of up to 20 header names and single-line string values. `content-type`, `host` and the `separe-*` headers are always Separe's own.
  - **Write-only.** The values are encrypted at rest with `SEPARE_SECRET_KEY`, like the signing secret. Responses list only the names (`"headers": ["Authorization"]`), and the Studio shows `Authorization: ••••••`.
  - **Unreadable.** If `SEPARE_SECRET_KEY` changed, `headersError` says so and deliveries go without them. Set them again.
- **`secret`**: the HMAC key for `separe-signature`, 16 to 256 characters. It is returned **once**, in the create or rotate response. It is stored sealed with `SEPARE_SECRET_KEY` ([The signing secret](../guides/webhooks.md#the-signing-secret)). To generate one:

  ```bash
  openssl rand -hex 32
  ```

- **`includePrivate`**: send changes to [private types](../guides/access-control/private-content.md#private-types), such as form submissions and leads, and resolve `->` to private documents in the projection. Without it, they are left out. Subscribing to `submitted` delivers submissions anyway.
- **`debounceSeconds`**: wait this many seconds for more changes, then send one delivery with the body of the last change. A whole number from 0 to 3600; `0` sends every change on its own ([Wait for more changes](../guides/webhooks.md#wait-for-more-changes)).
- **`enabled`**: set to `false` after 50 consecutive failed attempts. A `PATCH` with `{ "enabled": true }` re-enables the webhook and resets the counter and the failing streak (`failingSince`). While a webhook is disabled, its queued deliveries wait and go out once it is enabled again.

### Changing a webhook

`PATCH /v1/projects/:id/hooks/:hookId` changes `name`, `url`, `events`, `filter`, `projection`, `headers`, `includePrivate`, `debounceSeconds` and `enabled`. An empty `filter` or `projection` clears it.

`headers` in a `PATCH` is merged into the saved ones, because a client cannot read the values back:

- a string adds or replaces that header (names are case-insensitive);
- `null` removes one header;
- `"headers": null` removes them all.

```json
{ "headers": { "Authorization": "Bearer new-token", "X-Old": null } }
```

`DELETE` answers `404` for a webhook that does not exist.

### Presets

`POST /v1/projects/:id/hooks` also takes `preset`, for a host's deploy hook ([Rebuild the website: deploy hooks](../guides/webhooks.md#rebuild-the-website-deploy-hooks)). A preset sets `name`, the events `published`, `unpublished` and `deleted`, and `debounceSeconds: 30`. Fields you send win.

- **`vercel`**, **`netlify`**, **`cloudflare-pages`**: send `url`. It must start with `https://api.vercel.com/`, `https://api.netlify.com/` or `https://api.cloudflare.com/`, or the answer is `400 bad_request`.
- **`github-dispatch`**: send `repo` (`owner/name`), `token` and optionally `eventType` (default `separe_publish`) instead of `url`. Separe sets:
  - `url`: `https://api.github.com/repos/<repo>/dispatches`;
  - `headers`: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json` and `X-GitHub-Api-Version: 2022-11-28` (write-only like every header);
  - `projection`: `{"event_type": "<eventType>", "client_payload": {"_id": _id, "_type": _type}}`.

`repo`, `token` and `eventType` without the GitHub preset, or `preset` in a `PATCH`, answer `400 bad_request`.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/hooks" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "preset": "cloudflare-pages",
    "dataset": "production",
    "url": "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/<id>"
  }'
```


## The request

```http
POST /api/revalidate HTTP/1.1
Content-Type: application/json
User-Agent: Separe-Webhooks/1
separe-operation: published
separe-document-id: hello-world
separe-transaction-id: nXfUvyEH95UQQTHTNPsGbR
separe-project-id: 7cr5wa0e
separe-dataset: production
separe-webhook-id: whk_htk7gxmrbcyzdmf88jaa
separe-delivery-id: dlv_5t34ans0dhb7bj3a3761
separe-signature: t=1793953116,v1=f37ef6db366757448a96df99b43e1653841eb35256f83b6bd223b72af80872c3

{"_id":"hello-world","_type":"post","_rev":"nXfUvyEH95UQQTHTNPsGbR","slug":"hello-world","_operation":"published"}
```

Any `2xx` response counts as delivered. Requests time out after 10 seconds, so answer quickly and do slow work asynchronously.

### Headers

- **`separe-operation`**: the body's `_operation`. One of the [events](#fields) (`published`, `unpublished`, `deleted`, `submitted`, a `release.*` or `asset.*` event, `schedule.failed`, `profile.updated`), `alert.fired`, `alert.resolved`, `alert.test` or `test`.
- **`separe-document-id`**: the published document's id.
- **`separe-transaction-id`**: the transaction that made the change.
- **`separe-project-id`**, **`separe-dataset`**: where the change happened. `readWebhook` builds cache tags from the project id unless you pin `projectId`. These headers are not covered by the signature.
- **`separe-webhook-id`**, **`separe-delivery-id`**: the webhook and this delivery. The delivery id is the same on every retry.
- **`separe-signature`**: see [The signature](#the-signature).

### Body

The body is the projection result plus `_operation`.

- When the filter or projection fails to evaluate, the delivery is still sent, with `_id`, `_type` and an `_error` field.
- Release events send `{ _operation, release, documents }`.
- Analytics alerts send an `alert` object.
- Media events send `{ _operation, assets }`.
- Filters and projections do not apply to release events, `schedule.failed`, `profile.updated` and alerts. For media events the filter applies to each file, the projection does not.

## The signature

```text
separe-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>
```

To verify it:

1. Compute the HMAC over the **raw** request body, before any JSON parsing. Frameworks that parse the body first change its bytes.
2. Reject timestamps more than five minutes from your clock. This stops replays.
3. Compare in constant time: `timingSafeEqual`, `hmac.compare_digest`, `hash_equals` or `MessageDigest.isEqual`.
4. Accept any of several `v1=` values. The SDK verifier does, which allows rotating secrets.

## Verifiers

### JavaScript

Use the helpers from `separe/webhooks`. They use Web Crypto, so they run in Node, Deno, Bun, edge runtimes and Cloudflare Workers.

```ts
import { readWebhook, verifySepareSignature } from 'separe/webhooks'

// Verifies the raw body, parses it and returns the cache tags the delivery touches
const hook = await readWebhook(request, { secret, projectId })

// The check alone
const ok = await verifySepareSignature(rawBody, header, secret)
```

- **Next.js**: use `createRevalidateHandler` from `separe/next/revalidate` ([SDK reference](sdk/frameworks.md#revalidation-webhook-handler)).
- **Outside Next.js**: import from `separe/webhooks`. `separe/next/revalidate` holds a lazy `import('next/cache')` that Vite-based builds fail to resolve.
- **Node without a framework**: pass the raw bytes and verify before `JSON.parse`. In Express, add `express.raw({ type: 'application/json' })` to the webhook route:

  ```ts
  app.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    const ok = await verifySepareSignature(req.body, req.headers['separe-signature'], secret)
    // …
  })
  ```

### Python

```python
from __future__ import annotations  # for "str | None" on Python 3.9
import hashlib, hmac, os, time

def verify(raw_body: bytes, header: str | None, secret: str, tolerance: int = 300) -> bool:
    if not header:
        return False
    parts = dict(p.split("=", 1) for p in header.split(","))
    t = parts.get("t", "")
    if not t.isdigit() or abs(time.time() - int(t)) > tolerance:
        return False
    expected = hmac.new(secret.encode(), t.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))

# Flask: verify(request.get_data(), request.headers.get("separe-signature"), os.environ["SEPARE_WEBHOOK_SECRET"])
```

The raw body in common frameworks:

- **Flask**: `request.get_data()`
- **FastAPI**: `await request.body()`
- **Django**: `request.body`

### PHP

```php
function separe_verify(string $rawBody, ?string $header, string $secret, int $tolerance = 300): bool {
    if (!$header) return false;
    parse_str(str_replace(',', '&', $header), $parts);
    if (!isset($parts['t'], $parts['v1']) || abs(time() - (int) $parts['t']) > $tolerance) return false;
    $expected = hash_hmac('sha256', $parts['t'] . '.' . $rawBody, $secret);
    return hash_equals($expected, $parts['v1']);
}

$ok = separe_verify(file_get_contents('php://input'), $_SERVER['HTTP_SEPARE_SIGNATURE'] ?? null, getenv('SEPARE_WEBHOOK_SECRET'));
```

In Laravel:

- pass `$request->getContent()` and `$request->header('separe-signature')`;
- put the route in `routes/api.php`, which has no CSRF middleware ([PHP and Laravel](../guides/frameworks/other-languages.md#php-and-laravel)).

### Swift

For a server in Swift (Vapor, Hummingbird):

```swift
import Foundation
import CryptoKit // Linux and Vapor: `import Crypto` (swift-crypto) has the same API

/// Verifies `separe-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>`.
func verifySepareSignature(rawBody: Data, header: String?, secret: String, tolerance: TimeInterval = 300) -> Bool {
    guard let header else { return false }
    var timestamp = "", signatures: [String] = []
    for part in header.split(separator: ",") {
        let pair = part.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        guard pair.count == 2 else { continue }
        if pair[0] == "t" { timestamp = pair[1] } else if pair[0] == "v1" { signatures.append(pair[1].lowercased()) }
    }
    guard let t = TimeInterval(timestamp), abs(Date().timeIntervalSince1970 - t) <= tolerance else { return false }
    let key = SymmetricKey(data: Data(secret.utf8))
    for signature in signatures {
        guard let given = Data(hexString: signature) else { continue }
        // isValidAuthenticationCode compares in constant time.
        if HMAC<SHA256>.isValidAuthenticationCode(given, authenticating: Data("\(timestamp).".utf8) + rawBody, using: key) { return true }
    }
    return false
}

extension Data {
    init?(hexString: String) {
        guard hexString.count % 2 == 0 else { return nil }
        var bytes = [UInt8]()
        var index = hexString.startIndex
        while index < hexString.endIndex {
            let next = hexString.index(index, offsetBy: 2)
            guard let byte = UInt8(hexString[index..<next], radix: 16) else { return nil }
            bytes.append(byte)
            index = next
        }
        self.init(bytes)
    }
}
```

### Kotlin

For a JVM server (Spring Boot, Ktor):

```kotlin
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.math.abs

/** Verifies `separe-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>`. */
fun verifySepareSignature(rawBody: ByteArray, header: String?, secret: String, toleranceSec: Long = 300): Boolean {
    if (header == null) return false
    val parts = header.split(",").mapNotNull { p -> p.split("=", limit = 2).takeIf { it.size == 2 }?.let { it[0].trim() to it[1].trim() } }
    val t = parts.firstOrNull { it.first == "t" }?.second?.toLongOrNull() ?: return false
    if (abs(System.currentTimeMillis() / 1000 - t) > toleranceSec) return false
    val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(secret.toByteArray(), "HmacSHA256")) }
    val expected = mac.doFinal("$t.".toByteArray() + rawBody).joinToString("") { "%02x".format(it) }.toByteArray()
    return parts.filter { it.first == "v1" }.any { MessageDigest.isEqual(it.second.lowercase().toByteArray(), expected) }
}
```

Read the body as bytes before any JSON binding:

- **Spring**: `@RequestBody body: ByteArray`
- **Ktor**: `call.receive<ByteArray>()`

## Retries

A failed delivery is tried up to six times, on this schedule:

| Attempt | Delay after the previous failure |
|---|---|
| 1 | immediately |
| 2 | 30 seconds |
| 3 | 2 minutes |
| 4 | 10 minutes |
| 5 | 1 hour |
| 6 | 6 hours |

- After the sixth failed attempt (about seven hours), the delivery is `failed`.
- A webhook whose deliveries have failed for 24 hours (at least two failed attempts a day or more apart, and no success between) emails the project's admins once per failing streak: its name, since when, the attempts and the last HTTP status, never its URL, headers or secret ([Webhook failing](emails.md#webhook-failing)). The link opens its deliveries (`?hook=<id>`). Each admin can turn it off in Account › Notifications (**Failing webhooks**). `failingSince` on the webhook says when the streak began.
- After 50 consecutive failed attempts, the webhook is disabled. Re-enable it in the Studio, or with this request:

  ```http
  PATCH /v1/projects/:id/hooks/:hookId
  Content-Type: application/json

  { "enabled": true }
  ```

- When the signing secret cannot be decrypted (`SEPARE_SECRET_KEY` changed), deliveries fail rather than go out unsigned.
- With `debounceSeconds`, a new delivery waits that long before its first attempt.

Deliveries are queued in an outbox table **in the same transaction** as the content change. So every committed change has its deliveries, and a failed write leaves none behind.

A worker in the server process sends due deliveries every 2 seconds. Queued deliveries survive restarts.

The worker claims each delivery before it sends it, with a lease of 5 minutes. So several server processes on one database never send a delivery twice. When a process dies, another one takes the delivery once the lease runs out.

Finished deliveries (`succeeded` or `failed`) are deleted 30 days after they finished, with their bodies. Queued ones are kept until they are sent.

## Delivery log and test deliveries

### Delivery log

Open **Deliveries** in the Studio, or send:

```http
GET /v1/projects/:id/hooks/:hookId/deliveries
```

The answer is a [paged list](http-api.md#paged-lists), `{ deliveries, page, pageSize, total, … }`, newest first, 50 per page. Each delivery looks like this:

```json
{
  "id": "dlv_…",
  "webhookId": "whk_…",
  "webhookName": "Vercel",
  "transactionId": "…",
  "documentId": "hello-world",
  "operation": "published",
  "status": "succeeded",
  "attempts": 1,
  "nextAttemptAt": null,
  "lastStatus": 200,
  "lastError": null,
  "lastResponse": "ok",
  "createdAt": "…",
  "completedAt": "…"
}
```

- `status` is `pending`, `succeeded` or `failed`. It is `pending` while retries are left.
- `nextAttemptAt` is when a `pending` delivery goes out: after a failure, or at the end of its wait (`debounceSeconds`).
- `lastResponse` is the start of the receiver's last answer (up to 1 KB), shown under a failed delivery in the Studio.
- It takes `page`, `pageSize`, `sort` (`time`, `status`, `attempts`, `document`) and `order`.

The deliveries of every webhook of the project, newest first, are one request away. The dashboard's **Webhook deliveries** card reads them:

```http
GET /v1/projects/:id/hooks/deliveries?pageSize=10
```

It takes the same paging parameters and needs `admin`.

To re-queue a delivery now, or send a waiting one at once:

```http
POST /v1/projects/:id/hooks/deliveries/:deliveryId/retry
```

### Test deliveries

Click **Send test** in the Studio, or send:

```http
POST /v1/projects/:id/hooks/:hookId/test
```

Separe sends this signed body at once:

```json
{"_id":"test","_type":"separe.test","_operation":"test"}
```

The answer is the receiver's status, `{ "status": 200 }`, or `{ "status": 0, "error" }` when the request failed. `readWebhook` and `createRevalidateHandler` accept the test body.
