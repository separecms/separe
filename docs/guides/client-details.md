---
updated: 2026-12-13
---

# Client details

Record more about the browser or app behind an event: its browser, operating system, device type and country, a shortened or hashed IP address, and the screen size a website sends with a form. Use it to spot spam patterns in submissions, to see where a sign-in or a token's use came from, and to answer "was this me?".

Client details is an optional [module](../self-hosting/modules.md#client-details-client_details). It is off until an instance admin turns it on. While it is off, Separe records exactly what it records without it, and the settings keep one choice: [the IP address](#the-ip-address), which every log follows.

**On this page**

- [Turn it on](#turn-it-on)
- [What is recorded](#what-is-recorded)
- [The IP address](#the-ip-address)
- [The country](#the-country)
- [The screen size of a form](#the-screen-size-of-a-form)
- [Where you see it](#where-you-see-it)
- [Settings at three levels](#settings-at-three-levels)
- [Retention, export and erasure](#retention-export-and-erasure)
- [What agents read](#what-agents-read)
- [API and MCP](#api-and-mcp)

## Turn it on

1. An instance admin opens **Server admin › Modules & plugins** and turns on **Client details**.
2. Open **Server admin › Client details** to choose the areas, the IP mode and the retention.
3. Optional: give the server a [country database](../self-hosting/deployment.md#country-database), or trust a proxy that sends a geo header. Without either, no country is recorded.

From the command line:

```bash
npx separe-server instance on client_details
```

An agent with an instance admin's credential:

```json
{
  "tool": "update_settings",
  "arguments": {
    "scope": "instance",
    "section": "modules",
    "value": { "client_details": true },
    "confirm": true
  }
}
```

An organization administrator can turn it off for the organization's projects, and a project admin for one project, as with every module.

## What is recorded

Two areas, each with its own switch.

**Forms** (Submissions), for each submission a visitor sends:

- browser, operating system and device type (desktop, mobile, tablet, script), parsed from the user agent,
- the country,
- the IP address, [truncated, hashed or not at all](#the-ip-address),
- the screen size, when the website [sends it](#the-screen-size-of-a-form).

Test submissions from the Studio, MCP or the API are skipped: they come from your team, not a visitor.

**Security**:

- **Activity entries:** the device and country of every entry made in a request (a person, a token or an agent changing something). The entry's IP address follows [the IP address](#the-ip-address) setting, as every log does. Entries made by the server itself (jobs, schedules) have no client.
- **Sessions:** the country of each sign-in session, shown in Account › Sessions and an admin's view of a person's sessions.
- **Token use:** the client of the last use of each project token (OAuth connections to one project included), personal agent token and multi-project OAuth connection: device, country and the IP address. It is updated at most once a minute per token, sooner when the client changes.

What is never recorded by this module:

- the full IP address,
- the raw user agent (sessions and the activity log keep theirs as before),
- anything a website does not send itself: no cookies, no fingerprinting, no calls to an outside service.

## The IP address

The `ip` setting is the one IP policy of its level. It decides how these keep an address:

- client details (submissions, token use);
- the [activity log](activity.md#privacy);
- the [analytics request log](../self-hosting/analytics.md);
- sessions and token use.

The [security log](../self-hosting/security.md) is the exception: it keeps full addresses for a few days, to block attacks.

Three modes. The full address is not one of them.

- **Truncated** (the default): the last IPv4 octet and the last 80 bits of an IPv6 address are dropped. `203.0.113.77` is kept as `203.0.113.0`, and `2001:db8:1234:5678::1` as `2001:db8:1234::`. It names the network, not the device.
- **Hashed**: a keyed hash (HMAC-SHA256 with a key derived from `SEPARE_SECRET_KEY`). Without the key, the hash cannot be turned back into an address. There are two kinds:
  - **Logs** (the activity log, the analytics request log, sessions): a new hash each day. Repeat visits match within a day, not across days.
  - **Client details** (form submissions, token use): the same hash within the project, or the organization or server for records outside a project. Repeat senders stand out.
- **Not kept** (`"none"`): no address at all.

The activity and analytics settings show the mode in effect as *Follows Client details* with a link here.

The IP address setting works whether the module is on or not. While the module is off at a level, its Client details page shows only **IP address**, with a line and a link to turn the module on. Nothing else about the client is recorded until you do.

## The country

The country comes from, in this order:

1. a trusted proxy's geo header (Cloudflare `cf-ipcountry`, Vercel `x-vercel-ip-country`, CloudFront `cloudfront-viewer-country`, `x-country-code`), only when [`SEPARE_TRUSTED_PROXIES`](../self-hosting/security.md#trusted-proxies) trusts the proxy,
2. the local country database, [`SEPARE_GEOIP_DB`](../self-hosting/deployment.md#country-database).

Without either, the country is left out. The settings page says so.

A form posted from your server with a token, such as a Next.js server action, forwards the visitor's details itself:

- the address: the SDK option `clientIp`, sent as the header `X-Separe-Client-IP`;
- the user agent: the SDK option `clientUserAgent`, sent as the header `X-Separe-Client-User-Agent`.

Both are trusted only from tokens. The country of such a submission comes from the country database, because a proxy header there would be your server's. The Next.js example forwards both and the screen size.

## The screen size of a form

The website sends the visitor's screen size as the reserved input `_screen`, `"<width>x<height>"` in CSS pixels. With the SDK, in the browser:

```ts
import { createClient } from 'separe'

const client = createClient({ projectId: 'my-project', dataset: 'production' })

await client.forms.submit('contact', values, { screen: true })
```

`screen: true` reads `window.screen`. In a server action, pass the value the page sent: a string such as `"1440x900"` or `{ width, height }`.

A plain HTML form adds a hidden input and fills it with a line of script:

```html
<input type="hidden" name="_screen" id="screen">
<script>document.getElementById('screen').value = screen.width + 'x' + screen.height</script>
```

The value is checked whether the module is on or not: two whole numbers from 1 to 16384 joined by `x`. Anything else is refused with `422 invalid_screen`. While the module or its forms area is off, a valid `_screen` is accepted and discarded.

## Where you see it

- **Submissions:** the detail of a submission lists **Browser and system**, **Country**, **IP address (truncated)** or **(hashed)**, and **Screen**.
- **Activity:** an event's page shows **Device** and **Country**.
- **Account › Sessions** and **Server admin › Users › a person › Sessions:** the country of each session.
- **Settings › API › Tokens** (project tokens), **Account › Connections** (personal tokens and OAuth connections): under **Last used**, the device, country and address of the last use.

## Settings at three levels

The same settings exist for the server, an organization and a project:

- **Server:** Server admin › Client details. The server's IP mode and retention are the most any organization or project may choose.
- **Organization:** Organization settings › Client details (administrators).
- **Project:** Settings › Client details (project admins). Its days are set on **Settings › Data retention**, which this page links to.

The settings:

- **`forms`**, **`security`** (`true` or `false`, default `true`): an area is recorded where no level turns it off.
- **`ip`** (`"truncated"`, `"hashed"` or `"none"`, default `"truncated"`): the project's choice, else the organization's, else the server's. A level that asks for more than the server allows is refused (`400 invalid_client_details`, `details.max`).
- **`retentionDays`** (1 to 3650, default 90): the project's, else the organization's, else the server's. The server's value is the longest any level keeps. A project's value changes only on [Data retention](../reference/http-api/documents.md#data-retention): `PATCH /v1/projects/:projectId/retention { "clientDetails": 30 }`.

Sessions, personal tokens and multi-project OAuth connections belong to an account, not to a project, so they follow the server's settings.

While the module is off at a level, only `ip` can change there. The pages and routes stay, and the other settings keep their stored values for when the module is turned on.

## Retention, export and erasure

- **Retention:** a daily job deletes client details older than the retention in effect, also after you shorten it (a change applies at once). The records themselves (the submission, the event, the session, the token) stay. The job runs while the module is off too.
- **Export:** the Submissions export has `client.browser`, `client.os`, `client.device`, `client.country`, `client.ip` and `client.screen` columns (CSV) or `_client` (JSON) when a submission has them. The activity export has `browser`, `os`, `device` and `country` columns.
- **Erasure:** deleting a submission (in Submissions or by its form's retention) deletes its client details. Deleting an account deletes the details of its sessions, its personal tokens and its activity. Deleting a project or an organization deletes theirs. Revoked tokens and ended sessions lose theirs at the next daily run.
- **Where they live:** the table `client_details` of the server's database, never inside the document, its history, webhooks, GROQ or the public API. Server backups include it.

[Compliance](compliance.md#personal-data-gdpr) has the wider picture.

## What agents read

Agents read what they may read of the record, without the address:

- `list_submissions` returns `_client` with browser, system, device, country and screen size.
- Activity tools return `clientDetails` (device and country) to readers of the log (`activity:read`).
- Token lists read through `call_api` return `lastUsedClient` without `ip`.

The IP address is left out of every answer to an MCP tool, `call_api` included. People see it in the Studio and over the HTTP API.

## API and MCP

The settings, one route pair per level:

```http
GET   /v1/instance/client-details
PATCH /v1/instance/client-details
GET   /v1/organizations/:oid/client-details
PATCH /v1/organizations/:oid/client-details
GET   /v1/projects/:projectId/client-details
PATCH /v1/projects/:projectId/client-details
```

- **Who:** an instance admin, an organization administrator, a project admin (`admin`). Anyone else gets `403 forbidden`.
- **While the module is off** there: `GET` answers as usual, with `module.enabled: false`. `PATCH` accepts `ip` (and `dryRun`). Any other key answers `404 module_disabled`, with `details.allowed: ["ip"]` and a hint to turn the module on; nothing is saved.
- **PATCH body:** `{ forms?, security?, ip?, retentionDays?, dryRun? }`. A project's `retentionDays` is read only here: another value than the one in effect is `400 bad_request` with a hint to `PATCH …/retention`. Keys left out keep their value, `null` takes the level above again. `dryRun: true` returns the settings in effect after the change and saves nothing. Each change is recorded as `client_details.settings_updated`.

The answer:

```text
{ level, settings, effective, cap: { ip, retentionDays }, defaults, canManage,
  geoip: { database, trustedProxy }, module: { enabled, source } }
```

`module.source` is the level whose switch decided: `default`, `instance`, `organization` or `project`.

Use the stricter IP mode in one project, and a shorter retention, with `SEPARE` (the server's address), `PROJECT` and `TOKEN` set:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/client-details" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ip": "hashed" }'

curl -X PATCH "$SEPARE/v1/projects/$PROJECT/retention" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "clientDetails": 30 }'
```

With MCP, `get_settings` and `update_settings`, section `clientDetails`, scope `project`, `organization` or `instance`. The section exists while the module is off too, for `ip` only:

```json
{
  "tool": "update_settings",
  "arguments": {
    "section": "clientDetails",
    "value": { "ip": "hashed" },
    "dryRun": true
  }
}
```

Where the details appear in answers:

- `_client` on each submission of `GET …/forms/:dataset/:type/submissions` and the export,
- `clientDetails` on activity events,
- `country` on sessions,
- `lastUsedClient` on project tokens (`GET /v1/projects/:projectId/tokens`), personal tokens and OAuth connections (`GET /v1/auth/agent-access`).
