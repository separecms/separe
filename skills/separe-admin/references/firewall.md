# Firewall and bot protection

Request rules, AI and bot presets, rate limits and bans for the project's API and, through a snapshot, its website. The firewall is an optional module; its tools are in the toolset `admin` (instance: `instance`) and are offered while the module is on. Guide: [Firewall and bot protection](../../../docs/self-hosting/firewall.md).

## Project firewall

1. **Look**: `get_firewall` (with `events: true` to answer "is something blocking my site or agent?"). Changes always go through `update_firewall`.
2. **Explain a request**: `test_firewall` shows how a request is treated; pass `settings` to test unsaved changes.
3. **Change**: `update_firewall` with `dryRun: true`, show the result, then `confirm: true`. Start in mode `monitor`, read the events, then switch to `enforce` ([Modes](../../../docs/self-hosting/firewall.md#modes)).

## AI crawlers

- Preset `ai-training` blocks training crawlers, AI data providers, undocumented AI crawlers and scrapers.
- Preset `ai-search` blocks search and citation crawlers and **removes the site from ChatGPT, Claude and Perplexity citations**.
- For "block AI" requests, turn on `ai-training` only and ask before adding `ai-search` ([AI presets](../../../docs/self-hosting/firewall.md#ai-presets-training-and-search)).

## Instance firewall (instance admins' personal tokens)

- `get_firewall`, `test_firewall` and `update_firewall` with `scope: "instance"`: the same flow; the rules apply to every request, sign-in included.
- Scanners probing for secret files (`.env`, `.git/`, `*.php`, …): preset `secret-file-probes` (instance only) blocks them and bans an address after 3 in 5 minutes. Turn it on in `monitor` first; the events say who would be banned. A `block` rule can ban the same way with `ban: { hits, windowSeconds, banSeconds }` ([Rules](../../../docs/self-hosting/firewall.md#rules)).
- Curated user-agent lists: `update_firewall_lists` with a lists `document`, `dryRun: true` first to show the added and removed entries, then `confirm: true`. `reset: true` returns to the built-in lists. On the host: `npx separe-server firewall update-lists --file lists.json --dry-run` ([Curated list updates](../../../docs/self-hosting/firewall.md#curated-list-updates)).
- Public list sources and `SEPARE_FIREWALL_LISTS_URL` (none by default): `get_firewall { scope: "instance", listSources: true }`, then `update_firewall_lists { sources, confirm: true }` with the sources the user chose, then `update_firewall_lists { dryRun: true }` (the check; it downloads the sources: show the user the counts per list, a few added entries with their source and category, and what was skipped), and only after they agree `update_firewall_lists { checkId, confirm: true }`. `firewall_lists_check_expired` means check again; `listHistory: true` on `get_firewall` shows past checks and applies. Undo with `update_firewall_lists { reset: true }`. On the host: `npx separe-server firewall update-lists --sources ai-robots-txt --dry-run` ([Public list sources](../../../docs/self-hosting/firewall.md#public-list-sources)).

## Sign-ins, live traffic and blocking a client (instance admins)

For "who is trying to get in?", "is someone attacking us?" or "block this address" ([Sign-ins and live traffic](../../../docs/self-hosting/security.md#sign-ins-and-live-traffic), [Live traffic](../../../docs/self-hosting/firewall.md#live-traffic)):

1. **Look**: `list_sign_ins { range: "24h", summary: true }` gives the totals and the top addresses, countries and accounts; `list_sign_ins { filters: { result: ["unknown_account", "locked"] } }` the events. `list_traffic` (firewall module) adds firewall decisions, probes of secret paths, refused requests and bans; `list_traffic { client: "203.0.113.66" }` is one address: its counts, the accounts it tried, its bans.
2. **Block**: `block_client { target, duration: "24h", reason, dryRun: true }` first. Show the user the `preview` (what it would have matched in the last 24 hours) and say whether it is `effective`: when the firewall of the scope is off, nothing is refused until `mode: "enforce"` (or `"monitor"` to only record) turns it on; ask before turning it on. Then `confirm: true`. Prefer a timed ban (`1h`, `24h`, `7d`); `permanent` adds the target to the `blocked-clients` rule. Block a network (`203.0.113.0/24`) only when several addresses of it attack.
3. **Undo**: `unblock_client { target, confirm: true }`. On the host: `npx separe-server firewall` lists the bans; `npx separe-server firewall block|unblock <address>` changes them.

Blocks never stop signed-in people or tokens. Unknown accounts appear only in this log: sign-in answers are the same for every address. The log keeps full addresses for 7 days by default (`update_settings { scope: "instance", section: "security" }`, 1–90 days).

## Safety

- `firewall_self_lockout` means the change would block an admin or this credential: add an allow rule for them first or narrow the rule. Never work around it.
- Rules by address, rate limits and bans need the real client address. Behind a reverse proxy (Caddy, nginx, Coolify, a hosting platform's edge, a load balancer) the server must list it in `SEPARE_TRUSTED_PROXIES` (`loopback`, `private`, addresses or CIDR ranges); otherwise every visitor has the proxy's address and one ban blocks everyone. `get_instance_status { part: "health" }` warns about it (the `network` check). It is a host change: tell the user, never guess the proxy's range ([Trusted proxies](../../../docs/self-hosting/security.md#trusted-proxies); the value per platform: [Hosting platforms](../../../docs/self-hosting/platforms/README.md#check-the-client-address)). On DigitalOcean App Platform the visitor's address never reaches Separe, so do not ban by address there.
- Several server processes on one host: suggest `SEPARE_FIREWALL_SHARED=sqlite` so limits and bans hold across them ([Several processes on one host](../../../docs/self-hosting/firewall.md#several-processes-on-one-host)).
- Volumetric attacks belong at a CDN or WAF in front of the server ([What belongs at a CDN or WAF](../../../docs/self-hosting/firewall.md#what-belongs-at-a-cdn-or-waf)).

## On the website

The same rules protect a Next.js site through `withSepareFirewall`, and static or edge sites through a pulled snapshot (`npx separe pull firewall`). That is website code: the client skill `separe-best-practices`. Guide: [On your website](../../../docs/self-hosting/firewall.md#on-your-website-nextjs).
