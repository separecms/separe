# Mobile apps and other languages with Separe

Separe's API is plain HTTPS and JSON, so any language can read content: an iOS or Android app, a Laravel or Django site, a Go service, a build script. There is no SDK outside JavaScript: you make the HTTP calls the `separe` client makes, build image URLs in the query with `separe::imageUrl`, and verify webhook signatures with a few lines of HMAC. Long-form guide with tested Python, PHP, Swift and Kotlin code: [Mobile apps and other languages](../../../docs/guides/frameworks/other-languages.md).

Jump to:

- [The calls you need](#the-calls-you-need)
- [Querying](#querying)
- [Tokens](#tokens)
- [Images](#images)
- [Portable Text](#portable-text)
- [Caching and webhooks](#caching-and-webhooks)
- [Live updates](#live-updates)
- [Drafts and previews](#drafts-and-previews)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## The calls you need

| Call | Request | Response |
|---|---|---|
| Query | `GET /p/:projectId/v1/data/query/:dataset?query=<GROQ-lite>&$<param>=<JSON>&perspective=published` | `{ "result": …, "cacheTags": […], "ms": 0.4 }` |
| Long query | `POST` the same path with `{ "query", "params", "perspective" }` | the same |
| GraphQL (optional module) | `POST /p/:projectId/v1/data/graphql/:dataset` with `{ "query", "variables" }` | `{ "data": … }` ([GraphQL](../../../docs/guides/graphql.md)) |
| Image | `GET /images/:projectId/:dataset/<sha1>-<w>x<h>.<ext>?w=&h=&fit=&fm=&q=&rect=` | the image |
| Live changes | `GET /p/:projectId/v1/data/live/:dataset` (Server-Sent Events) | `change` events with cache tags and document ids |
| URL lookup | `GET /p/:projectId/v1/routes/:dataset/resolve?path=/blog/hello-world` | the document at a path, with redirects and alternates |
| Content model | `GET /p/:projectId/v1/llms.txt` | the schema digest and query cheat sheet, as text |

Errors are JSON with a stable `code`, a `message` and often a `hint`; log the `code` and the `hint`. Every route: [HTTP API reference](../../../docs/reference/http-api.md).

## Querying

Parameters are JSON values: a string is sent as `$lang="en"` (with the quotes), a number as `$limit=10`.

```bash
curl -G "https://cms.example.com/p/7cr5wa0e/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post" && _lang == $lang] | order(publishedAt desc){ title, "slug": slug.current }' \
  --data-urlencode '$lang="en"'
```

A minimal helper in Python (standard library only):

```python
import json, os, urllib.parse, urllib.request

def query(groq, params=None, token=None, perspective="published"):
    args = {"query": groq, "perspective": perspective}
    for name, value in (params or {}).items():
        args[f"${name}"] = json.dumps(value)  # parameters are JSON values
    url = f"{os.environ['SEPARE_URL']}/p/{os.environ['SEPARE_PROJECT_ID']}/v1/data/query/production?{urllib.parse.urlencode(args)}"
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=10) as response:
        return json.load(response)["result"]
```

- Keep GROQ in one place (a queries file) and pass values as parameters; never build query strings by concatenating user input.
- Project only the fields you render, and always filter on `_type`. Query patterns: [groq](groq.md).
- Switch to `POST` when a query gets long enough to hit URL limits.

## Tokens

| Caller | Token |
|---|---|
| A mobile or desktop app, a browser | None. Read published content of a public dataset anonymously |
| Your own backend (Laravel, Django, Go) reading a private dataset or drafts | A viewer token in the server's environment, sent as `Authorization: Bearer <token>` |
| A backend that submits a website form | A write-only form token ([forms](forms.md)) |

A person creates tokens in the Studio (**Settings › API › Tokens**). Anything inside an app binary or a public repository is public: never ship a token there.

## Images

Let the query build image URLs. `separe::imageUrl(image, options)` returns the URL with the editor's crop and hotspot applied, the same URL `createImageUrlBuilder` builds in JavaScript:

```groq
*[_type == "post" && _lang == $lang]{
  title,
  "card": separe::imageUrl(mainImage, { "w": 600, "h": 400, "fit": "crop", "fm": "webp" }),
  "hero": separe::imageUrl(mainImage, { "w": 1600, "h": 900, "fit": "crop", "auto": "format", "q": 80 })
}
```

- Options: `w`, `h`, `fit`, `fm`, `q`, `auto`, `dpr`, `blur`, `crop`, `fp-x`, `fp-y` ([GROQ-lite: image URLs](../../../docs/reference/groq-lite.md#image-urls)).
- Ask for one URL per rendered size; for a `srcset`, project several, or scale `w` and `h` in proportion on the client (that keeps the `rect`).
- Size for the screen scale on mobile (`"dpr": 2`), and load with `AsyncImage` (SwiftUI), Coil or Glide (Android).
- `mainImage.asset->url` with only `w`, `h` and `fit=crop` crops around the centre and ignores the editor's hotspot. A port of the SDK's `rect` math (Python) is in [the guide's image section](../../../docs/guides/frameworks/other-languages.md#images) if you must build URLs on the client.

More on placeholders, hotspots and the media host: [images](images.md).

## Portable Text

Rich text arrives as Portable Text: an array of blocks with `style`, optional `listItem` and `level`, and `children` spans with `text` and `marks`; link annotations live in `markDefs`, and custom blocks have their own `_type`. Choose one:

- Render natively by walking the blocks (`AttributedString` in SwiftUI, `AnnotatedString` in Jetpack Compose); community renderers for many languages are listed at portabletext.org.
- Ask a small server route of yours that renders with `toHTML` from `separe/portable-text`.
- Project `pt::text(body)` when plain text is enough.

See [portable-text](portable-text.md).

## Caching and webhooks

A server-side site caches query results and drops them when a signed webhook arrives:

- The webhook body is JSON (your projection, e.g. `{_id, _type, "slug": slug.current}`); the `separe-signature` header signs the raw body with the webhook's secret. Verify against the raw bytes before parsing, and reject old timestamps. Verifiers for Python, PHP, Swift and Kotlin: [Webhooks reference: verifiers](../../../docs/reference/webhooks.md#verifiers).
- Clear what the delivery names. A tag-aware cache drops `separe:<projectId>:type:<_type>` and `separe:<projectId>:doc:<_id>`; a simple cache clears the keys for that type.
- Laravel: put the route in `routes/api.php` (no CSRF middleware). Django: exempt it from CSRF and read `request.body`.
- A person creates the webhook in the Studio (**Settings › API › Webhooks**); **Send test** must return 200. See [live-and-revalidation](live-and-revalidation.md).

## Live updates

`/p/:projectId/v1/data/live/:dataset` is a standard Server-Sent Events stream: `URLSession.bytes(for:)` in Swift, OkHttp's `EventSource` on Android, `sseclient` in Python. Each change carries `tags` and `documentIds`: refetch what the tags name, refetch everything on `restart`, and reconnect with `Last-Event-ID` to replay what you missed ([Live content: the stream](../../../docs/guides/live-content.md#the-stream)). Browser and app clients need no token for a public dataset; a browser origin must be a CORS origin.

## Drafts and previews

Draft content needs a token with `content:read`, so it never goes to an app. Preview drafts through your own backend (a route that queries with `perspective=drafts` and the token, behind your app's login), or on the website's draft mode ([visual-editing](visual-editing.md)).

## Common mistakes

```swift
// Incorrect: a token in the app binary can be extracted by anyone
request.setValue("Bearer tsk_...", forHTTPHeaderField: "Authorization")

// Correct: a public dataset needs no token; drafts go through your own authenticated backend
```

```python
# Incorrect: values that parse as JSON change type; the slug "2024" arrives as the number 2024 and matches nothing
args["$slug"] = "2024"

# Correct: always JSON-encode parameters
args["$slug"] = json.dumps("2024")  # "\"2024\""
```

```php
// Incorrect: the framework parsed and re-serialized the body, the signature no longer matches
separe_verify(json_encode($request->all()), $signature, $secret);

// Correct: the raw body
separe_verify($request->getContent(), $request->header('separe-signature'), $secret);
```

## Checklist

- [ ] Apps and browsers read published content of a public dataset without a token.
- [ ] Server-side tokens have the viewer role and live in the server's environment.
- [ ] Image URLs come from `separe::imageUrl` (crop and hotspot applied), sized for the screen.
- [ ] Webhooks are verified against the raw body; the test delivery returns 200.
- [ ] Errors are logged with their `code` and `hint`.
