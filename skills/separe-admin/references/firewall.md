# Firewall and bot protection

Request rules, AI and bot presets, rate limits and bans for the project's API and, through a snapshot, its website. The firewall is an optional module. Guide: [Firewall and bot protection](../../../docs/self-hosting/firewall.md).

## Studio only, reads too

The firewall, security traffic and sign-ins are [Studio only](../../../docs/reference/permissions.md#agent-boundaries). Agents cannot read or change them: every call answers `403 studio_only`. There are no firewall tools, and `call_api` on `…/firewall/…` and `/v1/instance/security/…` is refused the same way. A website's firewall helper keeps its two token routes (`GET …/firewall/snapshot` and `POST …/firewall/report`).

When the user asks to change a rule, block an address or see who is trying to get in:

1. Tell them what to change and why, in plain words.
2. Give them the Studio link: `details.url` of the `403 studio_only` answer. The project's firewall is in Settings › Firewall; the server's firewall, live traffic and sign-ins are in Server admin.
3. Explain the choices below so the person can decide in the Studio.

On the host, the operator's CLI works without the Studio: `npx separe-server firewall` lists the bans, `npx separe-server firewall block|unblock <address>` changes them, and `npx separe-server firewall update-lists --file lists.json --dry-run` checks curated lists ([Curated list updates](../../../docs/self-hosting/firewall.md#curated-list-updates)).

## What to advise

- **Modes**: start in `monitor`, read the events, then switch to `enforce` ([Modes](../../../docs/self-hosting/firewall.md#modes)).
- **AI crawlers**: preset `ai-training` blocks training crawlers, AI data providers, undocumented AI crawlers and scrapers. Preset `ai-search` blocks search and citation crawlers and **removes the site from ChatGPT, Claude and Perplexity citations**. For "block AI" requests, suggest `ai-training` only and ask before suggesting `ai-search` ([AI presets](../../../docs/self-hosting/firewall.md#ai-presets-training-and-search)).
- **Scanners** probing for secret files (`.env`, `.git/`, `*.php`, …): the server preset `secret-file-probes` blocks them and bans an address after 3 in 5 minutes. Suggest it in `monitor` first ([Rules](../../../docs/self-hosting/firewall.md#rules)).
- **Blocking a client**: prefer a timed ban (`1h`, `24h`, `7d`) over a permanent one, and a network (`203.0.113.0/24`) only when several of its addresses attack. A block refuses nothing while the firewall of its scope is off ([Live traffic](../../../docs/self-hosting/firewall.md#live-traffic)).
- Blocks never stop signed-in people or tokens. Sign-in answers are the same for every address ([Sign-ins and live traffic](../../../docs/self-hosting/security.md#sign-ins-and-live-traffic)).

## Safety

- `firewall_self_lockout` (in the Studio or the CLI) means the change would block an admin or the person's own address: an allow rule for them comes first, or a narrower rule.
- Rules by address, rate limits and bans need the real client address. Behind a reverse proxy (Caddy, nginx, Coolify, a hosting platform's edge, a load balancer) the server must list it in `SEPARE_TRUSTED_PROXIES` (`loopback`, `private`, addresses or CIDR ranges); otherwise every visitor has the proxy's address and one ban blocks everyone. `get_instance_status { part: "health" }` warns about it (the `network` check). It is a host change: tell the user, never guess the proxy's range ([Trusted proxies](../../../docs/self-hosting/security.md#trusted-proxies); the value per platform: [Hosting platforms](../../../docs/self-hosting/platforms/README.md#check-the-client-address)). On DigitalOcean App Platform the visitor's address never reaches Separe, so do not ban by address there.
- Several server processes on one host: suggest `SEPARE_FIREWALL_SHARED=sqlite` so limits and bans hold across them ([Several processes on one host](../../../docs/self-hosting/firewall.md#several-processes-on-one-host)).
- Volumetric attacks belong at a CDN or WAF in front of the server ([What belongs at a CDN or WAF](../../../docs/self-hosting/firewall.md#what-belongs-at-a-cdn-or-waf)).

## On the website

The same rules protect a Next.js site through `withSepareFirewall`, and static or edge sites through a pulled snapshot (`npx separe pull firewall`). That is website code: the client skill `separe-best-practices`. Guide: [On your website](../../../docs/self-hosting/firewall.md#on-your-website-nextjs).
