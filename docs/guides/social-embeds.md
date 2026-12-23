---
updated: 2026-12-23
---

# Social embeds

Put social posts into content and show them on your website without third-party scripts. An `embed` field stores the post's link and a snapshot of it (author, text, date). The website shows the snapshot as a card and loads the original post only when the visitor asks for it.

In the Studio: [Write an article with images, video and blocks](../manual/write-an-article.md).

For videos, audio and other links in the same field, read [Links, embeds and other values](content-modeling/fields.md#links-embeds-and-other-values).

**On this page**

- [Add a field for social posts](#add-a-field-for-social-posts)
- [Paste a post in the Studio](#paste-a-post-in-the-studio)
- [Add posts with an agent](#add-posts-with-an-agent)
- [Render a card with consent (React)](#render-a-card-with-consent-react)
- [Render a card with consent (any HTML)](#render-a-card-with-consent-any-html)
- [Query embeds with GROQ](#query-embeds-with-groq)
- [What each network gives](#what-each-network-gives)
- [When a network refuses or a post cannot be embedded](#when-a-network-refuses-or-a-post-cannot-be-embedded)
- [Thumbnails and privacy](#thumbnails-and-privacy)
- [Instagram and Facebook: the Meta app token](#instagram-and-facebook-the-meta-app-token)
- [Keep snapshots fresh](#keep-snapshots-fresh)
- [Providers](#providers)
- [The stored value](#the-stored-value)
- [Errors](#errors)

## Add a field for social posts

1. Add an `embed` field that allows the social networks:

   ```ts
   defineField({ name: 'post', type: 'embed', options: { providers: ['social'] } })
   ```

2. Deploy the schema:

   ```bash
   npx separe schema deploy
   ```

`social` is a preset for every network in [Providers](#providers). You can also list provider ids and host names:

```ts
options: { providers: ['instagram', 'tiktok'] }   // only these two
options: { providers: ['social', 'youtube'] }     // every network plus YouTube
```

A link from another provider fails validation with `embed_provider_not_allowed`. Without `providers`, the field takes any link.

An `embed` can also be a member of a Portable Text field. A lone post link pasted on an empty line becomes an embed block:

```ts
defineArrayMember({ type: 'embed' })
```

## Paste a post in the Studio

1. Copy the post's link from the app or the browser.
2. Paste it into the field. The server resolves it and the Studio shows the card.
3. Use **Refresh** to fetch the snapshot again, or **Remove** to clear the field.

The Studio shows only the stored snapshot. It never loads a provider's script. **Open** goes to the original post.

When the server cannot resolve a link, the Studio shows the error and **Keep the link only**, which saves the URL without a snapshot.

## Add posts with an agent

1. Resolve the link with the MCP tool `resolve_embed`. Nothing is saved.

   The call:

   ```json
   {
     "name": "resolve_embed",
     "arguments": {
       "url": "https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f",
       "providers": ["social"]
     }
   }
   ```

   The answer:

   ```text
   → { "embed": {
         "_type": "embed",
         "url": "https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f",
         "provider": "bluesky",
         "title": "Bluesky on Bluesky",
         "authorName": "Bluesky",
         "authorHandle": "bsky.app",
         "text": "Rolling out now: a new notifications screen. …",
         "publishedAt": "2026-11-11T22:19:56.200Z",
         "postId": "at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3n22yg6lg2k2f",
         …
       },
       "cached": false }
   ```

   Answers are cached for a day. `fresh: true` asks the network again.

2. Write the returned `embed` into the field with `edit_document` or `create_document`:

   ```text
   { "post": { "_type": "embed", "url": "https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f", "provider": "bluesky", … } }
   ```

A plain URL string is accepted too. It has no snapshot until it is resolved.

Over HTTP, the same call needs `content:write` ([HTTP API](../reference/http-api/schema-and-structure.md#field-types-embeds-and-geocoding)):

```http
POST /v1/projects/:projectId/embed/resolve
Content-Type: application/json

{ "url": "https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f", "providers": ["social"] }
```

## Render a card with consent (React)

1. Render `<SocialEmbed>` from `separe/embed/react`. It is a client component:

   ```tsx
   'use client'
   import { SocialEmbed } from 'separe/embed/react'

   export function Post({ value }) {
     return <SocialEmbed value={value} remember />
   }
   ```

2. Style the card's classes in your CSS:
   - `.separe-embed`: the card, a `<figure>` with a `<blockquote>`;
   - `.separe-embed-author`: the author line;
   - `.separe-embed-load`: the button;
   - `.separe-embed-notice`: the note under it.

The card shows the snapshot and a button. The original embed loads only after the click.

Props:

- **`consent`** (default `true`): show the button. `false` loads the original at once.
- **`remember`**: keep the visitor's choice per provider in `localStorage`. Later posts of that provider load at once.
- **`thumbnail`** (default `false`): `true` loads the thumbnail from the provider. A function maps it to your own URL ([Thumbnails and privacy](#thumbnails-and-privacy)).
- **`labels`**: your own texts, as functions of the provider name: `{ load, notice, open }`.
- **`locale`**, **`className`**, **`onLoad`**.

Link a "Forget my embed choices" control in your privacy settings to `forgetEmbedConsent()` from `separe/embed`.

## Render a card with consent (any HTML)

1. Render the card on the server:

   ```ts
   import { embedCardHTML } from 'separe/embed'

   const html = embedCardHTML(post.social, { locale: 'en' })
   ```

2. Enable the button in the page's client script (any bundler):

   ```ts
   import { enableEmbedConsent } from 'separe/embed'

   enableEmbedConsent({ remember: true })
   ```

`enableEmbedConsent()` listens for clicks on every card in the page. It builds the original embed from the post's URL and id, never from the stored `html`. It loads only the fixed addresses in [Providers](#providers).

For your own component, `embedOriginal(value)` returns what the button would load: an iframe URL, or the provider's markup and script.

## Query embeds with GROQ

Project the snapshot without the provider's `html`:

```groq
*[_type == "article" && defined(social)]{
  title,
  social{
    url, provider, title, text,
    authorName, authorHandle, authorUrl, publishedAt,
    thumbnailUrl, thumbnailWidth, thumbnailHeight, postId
  }
}
```

The same field list is `EMBED_FIELDS` in `separe/embed`:

```ts
import { EMBED_FIELDS } from 'separe/embed'

const query = `*[_type == "article"]{ title, social{${EMBED_FIELDS}} }`
```

Filter by network with `provider`:

```groq
*[_type == "article" && social.provider in ["instagram", "tiktok"]]
```

## What each network gives

Networks do not share the same data, and some send almost none. The card shows what the snapshot has. Every snapshot has the URL, the provider and, where the network has one, the post id the original embed needs.

Checked against the live services on 14 November 2026, with public posts of the networks' own accounts:

- **X**: author, handle, text and date (the day only, stored as midnight UTC). No thumbnail.
- **Bluesky**: author, handle, text, and date with time. No thumbnail.
- **Mastodon** (any instance): author, handle (`user@instance`), text, date with time, and the first image.
- **Reddit**: the post title, the author's user name and profile link. No text and no date.
- **Pinterest**: the pin's title (stored as `text`), the author and a thumbnail.
- **LinkedIn**: author, date, text and image, read from the public post page. LinkedIn often refuses automated requests; the post then becomes a link card.
- **TikTok**: the video id and the handle in the URL. TikTok's answer has no caption, author or thumbnail.
- **Instagram**: the post id, and the handle when the URL has one (`instagram.com/<user>/p/…`). Meta sends no author, caption or thumbnail.
- **Facebook**: posts give nothing beyond the link. Videos give the author, text and date.
- **Threads**: the post id and the handle in the URL. No text or author.

A card with only the post id still works: it shows the network's name and **Open on …**, and the button loads the original post.

## When a network refuses or a post cannot be embedded

Some networks block requests from servers, especially from data centres. Separe never pretends to be a browser. Instead:

- **The network refuses** (HTTP 401, 403, 429 or 999, a server error or a timeout): the answer is a link card built from the URL, with the post id and the handle. It comes with `partial: true` and a `warning` with the code `embed_provider_refused`. Save it. Websites show the card and load the original on click.
- **The post does not exist, is private or may not be embedded**: the error is `422 embed_not_embeddable`. Open the link in a private browser window to check it. Save `{ "url": "…" }` to keep the link without a card.

A link card has no `fetchedAt`, so [the refresh](#keep-snapshots-fresh) tries it again. A refresh that is refused keeps the snapshot already stored.

Instagram and Facebook have no link card: Meta's refusals are answered with `embed_token_required` ([the Meta app token](#instagram-and-facebook-the-meta-app-token)). Mastodon falls back from the status API to the instance's oEmbed endpoint.

## Thumbnails and privacy

The thumbnail is the one the provider's oEmbed answer gives: `thumbnailUrl`, with its size in `thumbnailWidth` and `thumbnailHeight` when the provider sends one. It is stored in the snapshot as a URL, never copied into the media library. [Refreshing](#keep-snapshots-fresh) the snapshot replaces it with the provider's current thumbnail and size.

Only Pinterest, Mastodon, LinkedIn, YouTube and Vimeo send a thumbnail.

The rest of the snapshot is stored in your CMS, so the card needs no request to the provider. The thumbnail is different: the provider hosts it, and loading it tells the provider the visitor's IP address. That is why `thumbnail` is off by default.

To show it, choose one:

- **Load it from the provider.** Pass `thumbnail` as `true`:

  ```tsx
  <SocialEmbed value={value} thumbnail />
  ```

- **Proxy it.** Pass a function that maps the provider's URL to your image proxy or CDN. The page then never contacts the provider:

  ```tsx
  <SocialEmbed value={value} thumbnail={(url) => `/img?src=${encodeURIComponent(url)}`} />
  ```

The function may return an absolute `https` URL or a path on your site (`/img?…`). It is called only when the snapshot has a thumbnail. The image gets the stored `width` and `height`, so the card does not jump while it loads.

`embedCardHTML(value, { thumbnail })` from `separe/embed` takes the same option.

Loading the original embed (the button) connects to the provider, which may set cookies. That is the step that needs the visitor's consent.

## Instagram and Facebook: the Meta app token

Meta answers oEmbed requests for Instagram, Facebook and Threads without a token, at low rate limits. When Meta refuses a request without a token, the resolver answers `422 embed_token_required`. A token of a Meta app with the oEmbed Read feature lifts the limit for Instagram and Facebook.

1. In the [Meta developer dashboard](https://developers.facebook.com/apps/), create an app and add **Meta oEmbed Read**.
2. Copy the app id and the client token (**App settings › Advanced › Client token**).
3. In the Studio, open **Settings › Media › Embeds and maps** and paste `<app id>|<client token>` into **Meta app token**.

Or set it over HTTP:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/embed/settings" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "metaToken": "<app id>|<client token>" }'
```

The server sends the token to Meta's Graph API `v27.0` as `Authorization: Bearer <token>`, never in a URL. Threads is always asked without it.

- **Storage.** The token is encrypted with `SEPARE_SECRET_KEY` and never shown again. Reads show only its first and last four characters.
- **Permission.** Setting it needs `admin`. `"metaToken": null` removes it.
- **Agents** read the `embeds` section with `get_settings`. Setting the token is Studio only: agents get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- **A default for every project.** Instance admins set it in **Server admin › Site address › Social embeds**, or with the same body on the instance route. A project's own token wins over the default.

  ```http
  PATCH /v1/instance/embed/settings
  ```

## Keep snapshots fresh

Authors edit posts, and networks change what they send. Refresh snapshots older than 30 days, and embeds that were never resolved:

```bash
npx separe-server embeds refresh --project <id> --dry-run   # resolve and report, save nothing
npx separe-server embeds refresh --project <id> --limit 100
```

One run resolves at most `--limit` links (default 25, at most 200). The output's `remaining` says how many are left, so run it from cron. `--older-than-days` changes the age ([CLI: embeds](../reference/cli/server.md#embeds)).

- A refresh never erases a field the network stopped sending. A post saved with a caption keeps it.
- A new thumbnail replaces the stored one, with its size. If the answer has no thumbnail, the stored one stays.
- Drafts and published documents are updated in place. Published ones need `content:publish`; otherwise they are reported as skipped.
- A refresh uses the project's Meta token.

In the Studio, **Refresh** on an embed asks the provider again at once. If the network refuses, the stored snapshot stays and the card says why.

Agents call the route with `call_api`. Over HTTP ([HTTP API](../reference/http-api/schema-and-structure.md#field-types-embeds-and-geocoding)):

```http
POST /v1/projects/:projectId/embeds/refresh
```

## Providers

| Network | Provider id | Snapshot from | Original embed |
|---|---|---|---|
| X | `x` | oEmbed | script |
| Instagram | `instagram` | Meta oEmbed | script |
| Facebook | `facebook` | Meta oEmbed | iframe |
| TikTok | `tiktok` | oEmbed | iframe |
| Threads | `threads` | Meta oEmbed | script |
| Bluesky | `bluesky` | oEmbed | script |
| LinkedIn | `linkedin` | the post page | iframe |
| Pinterest | `pinterest` | oEmbed, else the pin page | iframe |
| Reddit | `reddit` | oEmbed | script |
| Mastodon | `mastodon` | the instance's status API, else its oEmbed | iframe |

The server asks these fixed addresses. The post's URL is only a query parameter:

```text
x          https://publish.x.com/oembed?url=…
instagram  https://graph.facebook.com/v27.0/instagram_oembed?url=…
facebook   https://graph.facebook.com/v27.0/oembed_post?url=…   (videos: oembed_video)
tiktok     https://www.tiktok.com/oembed?url=…
threads    https://graph.threads.com/v1.0/oembed?url=…
bluesky    https://embed.bsky.app/oembed?url=…
pinterest  https://www.pinterest.com/oembed.json?url=…
reddit     https://www.reddit.com/oembed?url=…
mastodon   https://<instance>/api/v1/statuses/<id>
linkedin   the post's own page (no oEmbed)
```

The original embeds load from these addresses (all checked to load in a third-party page):

```text
x          script  https://platform.twitter.com/widgets.js
instagram  script  https://www.instagram.com/embed.js
threads    script  https://www.threads.com/embed.js
bluesky    script  https://embed.bsky.app/static/embed.js
reddit     script  https://embed.reddit.com/widgets.js
facebook   iframe  https://www.facebook.com/plugins/post.php?href=…   (videos: video.php)
tiktok     iframe  https://www.tiktok.com/player/v1/<video id>
linkedin   iframe  https://www.linkedin.com/embed/feed/update/<urn>
pinterest  iframe  https://assets.pinterest.com/ext/embed.html?id=<pin id>
mastodon   iframe  https://<instance>/@<user>/<id>/embed
```

Mastodon works with any instance. A link whose path is a post (`/@user/123456` or `/users/user/statuses/123456`) is a Mastodon post on any host. The server fetches it through the same SSRF guard as other outbound requests, so private and internal addresses are refused.

## The stored value

```text
{
  _type: "embed", url, provider,
  title?, text?, authorName?, authorHandle?, authorUrl?, publishedAt?,
  thumbnailUrl?, thumbnailWidth?, thumbnailHeight?,
  postId?, html?, width?, height?, fetchedAt?
}
```

- **`thumbnailUrl`**: the provider's thumbnail, hosted by the provider. **`thumbnailWidth`** and **`thumbnailHeight`**: its size in pixels, when the provider gives one.
- **`width`** and **`height`**: the size of the provider's player or post embed.
- **`text`**: the post's text as plain text, at most 500 characters.
- **`authorHandle`**: without `@` (`bsky.app`, `Mastodon@mastodon.social`).
- **`publishedAt`**: ISO 8601. Dates that the network shows without a time are stored as midnight UTC.
- **`postId`**: the network's id of the post: a tweet id, an Instagram shortcode, a TikTok video id, a LinkedIn URN or Bluesky's `at://` URI. The original embed needs it.
- **`html`**: the network's markup, untrusted. Never insert it as is.
- **`fetchedAt`**: when the snapshot was fetched. A link card from a refused request has none.

The full field type reference is in [Schema: embed](../reference/schema/media-and-rich-text.md#embed).

## Errors

- **`422 embed_provider_not_allowed`**: the field's `providers` do not allow this network. Use another link or change the field.
- **`422 embed_not_embeddable`**: the post does not exist, is private or may not be embedded. Check the link, or save `{ url }` only.
- **`422 embed_token_required`**: Meta refused a request without a token. [Add a Meta app token](#instagram-and-facebook-the-meta-app-token).
- **`502 embed_failed`**: the network failed or answered something unreadable. Try again later, or save `{ url }` only.

`embed_provider_refused` is not an error. It is the `warning` of a link card and the reason a refresh kept a snapshot ([When a network refuses](#when-a-network-refuses-or-a-post-cannot-be-embedded)).
