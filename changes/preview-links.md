Summary:
- Added: preview links: share a draft or a content release with someone without an account, on a read-only page of the CMS, with an expiry, a label and a QR code.
- Added: Settings › Preview links lists every link with its status and opens, where links are revoked, extended and copied again, with the default and longest expiry.
- Added: the MCP tools `create_preview_link`, `list_preview_links`, `update_preview_link` and `revoke_preview_links`, and the permission `preview:share`.

### Added

- **Preview links** (the module `preview_links`, off by default; TES-561): a member shares a document's draft, or a content release, with someone who has no account. The link opens on the server itself at `/preview/<token>`, read-only, and needs no website. See [Preview links](docs/guides/preview-links.md).
  - **The page:** the document as a readable page (title, rich text with images, tables and callouts, the other fields with their labels), a language switch for localized fields, and a banner with the expiry. A release lists its documents, each openable as it will be once published. Expired, revoked and unknown links have their own pages. Light and dark, 375 px, no scripts.
  - **Share preview…** in the menu of a document and of a release: a label, an expiry from presets or a date, then the link with a copy button and a QR code. The **Links** tab lists the target's links.
  - **Settings › Preview links:** every link of the project with its status (active, expires soon, expired, revoked, creator lost access), maker, expiry, last open and open count; search, filter, sort, change, revoke and bulk revoke. The settings: default expiry (7 days), longest expiry (30), whether releases can be shared, and how long ended links are kept (30).
  - **Security:** a 256-bit token stored as a SHA-256 hash, and encrypted as well on a server with `SEPARE_SECRET_KEY`, so its maker can copy it again; without the key a link is shown once. A link reads its one document or release with the read scope of its maker, never a private type, and of referenced documents only the title. Images of a private dataset are served with signed addresses. The page is `noindex`, `no-store` and `no-referrer`, with a strict Content Security Policy; wrong links are limited to 30 a minute per network. Deleting a document or a release revokes its links.
  - **Permission `preview:share`:** owner, admin, developer and editor have it; custom roles and tokens can be given it.
  - **Agents:** the MCP tools `create_preview_link`, `list_preview_links`, `update_preview_link` and `revoke_preview_links` (toolset `content`), and the settings section `previewLinks` of `get_settings` and `update_settings`.
  - **HTTP:** `/v1/projects/:projectId/preview-links` (list, create, read, change, revoke, bulk revoke, settings). Error codes: `invalid_preview_link`, `preview_link_not_found`, `preview_link_revoked`, `too_many_preview_links`, `preview_releases_disabled`, `invalid_preview_link_settings`.
  - **Activity:** `preview_link.created`, `preview_link.updated`, `preview_link.revoked` and `preview_link.settings_updated`.
  - **Database:** migration `043_preview_links` (the table `preview_links`).
  - **Demo:** four links in the Demo site: a draft post, a release, an expired link and a revoked one.
