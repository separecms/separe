---
updated: 2026-12-22
---

# Preview links

Show a draft, or a whole content release, to someone who has no account: a client, a lawyer, a freelance reviewer. A preview link opens a read-only page on the CMS itself. It needs no website and no sign-in.

In the Studio: [Share a preview](../manual/share-a-preview.md).

A link shows exactly one thing: one document, or the documents of one release. It ends by itself on its expiry date, and you can revoke it at any time.

Preview links are always available. A project admin chooses who may make them ([Who can share](#who-can-share)). The demo has four links ([What the demo shows](../getting-started/demo/what-the-demo-shows.md)).

To preview a draft on your own website instead, with its design, use [Visual editing](visual-editing.md).

**On this page**

- [Who can share](#who-can-share)
- [Share a document](#share-a-document)
- [Share a release](#share-a-release)
- [What the visitor sees](#what-the-visitor-sees)
- [Manage the links](#manage-the-links)
- [Statuses](#statuses)
- [Copy a link again](#copy-a-link-again)
- [Settings](#settings)
- [Who can do what](#who-can-do-what)
- [What a link can read](#what-a-link-can-read)
- [How a link is protected](#how-a-link-is-protected)
- [Agents](#agents)
- [The CLI](#the-cli)
- [Preview links over HTTP](#preview-links-over-http)
- [Activity](#activity)
- [Limits](#limits)
- [Errors](#errors)

## Who can share

**Who can share** decides who makes preview links in a project. A project admin sets it in **Settings › Preview links › Settings**. There are three choices:

- **Editors** (`editors`, the default): everyone whose role has `preview:share`. The built-in roles owner, admin, developer and editor have it.
- **Project admins only** (`admins`): only project admins make links. The others still see and revoke the links of the project.
- **Nobody** (`nobody`): no new links. The links already made do not open: their page is the same as for a link that does not exist. They are kept, and the valid ones open again when sharing is allowed again.

Over HTTP, send `share` to the settings route:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/preview-links/settings" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "share": "admins" }'
```

- A link made by someone the setting leaves out answers `403 preview_sharing_not_allowed`, with `details.share` and a `hint` to this setting. The MCP tool `create_preview_link` is refused the same way.
- `GET …/preview-links/settings` answers `canShare`: whether the caller may make a link now. The Studio leaves **Preview link** out of the Share dialog when it is `false`, and says why.
- An agent can set `nobody` on its own. Allowing more sharing (`editors` or `admins`) waits for a person's approval ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## Share a document

1. Open the document.
2. Press **Share** in the header. The Share dialog opens.
3. Open its **Preview link** tab. It opens there when the document is open to the whole project; the **People** tab is for [sharing a document with chosen people](access-control/document-sharing.md).
4. Fill in **For whom** (optional). Only your team sees it, in the lists of links.
5. Choose **Valid for**: one of the presets, or a date of your own within the project's maximum.
6. Press **Create link**.

The dialog then shows the link, a **Copy link** button, **Open**, and a QR code for a phone.

- The link shows the current draft. Without a draft it shows the published version.
- It keeps showing the latest state: edit the draft and the visitor sees the change on the next load.
- Changes you have not saved yet are saved before the link is made.
- Make one link per person. You can then revoke one without cutting off the others.

## Share a release

1. Open **Releases**.
2. Open the **⋯** menu of an active or scheduled release and choose **Share…**.
3. Fill in the dialog as for a document. A release has the preview link part only.

The visitor sees the list of the release's documents, each marked new or changed, and opens each one as it will be once the release is published.

- A document the release takes offline is listed, marked so, and cannot be opened.
- When the release is published or archived, its links stop opening.
- A project admin can turn the sharing of releases off ([Settings](#settings)).

## What the visitor sees

The address looks like this:

```text
https://cms.example.com/preview/3kD0…cQ
```

- **A banner** at the top: "Draft preview" or "Release preview", read-only, and the time until the link is valid.
- **The document** as a readable page: its title, its type, and each field with its label. Rich text is laid out with its headings, lists, images, tables, callouts, code and quotes.
- **A badge** under the title: a draft that is not published yet, unpublished changes, or a published document with no changes waiting.
- **A language switch** when the document has localized fields. A field without a translation shows the default language, and says so.
- **Dates** as the Studio writes them, in the order of day and month and the 12- or 24-hour clock of the visitor's browser. Times are in the project's time zone, with its short name (for example *CET*).
- **No way into the CMS:** no Studio, no navigation, no sign-in.

A document of the project that the page refers to shows as its title and its type. The visitor cannot open it.

When a link cannot be opened, the page says which case it is:

- **This preview link has expired** (`410`): the expiry date has passed. An extended link works again.
- **This preview is no longer available** (`410`): the link was revoked, or what it showed was deleted, published with its release, or can no longer be shared.
- **This link does not work** (`404`): the address is incomplete or does not exist. A mistyped address and one that never existed look the same.

The page works on a phone, with a keyboard, and in a light and a dark colour scheme.

## Manage the links

**Per document or release:** the **Links** tab of the Share dialog's **Preview link** part lists its links.

**Per project:** **Settings › Preview links** lists every link you may manage.

- **Search** by label, by the title of the document or release, or by the person who made it.
- **Filter** by status. The list opens on the links that are valid now.
- **Sort** by newest, by expiry, by last opened, by the number of opens, by label, by document or by status.
- Each row shows the label, the status, what it shows, who made it and when, the expiry, when it was last opened and how many times.

What you can do with a link, in its **⋯** menu:

- **Copy link** and **Open the preview**, when the server keeps links ([Copy a link again](#copy-a-link-again)).
- **Change label or expiry**: rename it, extend or shorten it. An expired link gets a new end and works again, at the same address.
- **Revoke**: the link stops opening at once. A revoked link cannot be turned on again; make a new one.

To revoke several at once, tick them and press **Revoke selected**.

A link is revoked by itself when its document or its release is deleted.

## Statuses

- **Active:** the link opens.
- **Expires soon:** it opens, and ends within 24 hours.
- **Expired:** the expiry date has passed. Extend it to use it again.
- **Revoked:** turned off for good, by a person or because its document or release was deleted.
- **Creator lost access** (`suspended` over the API): the person who made it no longer reads this content in the project. The link does not open. It opens again when they get their access back; otherwise make a new link.

Expired and revoked links stay in the list for the retention of the [settings](#settings), 30 days by default. Then they are deleted.

## Copy a link again

A link is a secret. The server stores only a hash of it, which is enough to check a link and not enough to rebuild one.

- **With `SEPARE_SECRET_KEY` set**, the server also keeps each link encrypted. The person who made a link can copy it again from the lists. So can a member who reads every document type of the dataset.
- **Without the key**, a link is shown once, when it is made. Copy it then. If it is lost, revoke it and make a new one.

The settings screen says which of the two holds on your server. [Configuration](../reference/configuration.md) describes the key.

## Settings

**Settings › Preview links › Settings**, for project admins:

- **Default expiry** (`defaultExpiryDays`): how long a new link is valid when its maker does not choose. 7 days.
- **Longest expiry** (`maxExpiryDays`): the longest a link may be valid, counted from the moment it is made or changed. 30 days. Links that exist keep their expiry.
- **Who can share** (`share`): `editors`. See [Who can share](#who-can-share).
- **Share releases** (`releases`): on. Off: only single documents are shared, and the links of releases stop opening until it is on again.
- **Keep ended links** (`retentionDays`): how long expired and revoked links stay in the list before they are deleted. 30 days. It is shown here and changed on **Settings › Data retention** (`PATCH /v1/projects/<project>/retention { "previewLinks": 14 }`).

Each number is between 1 and 365 days. The default expiry cannot be longer than the longest one. Every link has an expiry: there is no link without an end.

Read and change them over HTTP:

```bash
curl "$SEPARE/v1/projects/$PROJECT/preview-links/settings" \
  -H "Authorization: Bearer $TOKEN"

curl -X PATCH "$SEPARE/v1/projects/$PROJECT/preview-links/settings" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "defaultExpiryDays": 3, "maxExpiryDays": 14 }'
```

`null` puts a setting back to its default, and `"dryRun": true` checks the change without saving it. An agent uses `get_settings` and `update_settings` with the section `previewLinks`.

## Who can do what

- **Make, change and revoke links:** the permission `preview:share`, and read access to the document or the release. The built-in roles owner, admin, developer and editor have it. Contributors and viewers do not. A custom role or a token gets it from its permission list ([Permissions](../reference/permissions.md#preview-links)). Making one also needs the project's [Who can share](#who-can-share).
- **See a link in the lists:** `preview:share` in its dataset, and read access to what it shows. A member limited to some types sees only the links of those types.
- **Copy a link again:** the person who made it, or a member who reads every type of the dataset ([Copy a link again](#copy-a-link-again)).
- **Change the settings:** `admin`.
- **Open a link:** anyone who has it.

## What a link can read

A link never shows more than the person who made it could read.

- **One target:** the document, or the documents of the release. No other document can be opened with it, whatever the address.
- **The maker's scope:** the dataset and type limits of the maker are stored with the link. A release link lists only the documents the maker could read. If the maker's access is narrowed later, the link is narrowed with it; if they leave the project, it stops opening ([Statuses](#statuses)).
- **Private types are never shown:** a document of a private type (form submissions, internal records) cannot be shared, and is not named when another document refers to it.
- **Private documents:** a document that was made private can be shared by someone who reads it. Other documents that refer to it do not name it.
- **Referenced documents:** only the title and the type, and only of documents the maker reads.
- **Images and files:** only the ones on the page. In a private dataset, and for private files, the page uses signed addresses that end after an hour. Nothing else of the media library is readable.
- **Fields the schema hides** are not shown.

## How a link is protected

- The secret is 256 random bits. The server looks it up by its SHA-256 hash, and never writes it to a log.
- The page is sent with `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex, nofollow, noarchive`, and a `noindex` meta tag. Search engines do not list it, and a link the visitor clicks does not reveal the address.
- A strict Content Security Policy: no scripts, no frames, no forms; styles and images only from the server.
- The public address goes through the [firewall](../self-hosting/firewall.md) and the server's rate limits like every request.
- After 30 wrong addresses in a minute from one network, further wrong ones answer `429` until the minute has passed. A valid link keeps opening.
- Opens are counted on the link (the number and the last time). Who opened it is not recorded.

Anyone who has the address can read the preview until it ends. Send it only to the person it is for, and revoke it when the review is done.

## Agents

The MCP tools are in the toolset `content` (not core), offered to a credential with `preview:share`:

```text
https://cms.example.com/mcp?toolsets=core,content
```

- `create_preview_link`: `document` or `release`, with `label`, and `expiresInDays` or `expiresAt`. Returns `{ link, url, shownOnce }`. Refused with `preview_sharing_not_allowed` when [Who can share](#who-can-share) leaves the caller out.
- `list_preview_links`: the links, with `document`, `release`, `status`, `q`, `sort` and paging. `id` returns one.
- `update_preview_link`: a new `label` or expiry.
- `revoke_preview_links`: `ids`, up to 200. All of them or none.

The settings are the section `previewLinks` of `get_settings` and `update_settings`.

See [MCP tools: preview links](../reference/mcp-tools/content.md#preview-links).

## The CLI

`separe api` calls the same routes from a terminal or a script. A path without a leading slash is under the project:

```bash
npx separe api POST preview-links --data '{"document": "editing-in-two-passes", "label": "Jana, legal", "expiresInDays": 7}'
npx separe api GET preview-links --query document=editing-in-two-passes
npx separe api PATCH "preview-links/$LINK_ID" --data '{"expiresInDays": 14}'
npx separe api DELETE "preview-links/$LINK_ID"
```

- `POST` answers the link, its expiry and its id (`plk_…`). Copy the link then when the server has no `SEPARE_SECRET_KEY`.
- The token needs `preview:share`: `--token`, `SEPARE_TOKEN` or `separe login`.

The flags of `separe api`: [CLI: api](../reference/cli/content.md#api).

## Preview links over HTTP

Share the demo's draft post for a week, list the links of the post, then revoke one:

```bash
# Make a link
curl -X POST "$SEPARE/v1/projects/$PROJECT/preview-links" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "document": "editing-in-two-passes", "label": "Jana, legal", "expiresInDays": 7 }'

# The valid links of the post
curl "$SEPARE/v1/projects/$PROJECT/preview-links?document=editing-in-two-passes&status=active,expiring" \
  -H "Authorization: Bearer $TOKEN"

# Revoke one
curl -X DELETE "$SEPARE/v1/projects/$PROJECT/preview-links/$LINK_ID" \
  -H "Authorization: Bearer $TOKEN"
```

`$TOKEN` needs `preview:share`: a token with the role editor, developer or admin, or a custom permission list ([API tokens](../reference/permissions.md#api-tokens)).

The answer to the first call:

```json
{
  "link": {
    "id": "plk_8fQ2…",
    "dataset": "production",
    "target": { "kind": "document", "id": "editing-in-two-passes", "type": "post", "title": "Edit in two passes" },
    "destination": "cms",
    "label": "Jana, legal",
    "status": "active",
    "expiresAt": "2026-12-16T09:00:00.000Z",
    "openCount": 0,
    "urlState": "available"
  },
  "url": "https://cms.example.com/preview/3kD0…cQ",
  "shownOnce": false
}
```

Every route: [HTTP API: preview links](../reference/http-api/documents.md#preview-links).

## Activity

The [activity log](activity.md) records, with the link as the target:

- `preview_link.created`, `preview_link.updated` and `preview_link.revoked`;
- `preview_link.settings_updated`.

An entry names the document or release, the label and the expiry. It never contains the link. Opens are not activity: the link carries their count and the time of the last one.

## Limits

- 25 valid links per document or release.
- 2,000 links per project, ended ones included until the retention deletes them.
- A label of up to 120 characters, on one line.
- An expiry of at most the project's longest expiry, up to 365 days.

## Errors

- **`403 preview_sharing_not_allowed`**: the project's Who can share is `nobody`, or `admins` and you are not a project admin. `details.share` says which.
- **`403 forbidden`**: no `preview:share`, or no read access to the dataset.
- **`400 invalid_preview_link`**: a body that is not a link: neither or both of `document` and `release`, an unknown field, a label that is too long, an expiry in the past or beyond the maximum (`details.maxExpiryDays`), or a document of a private type.
- **`404 not_found`**, **`404 release_not_found`**: no such document or release, or you may not read it.
- **`404 preview_link_not_found`**: no such link, or not one you may manage.
- **`409 preview_link_revoked`**: a change to a revoked link. Make a new one.
- **`409 too_many_preview_links`**: the document or release has 25 valid links, or the project 2,000.
- **`403 preview_releases_disabled`**: a link to a release while the project shares single documents only.
- **`400 invalid_preview_link_settings`**: a setting out of its range, a default longer than the maximum, or a `share` other than `nobody`, `editors` or `admins`.

All of them: [Error codes: preview links](../reference/http-api/error-codes/content-features.md#preview-link-error-codes).
