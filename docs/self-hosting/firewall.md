---
updated: 2026-12-10
---

# Firewall and bot protection

Turn on Separe's small built-in firewall when bots or abusive clients show up in [analytics](analytics.md). It blocks AI crawlers and scrapers, rate limits anonymous traffic, protects forms and sign-in, and temporarily bans addresses that keep failing.

It is off by default. Turn it on per project, or, as an instance admin, for the whole server. Rules are evaluated in memory, so it is cheap. It does not replace a CDN or WAF in front of a busy site ([what belongs there](#what-belongs-at-a-cdn-or-waf)).

> **Optional module.** The firewall is off until an instance admin turns it on in **Server admin › Modules & plugins**, with `separe-server instance on firewall` on the server, or with the `modules` section of MCP `update_settings` with `scope: "instance"`. While it is off, its screens, routes (`404 module_disabled`) and MCP tools are hidden. See [Optional modules](modules.md).

**On this page**

- [Two layers, one rule format](#two-layers-one-rule-format)
- [Modes](#modes)
- [Quick start](#quick-start)
- [Presets](#presets)
- [Rules](#rules)
- [Rate limits](#rate-limits)
- [Auto-ban and bans](#auto-ban-and-bans)
- [Live traffic](#live-traffic) (block a client from what you see)
- [Test console](#test-console)
- [Safety](#safety)
- [On your website (Next.js)](#on-your-website-nextjs)
- [Other frameworks](#other-frameworks) (Astro, SvelteKit, Nuxt, Cloudflare Workers)
- [Curated list updates](#curated-list-updates)
- [Public list sources](#public-list-sources)
- [Several processes on one host](#several-processes-on-one-host)
- [GeoIP](#geoip)
- [What belongs at a CDN or WAF](#what-belongs-at-a-cdn-or-waf)
- [Performance and analytics](#performance-and-analytics)
- [Reference](#reference)

## Two layers, one rule format

Bots mostly visit your **website**, not the CMS. The Separe API mostly sees your website's server and your agents. So the same rules can run in two places. A rule's `layer` says where:

- **`cms`:** inside Separe, before authentication. It sees every API, MCP, asset and Studio request, with the caller (anonymous, user, token, agent) and the route group.
- **`site`:** in your website. It sees every website request, with the visitor's IP, user agent and the platform's country header. It runs:
  - in Next.js `proxy.ts` (or `middleware.ts`), through [`withSepareFirewall`](#on-your-website-nextjs);
  - or in any framework's middleware, through [`createSiteFirewall`](#other-frameworks).
- **`both`:** both of the above.

The website helper pulls the project's website rules from the CMS, and evaluates them locally, with no round trip. It reports aggregated counters back, so blocks on the website show up in the Studio too.

## Modes

Each project, and the instance, has a mode:

- **off** (default): nothing runs.
- **monitor**: rules run and record what they would do (blocks show as "Would block"), but every request passes. Start here.
- **enforce**: blocks answer `403 firewall_blocked`. Rate limits answer `429 firewall_rate_limited`, with `Retry-After`. Bans apply (`403 firewall_banned`).

Where the rules apply:

- **Instance rules** apply to every request the server receives: sign-in, MCP, and every project.
- **Project rules** apply to that project's paths, and to MCP requests made with that project's token. The paths:

  ```text
  /p/<project>/…
  /v1/projects/<project>/…
  /images|thumbs|files/<project>/…
  ```

## Quick start

In the Studio, open **Settings › Firewall**. The firewall module must be on.

You need the `firewall:write` permission to change it. Project owners and admins have it. `analytics:read` is enough to look. The events (**Activity**: visitors' IP addresses, paths and tokens) need access without dataset or type limits, like changes. A role or token limited to some datasets or types gets `403 forbidden` there.

1. Switch to **Monitor**.
2. Under **Protection**, turn on the presets you want, for example *AI training crawlers and scrapers* and *Protect forms*, and save. Leave *AI search crawlers* off if you want to be cited in ChatGPT, Claude and Perplexity answers ([AI presets](#ai-presets-training-and-search)).
3. Watch **Activity** for a day. It lists what would have been blocked, and counts matches per rule. The recent events are a paged table (the last 300, newest first) with a filter by action, **Pause** for the live updates and **Refresh**.
4. Use **Test** to check a request you care about: your website's server, your office, an uptime monitor.
5. Switch to **Enforce**.

The same over HTTP, with a token that has `firewall:write`:

1. Turn on monitor mode and two presets:

   ```bash
   curl -X PATCH "$SEPARE/v1/projects/$PROJECT/firewall" \
     -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
     -d '{ "mode": "monitor", "presets": ["ai-training", "protect-forms"] }'
   ```

2. Explain how a request would be treated. Nothing is counted.

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/firewall/test" \
     -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
     -d '{ "userAgent": "Mozilla/5.0 (compatible; GPTBot/1.2)", "ip": "203.0.113.7" }'
   ```

**Agents** use [`get_firewall`, `update_firewall` and `test_firewall`](../reference/mcp-tools/instance.md#firewall). `update_firewall` needs `confirm: true`, and supports `dryRun: true`.

**The instance firewall** is in the Studio under **Server admin › Firewall**. An instance admin's personal agent token gets [`get_firewall`, `update_firewall` and `test_firewall` with `scope: "instance"`, and `update_firewall_lists`](../reference/mcp-tools/instance.md#instance-firewall).

## Presets

Presets are curated rule sets that you switch on as a whole. The user-agent lists they use ship with Separe, and carry a version, shown in the Studio and in snapshots. Instance admins can also [update the lists without a release](#curated-list-updates).

- **`ai-training`** (instance, project): blocks anonymous requests on both layers from:
  - crawlers that collect pages for AI training (GPTBot, ClaudeBot, meta-externalagent, Bytespider, …);
  - AI data providers (CCBot, Diffbot, …);
  - undocumented AI crawlers and scraping frameworks.

  It uses the `ai-training` and `scrapers` lists. It keeps your pages out of future models, and AI search can still find and cite you.
- **`ai-search`** (instance, project): blocks anonymous requests on both layers from crawlers that build the index that AI assistants search and cite (OAI-SearchBot, Claude-SearchBot, PerplexityBot, meta-webindexer, …). It uses the `ai-search` list. **Turning it on removes your site from ChatGPT, Claude and Perplexity search answers and citations.**
- **`empty-ua`** (instance, project):
  - Website: blocks requests without a user agent, or from HTTP tools (curl, python-requests, Go-http-client, …).
  - CMS: blocks only anonymous sign-in and form posts without a user agent, and anonymous form posts from HTTP tools. Your own website server calls the API with such a user agent, so other API requests are not covered.
- **`strict-anonymous-queries`** (instance, project): rate limits anonymous GROQ queries to 120 per minute, and other anonymous delivery reads to 600 per minute, per IP.
- **`protect-forms`** (instance, project): limits anonymous form submissions to 10 per minute per IP, and refuses them without a user agent. On the website: POST requests to 20 per minute per IP.
- **`protect-sign-in`** (instance): limits sign-in, setup and password-reset posts to 20 per minute per IP, on top of the per-account login throttle. It refuses them from HTTP tools, or without a user agent.
- **`secret-file-probes`** (instance): blocks anonymous requests for secret files and for scripts Separe never serves, and bans an address after 3 of them in 5 minutes, for an hour. In [monitor mode](#modes) it only logs, and the event says it would ban. The paths:
  - secret files and folders: `.env`, `.git/`, `.svn/`, `.hg/`, `.aws/`, `.ssh/`, `.DS_Store`, `.htaccess`, `.htpasswd`, also one folder deep (`/backup/.env`);
  - scripts of other servers: `*.php`, `*.asp`, `*.aspx`, `*.jsp`, `*.cgi`, `/cgi-bin/`, `phpinfo`, `/vendor/phpunit/`;
  - admin paths of other blog software: `/wp-admin`, `/wp-content/`, `/wp-includes/`.

  It checks only addresses outside the API and the media, so a document or file with such a name is never blocked. [Analytics](analytics.md#where-requests-come-from) tags the same paths as the `scanner` source.

Fetches that an assistant or agent makes because a person asked (ChatGPT-User, Claude-User, Perplexity-User, Google-Agent, …) are in no preset. The `ai-assistants` list is there for your own rules.

> [!TIP]
> Give your website a **read token**. Requests with a token are never "anonymous", so the anonymous presets, auto-ban and bans never touch your own builds and server-side fetches.

### AI presets: training and search

There are two kinds of AI crawler, with a preset each. So a site can keep its pages out of model training and still be cited in AI search:

| You want | Turn on |
|---|---|
| Stay out of model training, keep being cited in AI search (the usual choice) | `ai-training` |
| Stay out of AI training and AI search | `ai-training` and `ai-search` |

The [GEO plugin](../guides/geo.md#the-firewall-and-ai-crawlers) writes the same split into robots.txt. It warns when the firewall blocks search crawlers that robots.txt allows. `ai-training` alone is no conflict.

#### Which bots are in each list

The AI lists come from one catalogue, `AI_BOTS` in `separe/ai-bots`. The GEO plugin uses it for robots.txt too.

Every entry has a category from the vendor's own crawler page: [OpenAI](https://developers.openai.com/api/docs/bots), [Anthropic](https://support.claude.com/en/articles/8896518), Google ([common](https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers), [special-case](https://developers.google.com/crawling/docs/crawlers-fetchers/google-special-case-crawlers), [user-triggered](https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers)), [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers), [Apple](https://support.apple.com/en-us/119829), [Meta](https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers), [Amazon](https://developer.amazon.com/docs/amazonbot/amazonbot.html), [Mistral](https://docs.mistral.ai/robots), [Common Crawl](https://commoncrawl.org/ccbot), [DuckDuckGo](https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot), [You.com](https://you.com/docs/youbot) and [Ai2](https://allenai.org/crawler). Operators without a crawler page (ByteDance, Cohere, DeepSeek and smaller ones) are classified from [ai.robots.txt](https://github.com/ai-robots-txt/ai.robots.txt).

- **The `ai-training` list** (preset `ai-training`):
  - category `ai-training`: GPTBot, ClaudeBot, meta-externalagent, MistralAI-Training, Amazonbot, Bytespider, TikTokSpider, cohere-training-data-crawler, AI2Bot, Ai2Bot-Dolma, DeepSeekBot, PanguBot, Timpibot, ImagesiftBot, ICC-Crawler, SBIntuitionsBot, Cotoyogi, Kangaroo Bot, img2dataset, FriendlyCrawler, MyCentralAIScraperBot;
  - category `ai-data-provider`: CCBot, Diffbot, Omgilibot (`omgili/`), webzio-extended, Crawlspace, Brightbot, Sidetrade indexer bot, VelenPublicWebCrawler, Factset_spider, aiHitBot, Panscient, Echobot Bot;
  - category `ai-undocumented`: anthropic-ai and Claude-Web (retired Anthropic tokens), FacebookBot (not on Meta's page), cohere-ai, Novellum, Thinkbot, bigsur.ai, QualifiedBot.
- **The `ai-search` list** (preset `ai-search`), category `ai-search`: OAI-SearchBot, Claude-SearchBot, PerplexityBot, meta-webindexer, Amzn-SearchBot, MistralAI-Index, DuckAssistBot, Google-CloudVertexBot, YouBot, iaskspider, Andibot, LinerBot.
- **The `ai-assistants` list** (no preset), categories `ai-assistant`, `ai-agent` and `ai-coding-agent`:
  - ChatGPT-User, Claude-User, Perplexity-User, MistralAI-User, meta-externalfetcher, Amzn-User, Google-GeminiNotebook (and the older Google-NotebookLM), Gemini-Deep-Research;
  - the agents Google-Agent and Claude-Agent;
  - the coding agent Devin.

What to know:

- `Google-Extended` and `Applebot-Extended` are robots.txt tokens, not user agents. Googlebot and Applebot read them, so no firewall can match them. The GEO plugin puts them into robots.txt.
- Search engines (Googlebot, bingbot, Applebot, DuckDuckBot) are never in a list.
- The `scrapers` list (in the `ai-training` preset) has categories too: `scraper` (Scrapy, colly, …), `browser-automation` (HeadlessChrome, PhantomJS), `seo` (MJ12bot, DotBot, …) and `scanner`.
- `tools` entries are `http-library`.
- `GET /v1/instance/firewall/lists?entries=1` returns the category of every active entry, under `categories`.

## Rules

Custom rules cover what presets do not: allow your office, block an address range, rate limit one path, or log a suspicious pattern.

```json
{
  "id": "office",
  "description": "Our office never gets limited",
  "action": "allow",
  "match": { "ip": ["203.0.113.0/24", "2001:db8:42::/48"] }
}
```

- Each scope (a project, or the instance) holds up to 200 rules.
- Preset rules appear in events and analytics as `<preset>/<rule>`, for example `ai-training/ai-training` or `ai-training/scrapers`.

The fields:

- **`id`**: 1-64 characters: `a-z`, `0-9`, `-`, `_`. Unique in the scope. Shown in events, errors and analytics.
- **`action`**: `allow`, `block`, `rate_limit` or `log`.
- **`layer`**: `cms` (default), `site` or `both`. Instance rules are always `cms`.
- **`enabled`**: `false` keeps the rule, but skips it.
- **`match`**: the [conditions](#conditions).
- **`rateLimit`** (`rate_limit` only): for example `{ "requests": 60, "windowSeconds": 60, "by": "ip" }`. `by` is one of:
  - `ip`: per address. IPv6 is counted per /64;
  - `principal`: per token or user. CMS only;
  - `global`: all matching requests together.
- **`ban`** (`block` on the `cms` layer only): ban an address that this rule blocks `hits` times within `windowSeconds`, for `banSeconds`. For example `{ "hits": 3, "windowSeconds": 300, "banSeconds": 3600 }`. Limits: `hits` 1–10,000, `windowSeconds` 5–86,400, `banSeconds` 30 seconds to 30 days. Like [auto-ban](#auto-ban-and-bans), it counts and bans anonymous requests only. In monitor mode the event says it would ban.

### Conditions

All conditions of a rule must hold. Entries inside one condition are alternatives.

Both layers:

- **`ip`**: addresses and CIDRs, IPv4 and IPv6 (`10.0.0.0/8`, `2001:db8::/32`, IPv4-mapped forms). Up to 1000 entries.
- **`country`**: two-letter ISO codes. On the CMS, it needs [GeoIP](#geoip). On the website, it comes from the platform header (`x-vercel-ip-country`, `cf-ipcountry`).
- **`userAgent`**: case-insensitive substrings, or `/regex/`. Regexes with nested quantifiers or backreferences are refused, because they can be slow.
- **`userAgentList`**: curated lists: `ai-training`, `ai-search`, `ai-assistants`, `scrapers`, `tools` ([what is in them](#ai-presets-training-and-search)).
- **`emptyUserAgent`**: `true` for a missing or blank user agent, `false` for a present one.
- **`path`**: prefixes. `*` matches any characters, and a trailing `$` anchors the end: `/p/*/v1/data/query/`, `/checkout$`.
- **`method`**: `GET`, `POST`, …
- **`principal`**: `anonymous`, `user`, `token`, `agent` (MCP requests and personal agent credentials). Website visitors are always `anonymous`.
- **`missingHeaders`**: matches when any listed header is absent, for example `["accept-language"]`.
- **`not`**: conditions that must **not** all hold, one level deep. For example `{ "not": { "ip": ["10.0.0.0/8"] } }`.

CMS only:

- **`routeGroup`**: `delivery`, `query`, `mutate`, `assets`, `forms`, `auth`, `mcp`, `studio`, `management`, `other`.
- **`tokenId`**: API token ids.

### Order

1. **Allow** rules, in order. The first match ends the evaluation for that scope, and also skips bans.
2. **Bans**, for anonymous requests only.
3. All other rules, from top to bottom:
   - `block` ends the evaluation;
   - `log` records, and continues;
   - `rate_limit` counts the request, and ends the evaluation only when its limit is used up.
4. Preset rules come after your own rules.

The instance scope runs first, then the project scope. An allow rule only affects its own scope.

## Rate limits

Rate limits are token buckets kept in memory: `requests` per `windowSeconds`, refilled evenly. Each server process has its own buckets, unless you turn on the [shared backend](#several-processes-on-one-host).

The response over the limit:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 20
X-RateLimit-Limit: 3
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 20

{
  "error": {
    "code": "firewall_rate_limited",
    "message": "…",
    "details": { "ruleId": "q", "limit": 3, "windowSeconds": 60, "retryAfter": 20 },
    "hint": "…"
  }
}
```

The firewall comes on top of the limits Separe already has: per API token, per agent credential, per login account, and per form. Those keep their own error code, `rate_limited`.

## Auto-ban and bans

Auto-ban works like fail2ban. An address that collects `threshold` counted responses within `windowSeconds` is banned for `banSeconds`.

```json
{
  "autoBan": {
    "enabled": true,
    "statuses": [401, 403, 429],
    "threshold": 30,
    "windowSeconds": 60,
    "banSeconds": 600,
    "persist": false
  }
}
```

- **Limits.** `threshold` 3–10,000, `windowSeconds` 5–3600, `banSeconds` 30 seconds to 7 days. `statuses` are 4xx codes.

- **Anonymous only.** Only anonymous requests count, and bans only stop anonymous requests. Signed-in users and API tokens keep working.
- **`statuses`**: which responses count. The default counts failed authentication, refusals and rate limits, so a bot that keeps hitting a limit gets banned. `404` is off by default, because a website that looks up missing documents without a token would ban itself.
- **IPv6** addresses are banned per /64.
- **Storage.** Bans live in memory, with their expiry. `persist: true` also stores auto-bans in the database, written in the background, never on the request path. Manual bans are always stored. Expired bans are deleted from the database every hour, also while the module is off.
- **The answer.** Banned requests get `403 firewall_banned`, with `Retry-After`.
- **Rule bans.** Auto-ban counts responses. A block rule with [`ban`](#rules) counts its own matches, for paths no real client asks for: the `secret-file-probes` preset uses it. Its bans show under **Bans** with the rule id.

Ban or unban by hand:

- under **Bans**, or from an event in **Activity**;
- with `POST /v1/projects/:id/firewall/bans` and `DELETE …/bans?ip=`;
- with `update_firewall` (`ban`, `unban`).

To block a client you found in the logs, use **Block…** in [Live traffic](#live-traffic), Sign-ins or Analytics.

## Live traffic

**Server admin › Security › Live traffic** shows what the firewall sees as it happens. An instance admin opens it; it is part of this module and hidden while the module is off.

It lists the security traffic of the [security log](security.md#sign-ins-and-live-traffic):

- **Firewall decisions:** blocks, rate limits and the rules a monitor-mode firewall would have applied.
- **Probes:** requests for secret files and scripts that scanners try on every server (`/.env`, `/.git/config`, `/backup.sql`, `*.php`, …). Separe never serves them, so every such request is a probe. The list is the one of the [Secret-file probes](#presets) preset, which also blocks and bans them; Live traffic records probes with or without it.
- **Refused requests:** `401` and `403` answers to anonymous clients.
- **Bans:** an address banned or unbanned, by hand or by auto-ban.
- **Sign-ins:** every attempt, the same events as Sign-ins.

**All traffic** switches the list to every request in the [analytics](analytics.md) request log (it needs the analytics module).

### What a row shows

Each row has a type, shown by an icon and a word:

- **Person:** a browser.
- **Bot:** a crawler or a known bot, with its name and category.
- **Agent:** an AI agent or an API client of an agent.
- **Warning:** a probe, a refused request, a failed sign-in or a monitor-mode match.
- **Blocked:** the firewall refused it.

Then the method and path, the time, the address with its country and host name, the status, who it was, and how long it took. Repeats from one client within a minute are one row with a count (`12×`).

Click a row for its details:

- one plain sentence of what happened;
- the request id, route group, project and dataset, referrer and origin, duration and size;
- the query string, with secrets removed;
- the address's counts (last hour, 24 hours, accounts tried), and whether it is banned now.

### Live updates

- **Live** is on by default. New events arrive over Server-Sent Events, never by polling each row.
- The feed pauses while you point at the list or scroll down, and resumes when you leave. **Pause** stops it on purpose.
- Turn **Live** off to see a period with its totals, chart and top lists (addresses, paths, rules, user agents).

### Act on a client

From a row's menu (**…**):

- **Block…** opens the Block dialog.
- **Allow** adds the address to the server's `allowed-clients` rule.
- **See all from this address** filters the list.
- **Look up the client** opens the client sheet: counts, network, host name, place, the accounts it tried, its user agents and its bans.

The Block dialog:

- **What:** the address, or its network (an IPv4 /24, an IPv6 /64).
- **Where:** the whole server, or one project.
- **How long:** 1 hour, 24 hours, 7 days, or permanent.
  - A timed block is a ban: it ends on its own, and **Bans** lifts or extends it.
  - Permanent adds the target to the scope's `blocked-clients` rule, under **Firewall › Rules**.
- **Preview:** how many security events and logged requests the block would have matched in the last 24 hours, before you confirm.
- **Mode:** when the firewall of that scope is off or in monitor mode, nothing is refused. The dialog offers to turn it on (enforce), to monitor only, or to leave it.

Blocks never stop signed-in people or API tokens. A block that would lock you out is refused, like any firewall change ([Safety](#safety)).

**Bans** (top right) lists the bans of every scope: target, reason, scope, when it ends and how many requests it refused. **Unblock** lifts one; **Extend 24 hours** bans it again from now.

### Look up the owner

**Look up the owner** in the client sheet asks a public registry who holds the network (RDAP, through `https://rdap.org`).

- It runs only when an instance admin clicks it, and sends that address to the registry.
- The answer is cached for a day per network.
- Documentation and private ranges are in no registry: `404 rdap_not_found`. A registry that does not answer gives `502 rdap_unavailable`.

Host names come from reverse DNS. They are cached for an hour, and the page never waits more than a moment for them. Turn **Look up host names** off under **Settings** to send no DNS queries at all.

### For agents and scripts

- MCP: `list_traffic`, `block_client` and `unblock_client` ([MCP: instance firewall](../reference/mcp-tools/instance.md#instance-firewall)). `block_client` takes `dryRun: true` and returns the preview.
- CLI, on the server:

  ```bash
  separe firewall block 203.0.113.66 --duration 24h --reason "Password spraying" --dry-run
  separe firewall                 # the lists and every ban
  separe firewall unblock 203.0.113.66
  ```

- HTTP: `/v1/instance/firewall/traffic`, `/block`, `/unblock`, `/allow` and `/bans/all` ([HTTP: firewall](../reference/http-api/operations.md#firewall)).

## Test console

**Test** simulates a request. Nothing is counted, and it can test unsaved changes.

1. Enter the path, method, IP, user agent, caller and, for projects, the layer.
2. Run it. It shows the outcome and, for the instance and the project, every rule with:
   - *match*;
   - *no match*, with the first condition that failed;
   - *not reached*.

Over the API, send the request to test to `POST /v1/projects/:id/firewall/test`. Every field is optional: `ip`, `userAgent`, `path`, `method`, `principal`, `tokenId`, `country`, `headers`, `layer` (`cms` or `site`), `instanceAdmin` and `settings`, a patch to test before saving.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/firewall/test" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "layer": "site",
    "path": "/contact",
    "method": "POST",
    "ip": "203.0.113.7",
    "userAgent": "curl/8.7.1",
    "settings": { "mode": "enforce", "presets": ["empty-ua"] }
  }'
```

## Safety

- **Instance admins are never blocked** when signed in. MCP tools that run their HTTP route in-process (including `call_api`) are never evaluated twice.
- **No self-lockout.** A change in enforce mode is refused with `400 firewall_self_lockout` when it would block:
  - the person or agent making it;
  - a recent session (last 7 days) of the project's owners and admins;
  - at the instance level, instance admins' sign-in.

  The error lists who would be blocked, by which rule. Add an allow rule for them first, narrow the rule, or use monitor mode.
- **Break glass.** The firewall is an [optional module](modules.md). When a rule locked everyone out, turn the module off on the server:

  ```bash
  separe-server instance off firewall
  ```

  1. The running server picks the change up within seconds. Every rule, limit and ban stops applying.
  2. Get back in, and fix the rule.
  3. Turn the module on again:

     ```bash
     separe-server instance on firewall
     ```
- **Audit.** Every change is in the audit log: `firewall.update`, `firewall.ban`, `firewall.unban`, `firewall.lists.update`.

## On your website (Next.js)

`withSepareFirewall` from `separe/next` runs the project's website rules in your proxy. It has no dependencies, and works in the Edge and Node runtimes.

```ts
// proxy.ts (Next 16) or middleware.ts (Next 15)
import { withSepareFirewall, createSepareProxy } from 'separe/next'
import routing from './separe.routing.json'

export const proxy = withSepareFirewall(createSepareProxy({ config: routing }), {
  apiUrl: process.env.SEPARE_URL!,          // https://cms.example.com
  projectId: process.env.SEPARE_PROJECT_ID!,
  token: process.env.SEPARE_READ_TOKEN!,    // a read token; proxy.ts runs on the server only
})

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
```

Without other middleware, pass the options alone:

```ts
export const proxy = withSepareFirewall({ apiUrl, projectId, token })
```

How it works:

- **The snapshot.** It fetches `GET /v1/projects/:id/firewall/snapshot`: the website rules, with presets expanded and lists inlined. It revalidates it in the background every `revalidate` seconds (default 60), with `If-None-Match`, like the routing snapshot.
- **Fails open.** Until the first snapshot arrives (`timeoutMs`, default 1500 ms), and while the CMS is unreachable, requests pass. It keeps the last good snapshot.
- **Answers.** Blocks answer a plain-text `403`, and rate limits `429` with `Retry-After`. Replace them with `blockedResponse(decision, request)`.
- **Buckets per instance.** Rate-limit buckets live in the process (or edge isolate). So limits are per instance of your website, not global. For hard global limits, use your platform's rate limiting.
- **Reports.** Every `reportInterval` seconds (default 30), it posts aggregated counters (rule, action, count) to `POST …/firewall/report`. They appear in **Activity** as website entries, and in the per-rule counters. Turn it off with `report: false`.
- **Client IP:** `x-real-ip`, else the first `x-forwarded-for` entry, which Vercel, Netlify and most proxies set. Behind something else, pass `getIp(request)`. Country: `getCountry(request)`.

To skip the CMS at runtime, pass a static `snapshot`. To keep the rules working when the CMS is down, bundle one as `fallbackSnapshot` (next section).

### Bundled snapshots for static and edge sites

A website on an edge runtime, or one built statically and served by a small proxy, should not depend on the CMS being reachable.

1. Pull the rule snapshot at build time, in the website's build (CI), with a read token of the project:

   ```bash
   npx separe pull firewall \
     --url "$SEPARE_URL" --project "$SEPARE_PROJECT_ID" --token "$SEPARE_READ_TOKEN" \
     --out separe.firewall.json
   ```

2. Bundle it as `fallbackSnapshot`:

   ```ts
   // proxy.ts
   import { withSepareFirewall } from 'separe/next'
   import fallbackSnapshot from './separe.firewall.json'

   export const proxy = withSepareFirewall({
     fallbackSnapshot,                          // rules from the build
     apiUrl: process.env.SEPARE_URL!,          // still pulls fresh rules when the CMS is reachable
     projectId: process.env.SEPARE_PROJECT_ID!,
     token: process.env.SEPARE_READ_TOKEN!,
   })
   ```

What happens:

- The bundled rules apply from the first request. The helper does not wait for the CMS.
- When the CMS answers, its snapshot replaces the bundled one, and is revalidated every `revalidate` seconds.
- When it does not answer, the last good snapshot stays: the bundled one, or the last one fetched. Nothing fails open while a snapshot is known.
- Without `apiUrl`, `projectId` and `token`, pass the file as `snapshot` instead. The rules are then fixed until the next build, and nothing is reported back.
- The file contains your website rules and the inlined user-agent lists, and no secrets. `listsVersion` and `version` tell you which lists and rules it holds. Rebuild to pick up changes.

## Other frameworks

`createSiteFirewall` from `separe/firewall/site` is the same website firewall for any framework that has a Web `Request`: Astro, SvelteKit, Nuxt/Nitro, Cloudflare Workers, Hono, Bun and Deno. It has no dependencies, and `withSepareFirewall` is built on it.

```ts
import { createSiteFirewall } from 'separe/firewall/site'

// or { snapshot }, plus fallbackSnapshot, revalidate, …
const firewall = createSiteFirewall({ apiUrl, projectId, token })
// blocked: a 403 or 429 Response to return, or null to let the request through
const blocked = await firewall.check(request, { ip, country, waitUntil })
```

It takes the same options as `withSepareFirewall`, and works the same way: the snapshot is fetched and revalidated in the background, it fails open until the first snapshot (or uses `fallbackSnapshot`), it answers `403` or `429`, it supports monitor mode, and it reports counters every `reportInterval` seconds.

`check` takes what your framework knows about the request:

- **`ip`**: the client address. Pass the framework's own value, which reads the platform's header for you. Without it, `x-real-ip` or the first `x-forwarded-for` entry is used, which a client can set when no proxy overwrites it. `getIp(request)` in the options replaces both.
- **`country`**: a two-letter code, if your platform gives one. Without it: `x-vercel-ip-country`, `cf-ipcountry`, or `request.cf.country` in a Cloudflare Worker.
- **`waitUntil`**: the platform's `waitUntil`, so a counter report finishes after the response on serverless and edge runtimes.

What to know:

- **Create the firewall once** per process or isolate, not per request. The snapshot cache and rate-limit buckets live in it. The snippets create it on the first request (`??=`), so a build without the variables still works.
- **Keep the read token on the server.**
- **Prerendered pages.** Static pages built ahead of time have no request to check. Skip the firewall while prerendering, as the snippets do.
- **Purely static sites.** The firewall has to live in the server, CDN or edge function in front of it.

### Astro

In `src/middleware.ts`, for pages rendered on demand, with the variables declared with `astro:env`:

```ts
import { defineMiddleware } from 'astro:middleware'
import { SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN } from 'astro:env/server'
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export const onRequest = defineMiddleware(async (context, next) => {
  if (context.isPrerendered) return next()   // built at build time: no visitor
  firewall ??= createSiteFirewall({
    apiUrl: SEPARE_URL,
    projectId: SEPARE_PROJECT_ID,
    token: SEPARE_READ_TOKEN,
  })
  const blocked = await firewall.check(context.request, { ip: context.clientAddress })
  return blocked ?? next()
})
```

### SvelteKit

In `src/hooks.server.ts`. Combine it with other hooks through `sequence`.

```ts
import type { Handle } from '@sveltejs/kit/hooks'
import { building } from '$app/env'
import { SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN } from '$app/env/private'
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export const handle: Handle = async ({ event, resolve }) => {
  if (building) return resolve(event)   // prerendering: no visitor
  firewall ??= createSiteFirewall({
    apiUrl: SEPARE_URL,
    projectId: SEPARE_PROJECT_ID,
    token: SEPARE_READ_TOKEN,
  })
  const blocked = await firewall.check(event.request, { ip: event.getClientAddress() })
  return blocked ?? resolve(event)
}
```

### Nuxt / Nitro

In `server/middleware/firewall.ts`, with the `separe` runtime config of the [Nuxt guide](../guides/frameworks/nuxt.md). Returning a `Response` ends the request. Returning nothing continues.

```ts
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export default defineEventHandler(async (event) => {
  const { url, projectId, readToken } = useRuntimeConfig(event).separe
  firewall ??= createSiteFirewall({ apiUrl: url, projectId, token: readToken })
  // xForwardedFor: true only behind a proxy that sets the header (Vercel, Netlify, nginx)
  const ip = getRequestIP(event, { xForwardedFor: true })
  const blocked = await firewall.check(toWebRequest(event), { ip })
  if (blocked) return blocked
})
```

On Nitro 3 (h3 2), the request is already a web `Request`. Pass `event.req` and `{ ip: event.req.ip }`.

### Cloudflare Worker

Bindings are only known inside `fetch`:

```ts
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site'

let firewall: SiteFirewall | undefined

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    firewall ??= createSiteFirewall({
      apiUrl: env.SEPARE_URL,
      projectId: env.SEPARE_PROJECT_ID,
      token: env.SEPARE_READ_TOKEN,
    })
    const blocked = await firewall.check(request, {
      ip: request.headers.get('cf-connecting-ip') ?? '',
      waitUntil: (p) => ctx.waitUntil(p),
    })
    return blocked ?? fetch(request)   // or your app, or env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>
```

- The country comes from `request.cf.country`.
- Rate-limit buckets live in the isolate, so limits are per isolate. Use Cloudflare's rate limiting rules for hard global limits.

### The engine on its own

- `separe/firewall` exports `compileFirewall`, `evaluateFirewall`, `explainFirewall` and `TokenBuckets`.
- `separe/firewall/site` exports `firewallDecision(request, program)` and `compileSnapshot(snapshot)`.

## Curated list updates

The user-agent lists (`ai-training`, `ai-search`, `ai-assistants`, `scrapers`, `tools`) change faster than Separe releases. Instance admins can replace them with a newer **lists document**: a versioned JSON file that is data, never code.

```json
{
  "format": "separe-firewall-lists/1",
  "version": "2026.12.1",
  "description": "Adds NewBot to the AI training crawlers",
  "lists": {
    "ai-training": ["GPTBot", "ClaudeBot", "CCBot", "NewBot"]
  }
}
```

### Apply a lists document

There are four ways, all with the same validation:

- **From a URL.** Set the variable below. The server checks it 30 seconds after start and every 24 hours.

  ```bash
  SEPARE_FIREWALL_LISTS_URL=https://…/separe-firewall-lists.json
  ```

  - Check on demand with **Instance firewall › Protection › Curated lists › Check for updates**, with `POST /v1/instance/firewall/lists` and `{}`, or with `update_firewall_lists` without arguments.
  - HTTPS only, through the [outbound guard](security.md#outbound-requests-ssrf). Private addresses and plain `http://` work only with `SEPARE_ALLOW_PRIVATE_NETWORK=1`, or on a loopback site address.
  - At most 512 KB, and 15 seconds.
  - A failed download keeps the active lists.
- **From a file**, on the CMS host. Dry-run it first. A running server picks it up within a minute.

  ```bash
  npx separe-server firewall update-lists --file lists.json --dry-run
  npx separe-server firewall update-lists --file lists.json
  ```

- **Over the API:** `POST /v1/instance/firewall/lists` with `{ "document": { … }, "dryRun": true }`, then without `dryRun`.
- **By an agent:** `update_firewall_lists` with `document` and `dryRun: true`, then `confirm: true`.

What to know:

- A dry run returns the entries added and removed per list.
- **Reset.** `{ "reset": true }`, **Reset** in the Studio, or the command below go back to the built-in lists.

  ```bash
  npx separe-server firewall update-lists --reset
  ```

- The Studio shows the active version, and where it came from, on both firewall pages.
- Snapshots carry it as `listsVersion`, so websites fetch the new lists with their next revalidation.

### The lists document

- **`version`:** dotted numbers (`2026.12.1`).
  - An update must be newer than the active lists. Otherwise it answers `409 firewall_lists_outdated`, and `force: true` replaces them anyway.
  - A version older than the lists built into the running release is always refused. When a Separe release ships newer built-in lists than the stored document, the built-in lists win.
- **`lists`:** any of the five names.
  - Each list replaces the built-in one completely, so send the full list.
  - Lists you leave out keep the built-in entries.
- **Entries** follow the rules of the `userAgent` condition: case-insensitive substrings or `/regex/`, at most 200 characters, no nested quantifiers or backreferences, and at most 500 entries per list.
- **Protected user agents.** No entry may match an ordinary browser, a search engine or a link preview. A document that would is refused with `400 invalid_firewall_lists`, with the failing entry in `details.errors`. The protected ones:
  - browsers: Chrome, Safari, Firefox, Edge, Opera, Samsung Internet;
  - search engines: Googlebot, Bingbot, DuckDuckBot, Applebot, Baidu, Yandex, Naver, Seznam, Sogou, Qwant;
  - link previews: Facebook, Twitter, Slack, LinkedIn, Discord, Telegram, WhatsApp, Pinterest, Reddit and Mastodon.

## Public list sources

Two public, MIT-licensed lists can feed the curated lists, so you do not have to maintain a lists document yourself.

You choose the sources: **none** (the default: the built-in lists exactly as they ship), one, or both. Nothing is downloaded until you check, and nothing changes until you apply.

- **`ai-robots-txt`:** [ai.robots.txt](https://github.com/ai-robots-txt/ai.robots.txt) (`robots.json`). MIT, © ai.robots.txt contributors. Separe takes every user-agent token (about 200), with its purpose:
  - AI training crawlers, data providers and undocumented AI crawlers into `ai-training`;
  - AI search crawlers into `ai-search`;
  - AI assistants and agents into `ai-assistants`.
- **`crawler-user-agents`:** [monperrus/crawler-user-agents](https://github.com/monperrus/crawler-user-agents) (`crawler-user-agents.json`). MIT, © Martin Monperrus and contributors. Separe takes only:
  - HTTP libraries, into `tools`;
  - SEO crawlers, security scanners and browser automation, into `scrapers`.

  Search engines, link previews, feed readers, uptime monitors, advertising, archivers, academic crawlers and AI crawlers are left out.

`SEPARE_FIREWALL_LISTS_URL` stays as an extra, custom source. A check downloads it too, and a newer lists document there is part of the same diff.

### In the Studio

1. Open **Server admin › Firewall › Protection › Curated lists**.
2. Switch the sources on.
3. Click **Check for updates**. It downloads them, and shows the change per list: added and removed entries, each with its source and category, plus what was skipped and why.
4. Click **Apply**. It makes exactly that change.

**Reset** goes back to the built-in lists. The card shows the last check and apply, and **List updates** shows the history.

### Over HTTP, by agents and on the host

Over HTTP (instance admins):

1. Choose the sources:

   ```bash
   curl -X PUT "$SEPARE/v1/instance/firewall/lists/sources" -b "$COOKIE" -H "X-CSRF-Token: $CSRF" \
     -H 'Content-Type: application/json' -d '{ "sources": ["ai-robots-txt", "crawler-user-agents"] }'
   ```

2. Check. This is the dry run, and it answers `{ id, diff, counts, sources, skipped, upToDate }`.

   ```bash
   curl -X POST "$SEPARE/v1/instance/firewall/lists/check" -b "$COOKIE" -H "X-CSRF-Token: $CSRF"
   ```

3. Apply, with the check's id:

   ```bash
   curl -X POST "$SEPARE/v1/instance/firewall/lists/apply" -b "$COOKIE" -H "X-CSRF-Token: $CSRF" \
     -H 'Content-Type: application/json' -d '{ "checkId": "<id from the check>" }'
   ```

**Agents** read the sources with `get_firewall { scope: "instance", listSources: true }` and change the lists with `update_firewall_lists`: `sources` with `confirm: true` to choose, `dryRun: true` for the check (it downloads the sources and returns a `checkId`), then the `checkId` with `confirm: true` ([MCP tools](../reference/mcp-tools/instance.md#instance-firewall)).

**On the host** ([CLI](../reference/cli/server.md#firewall)):

```bash
npx separe-server firewall                                                                    # the lists in use and their sources
npx separe-server firewall update-lists --sources ai-robots-txt,crawler-user-agents --dry-run  # choose the sources and check
npx separe-server firewall update-lists --sources ai-robots-txt,crawler-user-agents            # choose and apply
npx separe-server firewall update-lists                                                       # later: download and merge again
```

### How apply works

- **On top of the lists.** The built-in lists (or the lists document in use) stay as they are. Source entries are added on top, and each one records its source and category.
- **Duplicates.** An entry the lists already have, or already match (the token, or every example user agent the source gives for it), is skipped as a duplicate.
- **Checks expire.** A check is applied within an hour, with its `checkId`. Applying an older check, the same check twice, or a check made before someone else changed the lists is refused with `409 firewall_lists_check_expired`. Check again. `apply` without a `checkId` checks and applies in one go.
- **Turning a source off** removes its entries at the next check and apply. A source that cannot be downloaded keeps the entries it added before, and its error shows in the check.
- **Reset** (`{ "reset": true }`, `separe-server firewall update-lists --reset`) removes the source entries and any lists document. The source selection stays.
- **Versions.** A check records each source's ETag, SHA-256 and fetch time. When nothing changed upstream, it says **up to date**.
- **Size.** Lists that take source entries can grow beyond 500 entries, because crawler-user-agents adds several hundred scrapers. The cap is 2,000 per list.

### Mapping table

ai.robots.txt describes each agent with a free-text `function`. Separe maps it to a category, and the category to a list.

- Every entry keeps its category: `category` in the diff, and in `?entries=1`.
- The categories are the same as the built-in catalogue's. So a source entry lands in the same preset as a built-in one.

The known `function` values (case and a trailing period are ignored):

- **AI Data Scrapers**, AI data scraper, AI LLM Scraper, LLM training, LLM/AI training, AI model training, Training language models, Scrapes data → category `ai-training`, list `ai-training`.
- **AI Search Crawlers**, Search result generation, Collects data for AI search, Collects data for AI natural language search → category `ai-search`, list `ai-search`.
- **AI Data Providers**, Data is sold → category `ai-data-provider`, list `ai-training`.
- **Undocumented AI Agents** → category `ai-undocumented`, list `ai-training`.
- **AI Assistants**, Retrieves data to provide responses to user-initiated prompts, Takes action based on user prompts → category `ai-assistant`, list `ai-assistants`.
- **AI Agents** → category `ai-agent`, list `ai-assistants`.
- **AI Coding Agents** → category `ai-coding-agent`, list `ai-assistants`.

Other values are matched by keywords. The first match wins:

1. *user-initiated*, *user prompts*, *on behalf of* → `ai-assistant`;
2. *not used for training* → `ai-search`;
3. *train*, *LLM*, *language model*, *machine learning*, *dataset* → `ai-training`;
4. *search*, *answer*, *index* → `ai-search`;
5. *crawl*, *scrape*, *spider*, *collect*, *data* → `ai-training`;
6. *assistant*, *agent*, *companion*, *translation*, *chat* → `ai-assistant`.

Anything else is `ai-unclassified`, in `ai-training`. An AI crawler whose purpose is unknown is blocked with the training crawlers, not with the search crawlers.

crawler-user-agents tags map as:

- `http-library` → `http-library`, in `tools`;
- `browser-automation`, `scanner` and `seo` → the same category, in `scrapers`.

### Safety rules

Source data is data, never code. It is checked before anything reaches a list.

- **Policy tokens**, such as `__usage_ai-training`, are robots.txt signals, not user agents. They are skipped.
- **Tokens.** Distinctive tokens (with a digit or punctuation, or ending in *Bot*, *Spider*, *Crawler*, *Agent*, *User* …) become case-insensitive substrings, like the built-in entries. Plain words (`Spider`, `Code`, `OpenAI`) would match unrelated user agents and URLs. So they match only as a product token: at the start or after a space, `(` or `;`, and followed by `/`, `;`, `)`, a space or the end.
- **Regular expressions** (crawler-user-agents) become substrings when they are only literal text: `[wW]get` → `wget`, `BLEXBot\/` → `BLEXBot/`.
  - Otherwise, they are kept as `/regex/` only within a linear subset: literals, escapes such as `\d`, character classes, groups with `|`, `^` and `$`, and repetition of a single character or class.
  - Lookarounds, backreferences, named groups, repeated groups, more than one unbounded repetition, and bounds above 100 are refused. So there is no ReDoS.
  - A converted pattern must still match the source's own example user agents.
- **The protected user agents** ([above](#the-lists-document): browsers, search engines, link previews) may not match any entry.
  - For crawler-user-agents, the source's own examples of search engines, link previews, feed readers and uptime monitors are checked too.
  - Today this skips, for example, `Applebot` and `facebookexternalhit` from ai.robots.txt (Apple's search crawler and Facebook's link preview), and `Spider`, which would match Sogou's search crawler.
- **Too generic.** Entries shorter than three letters or digits are skipped.

Every skipped entry is reported with its reason: `policy_token`, `invalid`, `excluded_category`, `unsupported_regex`, `unsafe_regex`, `too_generic`, `protected_agent` or `duplicate`.

### Activity log

Every check, apply, reset and source change is written to the instance [audit log](../reference/http-api/accounts.md#users):

- the actions `firewall.lists.check`, `firewall.lists.apply`, `firewall.lists.reset` and `firewall.lists.sources`, and `firewall.lists.update` for a lists document;
- with who did it, and when;
- the sources and their versions (ETag, SHA-256 prefix, fetch time);
- the entries added and removed per list, the skipped entries per reason, and any download errors.

Read it:

- `GET /v1/instance/firewall/lists/history` returns these entries, newest first;
- the Studio shows them under **List updates**;
- `get_firewall { scope: "instance", listHistory: true }` gives them to agents.

## Several processes on one host

By default, every Separe process keeps its own rate-limit buckets, bans and compiled rules. Behind a load balancer with several Node processes on one machine (the same data directory), turn on the shared backend:

```bash
SEPARE_FIREWALL_SHARED=sqlite   # default: memory
```

- **The request path stays in memory.** Nothing is read or written on disk per request.
- **Sync every 250 ms.** Each process pushes, in one short transaction, what it consumed per bucket, its new bans and unbans, and its settings and list changes. It pulls what the other processes changed. The file is `firewall-shared.db`, next to `separe.db`.
- **Rate limits hold across the processes.** The shared balance is the sum of what all of them let through. A client that spreads requests over N processes can overshoot by what it sends within one sync interval, never more.
- **Bans** (manual and automatic) and unbans reach every process within one interval. Auto-ban counts failed requests per process. So with N processes, the effective threshold is up to N times higher. Lower `threshold` accordingly.
- **Settings and list changes** made in one process are applied by the others at their next sync. Without the shared backend, other processes keep their compiled rules until they restart.
- **Events and per-rule counters** stay per process. The Studio shows the activity of the process that answered.
- **The file is a cache** (WAL, no fsync). Deleting it resets counters, and forgets bans that are not persisted.
- **Skipped syncs.** When another process holds the lock, a sync is skipped, and its counts are carried to the next one. The Instance firewall page shows the number of syncs, skipped syncs and errors.

For several machines, put the limits at your CDN or load balancer.

## GeoIP

Country rules on the CMS layer need a local country database in MaxMind format (`.mmdb`).

1. Download DB-IP Lite Country (free, no account) or GeoLite2 Country (free, with a MaxMind account), or use GeoIP2 Country/City.
2. Set the path:

   ```bash
   SEPARE_GEOIP_DB=/data/geoip/dbip-country-lite.mmdb
   ```

3. Restart Separe. It reads the file once at start, with no network calls and no dependency.

Step by step with Docker Compose, the monthly update and the attribution DB-IP asks for: [Country database](deployment.md#country-database).

Without it, the country condition is hidden in the Studio, and refused with `400 firewall_geoip_unavailable`. Website rules always have the country from the platform header.

## What belongs at a CDN or WAF

The firewall stops the usual nuisances. Put these in front of Separe and your website instead:

- **Volumetric attacks and DDoS.** The firewall runs in the Node process, after TLS and HTTP parsing, so a flood still costs CPU. A CDN absorbs it.
- **Large address lists and reputation feeds.** Rules accept up to 1000 addresses each. Threat-intelligence lists with millions of entries belong at the edge.
- **Global rate limits across several machines.** Buckets and bans are per process, or per host with the [shared backend](#several-processes-on-one-host).
- **Bot scoring, JavaScript challenges and CAPTCHAs.** Separe only sees headers. Forms have their own [CAPTCHA support](../guides/forms.md).
- **Request body inspection** (SQL injection, XSS signatures). Separe validates its own inputs. A WAF ruleset adds defence in depth for the rest of your stack.

Behind a proxy, list it in [`SEPARE_TRUSTED_PROXIES`](security.md#trusted-proxies), so the firewall sees real client addresses, not the proxy's. Without it, a client cannot dodge a block or a rate limit with a made-up `X-Forwarded-For`.

## Performance and analytics

- **Compiled rules.** Rules are compiled when they change. IP ranges become sorted, merged arrays with binary search. User-agent and path lists become one regular expression each. Everything else becomes sets.
- **When it runs.** A request without credentials is evaluated before authentication. One with a session or token is evaluated right after it.
- **Events** are kept in a ring of the last 300 per scope, in memory.
- **The shared backend** adds one map update per rate-limited request. Its sync runs on a timer, off the request path.
- **Analytics.** The firewall's decision for each request (`allow`, `block`, `rate_limit`, `log` and the rule id) is passed to request analytics.

## Reference

- HTTP: [Firewall endpoints](../reference/http-api/operations.md#firewall)
- MCP: [firewall tools](../reference/mcp-tools/instance.md#firewall)
- Permission `firewall:write`: [Permissions](../reference/permissions.md#permission-strings)
- Settings and environment: [Configuration](../reference/configuration.md#project-settings)
- Website helpers: [SDK](../reference/sdk/frameworks.md#withseparefirewall) (Next.js) and [createSiteFirewall](../reference/sdk/frameworks.md#website-firewall-any-framework) (any framework)
- Error codes: [HTTP API errors](../reference/http-api/error-codes.md#error-codes)
