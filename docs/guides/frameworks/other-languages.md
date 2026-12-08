---
updated: 2026-12-08
---

# Mobile apps and other languages

Read Separe content from any language: an iOS or Android app, a Laravel or Django site, a Go service, a build script. This page shows the HTTP calls the JavaScript SDK makes for you, with tested examples in Python, PHP, Swift and Kotlin.

The concepts are explained in [Connect any frontend](../frontend-integration.md). Webhook verifiers for these languages are in the [Webhooks reference](../../reference/webhooks.md#verifiers).

To add Separe to a site that already runs, read [Add Separe to an existing website](../../getting-started/existing-website.md) too. It covers the schema in the site's repository, URLs and redirects, the content import and going live.

**On this page**

- [The calls you need](#the-calls-you-need)
- [Python](#python)
- [PHP and Laravel](#php-and-laravel)
- [Swift (iOS, macOS, server)](#swift-ios-macos-server)
- [Kotlin (Android, JVM)](#kotlin-android-jvm)
- [Images](#images)
- [Portable Text](#portable-text)
- [Live updates](#live-updates)
- [Drafts and previews](#drafts-and-previews)

## The calls you need

Start with one query. Parameters are JSON, so a string is sent with its quotes.

The request:

```bash
curl -G "https://cms.example.com/p/7cr5wa0e/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post" && _lang == $lang]{ title, "slug": slug.current }' \
  --data-urlencode '$lang="en"'
```

The response:

```text
{ "query": "…", "result": [{ "title": "Hello world", "slug": "hello-world" }, …], "ms": 0.4, "cacheTags": […] }
```

These are the calls an app or a site needs:

- **Query**: published content by default.

  ```http
  GET /p/:projectId/v1/data/query/:dataset?query=<GROQ-lite>&$<param>=<JSON>&perspective=published
  ```

- **Long query**: `POST` to the same path, with a JSON body. The response is the same.

  ```text
  { "query", "params", "perspective" }
  ```

- **Image**: resized, cropped and re-encoded by the parameters.

  ```http
  GET /images/:projectId/:dataset/<sha1>-<w>x<h>.<ext>?w=&h=&fit=&fm=&q=&rect=
  ```

- **Image URL with crop and hotspot**: let the query build it. The result holds the URL as a string.

  ```groq
  separe::imageUrl(mainImage, { "w": 800, "h": 600 })
  ```

- **Live changes**: Server-Sent Events with `change` events that carry cache tags and document ids.

  ```http
  GET /p/:projectId/v1/data/live/:dataset
  ```

- **URL lookup**: the document at a path, with redirects and alternates.

  ```http
  GET /p/:projectId/v1/routes/:dataset/resolve?path=/blog/hello-world
  ```

- **Parameters** are JSON. A string is sent with its quotes (`$lang="en"`), a number without (`$limit=10`).
- **Tokens.** Anonymous requests read published content of public datasets. Everything else needs `Authorization: Bearer <token>`.
- **Errors** are JSON with a stable `code`, a `message` and often a `hint`.

Every route is in the [HTTP API reference](../../reference/http-api.md).

## Python

Standard library only:

```python
from __future__ import annotations

import json
import os
import urllib.parse
import urllib.request

SEPARE_URL = os.environ.get("SEPARE_URL", "http://localhost:4400")
PROJECT_ID = os.environ["SEPARE_PROJECT_ID"]
DATASET = os.environ.get("SEPARE_DATASET", "production")


def query(
    groq: str,
    params: dict | None = None,
    token: str | None = None,
    perspective: str = "published",
):
    """Run a GROQ-lite query and return its result."""
    args = {"query": groq, "perspective": perspective}
    for name, value in (params or {}).items():
        args[f"${name}"] = json.dumps(value)  # parameters are JSON values
    base = f"{SEPARE_URL}/p/{PROJECT_ID}/v1/data/query/{DATASET}"
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    request = urllib.request.Request(f"{base}?{urllib.parse.urlencode(args)}", headers=headers)
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)["result"]


POSTS = (
    '*[_type == "post" && _lang == $lang] | order(publishedAt desc)'
    '{ title, "slug": slug.current }'
)
posts = query(POSTS, {"lang": "en"})
```

`requests` or `httpx` work the same way, with `params=args` and `.json()["result"]`.

A webhook route verifies the raw body with [`verify()`](../../reference/webhooks.md#python), then clears your cache. In Django, call `cache.delete_many(...)`. A tag-aware cache drops `separe:<projectId>:type:<_type>` and `separe:<projectId>:doc:<_id>`. For images, see [Images](#images).

## PHP and Laravel

Plain PHP, with no extensions beyond the defaults:

```php
<?php
function separe_query(
    string $groq,
    array $params = [],
    ?string $token = null,
    string $perspective = 'published',
): mixed {
    $base = getenv('SEPARE_URL') ?: 'http://localhost:4400';
    $dataset = getenv('SEPARE_DATASET') ?: 'production';
    $url = sprintf('%s/p/%s/v1/data/query/%s', $base, getenv('SEPARE_PROJECT_ID'), $dataset);
    $args = ['query' => $groq, 'perspective' => $perspective];
    foreach ($params as $name => $value) {
        $args['$' . $name] = json_encode($value); // parameters are JSON values
    }
    $context = stream_context_create(['http' => [
        'header' => $token ? "Authorization: Bearer $token\r\n" : '',
        'ignore_errors' => true,
        'timeout' => 10,
    ]]);
    $body = json_decode(file_get_contents($url . '?' . http_build_query($args), false, $context), true);
    if (!array_key_exists('result', $body ?? [])) {
        throw new RuntimeException($body['error']['message'] ?? 'Separe query failed');
    }
    return $body['result'];
}

$posts = separe_query(
    '*[_type == "post" && _lang == $lang] | order(publishedAt desc){ title, "slug": slug.current }',
    ['lang' => 'en'],
);
```

In Laravel, the HTTP client does the same, and the cache keeps results until a webhook clears them:

```php
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;

$posts = Cache::rememberForever('separe:posts:en', fn () => Http::baseUrl(config('services.separe.url'))
    ->get('/p/' . config('services.separe.project') . '/v1/data/query/production', [
        'query' => '*[_type == "post" && _lang == $lang] | order(publishedAt desc)'
            . '{ title, "slug": slug.current }',
        '$lang' => json_encode('en'),
    ])->throw()->json('result'));
```

The webhook route belongs in `routes/api.php`, which has no CSRF middleware. `separe_verify()` is in the [Webhooks reference](../../reference/webhooks.md#php):

```php
// routes/api.php
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Route;

Route::post('/separe/webhook', function (Request $request) {
    $secret = config('services.separe.webhook_secret');
    if (!separe_verify($request->getContent(), $request->header('separe-signature'), $secret)) {
        abort(401);
    }
    if ($request->json('_type') === 'post') Cache::forget('separe:posts:en');
    return response()->json(['ok' => true]);
});
```

Keep the token and secrets in `.env` and `config/services.php`, never in Blade views or JavaScript.

## Swift (iOS, macOS, server)

An app reads published content of a public dataset without a token:

```swift
import Foundation

struct PostCard: Decodable {
    let title: String
    let slug: String
    let imageUrl: String?
}

struct QueryResponse<Result: Decodable>: Decodable {
    let result: Result
}

/// Runs a GROQ-lite query against the published perspective of a public dataset (no token in the app).
func separeQuery<Result: Decodable>(
    _ groq: String,
    params: [String: Any] = [:],
    as type: Result.Type
) async throws -> Result {
    let base = "https://cms.example.com/p/7cr5wa0e/v1/data/query/production"
    var components = URLComponents(string: base)!
    components.queryItems = [URLQueryItem(name: "query", value: groq)]
    for (name, value) in params {
        // Parameters are JSON values.
        let json = try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
        let item = URLQueryItem(name: "$\(name)", value: String(decoding: json, as: UTF8.self))
        components.queryItems!.append(item)
    }
    let (data, response) = try await URLSession.shared.data(from: components.url!)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
    return try JSONDecoder().decode(QueryResponse<Result>.self, from: data).result
}

let posts = try await separeQuery(
    #"""
    *[_type == "post" && _lang == $lang] | order(publishedAt desc){
      title,
      "slug": slug.current,
      "imageUrl": separe::imageUrl(mainImage, { "w": 600, "h": 400, "fit": "crop", "fm": "webp" })
    }
    """#,
    params: ["lang": "en"], as: [PostCard].self)
```

Show images with `AsyncImage`:

```swift
AsyncImage(url: URL(string: imageUrl))
```

[`separe::imageUrl`](#images) applies the editor's crop and hotspot on the server. Size in pixels for the screen scale, or add `"dpr": 2`. A Swift server (Vapor, Hummingbird) verifies webhooks with the [CryptoKit verifier](../../reference/webhooks.md#swift).

## Kotlin (Android, JVM)

Read content with any HTTP client. This one uses `HttpURLConnection` (Android and JVM) and `kotlinx.serialization`:

```kotlin
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable data class PostCard(val title: String, val slug: String, val imageUrl: String? = null)
@Serializable data class QueryResponse<T>(val result: T)

private val json = Json { ignoreUnknownKeys = true }
private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

/** Runs a GROQ-lite query against the published perspective (call it off the main thread). */
fun fetchPosts(lang: String): List<PostCard> {
    val groq = """
        *[_type == "post" && _lang == ${'$'}lang] | order(publishedAt desc){
          title,
          "slug": slug.current,
          "imageUrl": separe::imageUrl(mainImage, { "w": 600, "h": 400, "fit": "crop", "fm": "webp" })
        }
    """.trimIndent()
    val base = "https://cms.example.com/p/7cr5wa0e/v1/data/query/production"
    val url = URL("$base?query=${enc(groq)}&${enc("\$lang")}=${enc("\"$lang\"")}")
    val connection = url.openConnection() as HttpURLConnection
    try {
        check(connection.responseCode == 200) { "Separe query failed: ${connection.responseCode}" }
        val body = connection.inputStream.bufferedReader().readText()
        return json.decodeFromString<QueryResponse<List<PostCard>>>(body).result
    } finally {
        connection.disconnect()
    }
}
```

Load images with Coil or Glide from `imageUrl`. [`separe::imageUrl`](#images) has already applied the crop and hotspot. A JVM server (Spring Boot, Ktor) verifies webhooks with the [`javax.crypto` verifier](../../reference/webhooks.md#kotlin).

## Images

An image field holds a reference such as `image-5c854404…-1200x800-jpg`: the SHA-1, the original size and the extension. The CDN URL looks like this:

```text
/images/<projectId>/<dataset>/<sha1>-<w>x<h>.<ext>?w=800&h=450&fit=crop&auto=format
```

### Let the query build the URL

`separe::imageUrl(image, options)` returns the URL with the editor's **crop and hotspot** applied. It is the same URL `createImageUrlBuilder` makes in JavaScript.

```groq
*[_type == "post" && _lang == $lang]{
  title,
  "card": separe::imageUrl(mainImage, { "w": 600, "h": 400, "fit": "crop", "fm": "webp" }),
  "hero": separe::imageUrl(mainImage, { "w": 1600, "h": 900, "fit": "crop", "auto": "format", "q": 80 })
}
```

The options are `preset`, `w`, `h`, `fit`, `fm`, `q`, `auto`, `dpr`, `blur`, `crop`, `fp-x`/`fp-y`, `min-w`, `max-w`, `bg`, `pad`, `flip`, `or`, `sharp`, `sat`, `invert` and the others in the [GROQ-lite reference](../../reference/groq-lite.md#image-urls).

Ask for one URL per size you render. For a `srcset`, list several (`"w480": …, "w960": …`). Or change only `w` and `h` in proportion on the client, which keeps the `rect`.

### Or build URLs on the client

`mainImage.asset->url` with `fit=crop`, `w` and `h` crops around the centre. To respect crop and hotspot, compute `rect` the way the SDK does. This Python port gives the same URLs as `createImageUrlBuilder`:

```python
import math
import re

ASSET_ID = re.compile(r"^image-([A-Za-z0-9]+)-(\d+)x(\d+)-([a-z0-9]+)$")


def js_round(v):  # Math.round: halves round up (Python's round() rounds them to even)
    return math.floor(v + 0.5)


def image_url(api_host, project_id, dataset, image, width=None, height=None, fit=None, auto_format=False, quality=None):
    """Separe image URL for an image field ({asset: {_ref}, crop?, hotspot?}), with the editor's crop and hotspot."""
    sha1, w0, h0, ext = ASSET_ID.match(image["asset"]["_ref"]).groups()
    w0, h0 = int(w0), int(h0)
    c = {"top": 0, "bottom": 0, "left": 0, "right": 0, **(image.get("crop") or {})}
    hs = {"x": 0.5, "y": 0.5, "width": 1, "height": 1, **(image.get("hotspot") or {})}
    # Crop and hotspot in source pixels (the same math as separe/image and @sanity/image-url).
    left, top = js_round(c["left"] * w0), js_round(c["top"] * h0)
    crop = {"left": left, "top": top, "width": js_round(w0 - c["right"] * w0 - left), "height": js_round(h0 - c["bottom"] * h0 - top)}
    hl, hr = hs["x"] * w0 - hs["width"] * w0 / 2, hs["x"] * w0 + hs["width"] * w0 / 2
    ht, hb = hs["y"] * h0 - hs["height"] * h0 / 2, hs["y"] * h0 + hs["height"] * h0 / 2
    rect = crop
    if width and height:  # a window with the target aspect ratio, centred on the hotspot, inside the crop
        desired = width / height
        if crop["width"] / crop["height"] > desired:
            h = js_round(crop["height"]); w = js_round(h * desired)
            x = max(0, js_round(js_round((hr - hl) / 2 + hl) - w / 2))
            x = crop["left"] if x < crop["left"] else min(x, crop["left"] + crop["width"] - w)
            rect = {"left": x, "top": max(0, js_round(crop["top"])), "width": w, "height": h}
        else:
            w = crop["width"]; h = js_round(w / desired)
            y = max(0, js_round(js_round((hb - ht) / 2 + ht) - h / 2))
            y = crop["top"] if y < crop["top"] else min(y, crop["top"] + crop["height"] - h)
            rect = {"left": max(0, js_round(crop["left"])), "top": y, "width": w, "height": h}
    params = []
    if (rect["left"], rect["top"], rect["width"], rect["height"]) != (0, 0, w0, h0):
        params.append(f"rect={rect['left']},{rect['top']},{rect['width']},{rect['height']}")
    for key, value in (("w", width), ("h", height), ("q", quality), ("fit", fit), ("auto", "format" if auto_format else None)):
        if value:
            params.append(f"{key}={value}")
    url = f"{api_host.rstrip('/')}/images/{project_id}/{dataset}/{sha1}-{w0}x{h0}.{ext}"
    return url + ("?" + "&".join(params) if params else "")
```

Port it line by line if you need it. Query the field itself (`mainImage`, with `crop` and `hotspot`). Placeholders, dimensions and parameters are in [Connect any frontend: images](../frontend-integration.md#images).

## Portable Text

Rich text arrives as Portable Text, an array of blocks:

- Each block has a `style` (`normal`, `h2`, `blockquote`), an optional `listItem` and `level`, and `children` spans with `text` and `marks`.
- Link annotations are in `markDefs`.
- Custom blocks have a `_type` other than `block` and carry their own fields.

There are three ways to render it:

- **Natively**, by walking the blocks: `AttributedString` in SwiftUI, `AnnotatedString` in Jetpack Compose.
- **As HTML**, from a small server route that uses `toHTML`.
- **As plain text**, with `pt::text(body)` in the query.

Renderers for many languages are listed at [portabletext.org](https://portabletext.org).

## Live updates

The live endpoint is a standard Server-Sent Events stream:

```http
GET /p/:projectId/v1/data/live/:dataset
```

Any SSE client works: `URLSession.bytes(for:)` in Swift, OkHttp's `EventSource` on Android, `sseclient` in Python. Each change is JSON with `tags` and `documentIds`.

- Refetch what the tags name.
- Refetch everything on `restart`.
- Reconnect with `Last-Event-ID` to replay what you missed.

See [the stream](../live-content.md#the-stream).

## Drafts and previews

Draft content needs a token with `content:read`. That token must never ship inside an app, a desktop app or a public repository. Preview drafts in one of two ways:

- Through your own backend: a route behind your app's authentication that queries with `perspective=drafts` and the token.
- On the website's draft mode.

The [security checklist](../frontend-integration.md#security-checklist) applies to every language.

For a coding agent, each project describes its content model at this address:

```http
GET /p/:projectId/v1/llms.txt
```
