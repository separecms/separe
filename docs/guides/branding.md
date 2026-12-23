---
updated: 2026-12-23
---

# Branding

Give an organization and each of its projects a logo, a mark and a short display name, so people see whose work they are in.

**On this page**

- [What a brand is](#what-a-brand-is)
- [Where it shows](#where-it-shows)
- [Set it in the Studio](#set-it-in-the-studio)
- [Image rules](#image-rules)
- [The fallback to the organization](#the-fallback-to-the-organization)
- [Over HTTP](#over-http)
- [Agents](#agents)
- [Emails](#emails)
- [Share cards](#share-cards)
- [Activity, imports and deletion](#activity-imports-and-deletion)
- [Errors](#errors)

## What a brand is

A brand has four parts, all optional:

- **Display name:** a short name, at most 24 characters. Empty means the project's or organization's own name.
- **Logo:** a wide image for light backgrounds.
- **Logo for dark backgrounds:** shown instead of the logo in dark mode.
- **Mark:** a square image, the small version. It is also the browser tab's icon.

What the brand does not change:

- **The Studio's colours.** They stay the same in every project.
- **The sign-in page.** It keeps the server's brand.

## Where it shows

The **mark** shows:

- in the organization switcher and its list, and on **All organizations**;
- in a project's top bar, on the project switcher and in its list;
- in the **Projects** menu of the organization pages and in the project rows of the organization's home;
- at the top of the project sidebar, with the display name;
- as the browser tab's icon while a project is open.

The **logo** shows:

- above the title of the project dashboard (the dark logo in dark mode);
- above "Join …" on the invitation page.

The display name and the logo are also the header of the [emails](#emails) sent for a project, and the project's own logo is on its [share cards](#share-cards).

## Set it in the Studio

1. Open **Settings › General** of the project, or **Organization settings › General**.
2. Find the **Brand** card.
3. Type a **Display name** and press **Save**.
4. For each image, press **Upload** or drop a file on its zone. Each zone shows the image on a light and on a dark background, and says the rule it checks.
5. **Replace** uploads another file. **Remove** clears the slot.

Who may change it:

- **A project's brand:** the project's admins and owner.
- **An organization's brand:** its administrators and the superadmin.

Everyone else sees the card read-only.

## Image rules

Every image is SVG, PNG, JPEG or WebP, and at most 1 MB.

- **Logo and dark logo:** at least 32 px high and at most 4096 px on each side.
- **Mark:** square (the sides within 5% of each other) and at least 64 px.

An SVG needs a `viewBox` (or `width` and `height`). It goes through the same sanitizer as media uploads: scripts, event handlers and external references are removed.

What the server stores:

- **SVG:** the sanitized file.
- **PNG, JPEG and WebP:** a WebP copy without metadata (no EXIF or location), turned upright.
- **For every image:** a PNG copy 96 px high, for emails.
- **For the mark:** PNG icons of 32 and 180 px, for the browser tab and the home screen.

The files are served from `/v1/brand/<file>`, public and cached for a year. A changed image gets a new file name.

## The fallback to the organization

A project without its own brand shows its organization's, part by part:

- **Display name:** the project's, else the organization's.
- **Logos:** the project's logo and dark logo, else the organization's pair. The two go together, so a project's light logo never shows next to its organization's dark one.
- **Mark:** the project's, else the organization's.

The project's **Brand** card says **From the organization** under a slot that shows the organization's image. The organization's brand applies to all its projects at once.

## Over HTTP

The display name is a setting:

```bash
curl -X PATCH "$SEPARE_URL/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "brand": { "name": "Acme" } } }'
```

An image is a `PUT` of the file's bytes:

```bash
curl -X PUT "$SEPARE_URL/v1/projects/$PROJECT/brand/logo" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: image/svg+xml' \
  --data-binary @logo.svg
```

- `?dryRun=1` checks the image and stores nothing.
- `DELETE` on the same path clears the slot.
- For an organization, use `/v1/organizations/:oid/brand/<slot>` and `PATCH /v1/organizations/:oid`.

The project and organization views return `brand` with each part and `effective`, the brand after the fallback. Details: [HTTP API: projects](../reference/http-api/projects.md#brand) and [HTTP API: organizations](../reference/http-api/organizations.md#brand).

## Agents

The brand is Studio only. Agents read it:

- `get_settings { section: "brand" }` returns the whole brand with `effective`. `scope: "organization"` reads the organization's.
- A change of the name or an image answers `403 studio_only`. Give the user the Studio link from `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## Emails

Emails sent for a project carry its brand:

- **Name:** the brand's display name (the project's, else the organization's).
- **Logo:** the PNG copy of the logo, else of the mark.

Every email of the project follows: comments and mentions, notifications, form emails, automations and digests. The accent colour and the footer line are in **Settings › Email › Look of emails**. Details: [Email: settings](../self-hosting/email.md).

## Share cards

The [share images](share-images.md) of a project's pages use the logo of its brand. No second upload is needed.

- **Which image:** the logo. Where the logo stands on a dark colour, the logo for dark backgrounds. Without a logo, the mark.
- **Only the project's own brand.** Share cards are public, so an organization's logo never appears on them by itself.
- **Another logo for the cards:** set it in **SEO › Share images**: under **Look**, click **Change for cards only**. It counts for all websites or for one. It wins over the brand.

## Activity, imports and deletion

- **Activity:** each image change is `project.brand_updated` or `organization.brand_updated` ("Changed the project's logo"). The display name is part of the settings change.
- **Imports and restores:** a project archive brings the display name. The images stay the project's own, and the import report says so.
- **Settings files:** `brand` is not part of a settings file; set it in the Studio or with the tools above.
- **Deleting a project for good, or an organization,** deletes its brand files.

## Errors

- `400 invalid_brand_image`: the image breaks a rule. `details.rule` names it (`square`, `min_size`, `min_height`, `max_size`, `dimensions`, `unreadable`), and the hint gives the slot's rules.
- `413 payload_too_large`: the file is over 1 MB.
- `415 unsupported_media_type`: not an SVG, PNG, JPEG or WebP file. `415 invalid_svg`: an SVG the sanitizer refuses.
- `400 bad_request`: an image file name sent in `settings.brand` (images go through the `brand/<slot>` routes), or a display name over 24 characters.
- `404 not_found`: a slot other than `logo`, `logoDark` or `mark`.
