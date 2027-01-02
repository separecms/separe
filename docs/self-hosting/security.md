---
updated: 2027-01-02
---

# Security

Harden a production instance, and look up how Separe decides who may do what, which protections are on by default and what is public on purpose. Start with the [production checklist](#recommendations).

To report a vulnerability, see [SECURITY.md](../../SECURITY.md), which also describes the threat model.

**On this page**

- [Recommendations](#recommendations) (production checklist)
- [Authentication](#authentication)
- [Authorization](#authorization)
- [Organizations](#organizations)
- [Instance tokens](#instance-tokens)
- [See as another user](#see-as-another-user)
- [Calendar feeds](#calendar-feeds)
- [CSRF and origins](#csrf-and-origins)
- [CORS](#cors)
- [Security headers](#security-headers)
- [Search engines](#search-engines)
- [Agents and MCP](#agents-and-mcp)
- [Asset URL privacy](#asset-url-privacy)
- [Uploads and URL imports](#uploads-and-url-imports)
- [Outbound requests (SSRF)](#outbound-requests-ssrf)
- [Reachability probe](#reachability-probe)
- [Queries and resource limits](#queries-and-resource-limits)
- [Webhooks](#webhooks)
- [Backups and data ops](#backups-and-data-ops)
- [Plugins](#plugins)
- [Allowed addresses](#allowed-addresses) (people get in only from your networks)
- [Firewall and bot protection](#firewall-and-bot-protection)
- [Sign-ins and live traffic](#sign-ins-and-live-traffic) (the security log)
- [Request logging](#request-logging)
- [Known limitations](#known-limitations)

## Recommendations

Production checklist:

1. **Serve Separe over HTTPS** behind a reverse proxy, with an `https://` site address. It turns on the Secure cookie, HSTS and correct origin checks ([When to set SEPARE_PUBLIC_URL](../reference/configuration.md#when-to-set-separe_public_url)).
2. **Configure the proxy** to append or overwrite `X-Forwarded-For`, and list it in [`SEPARE_TRUSTED_PROXIES`](#trusted-proxies): `loopback` for a proxy on the same machine, `private` for Docker networks. Optionally set `SEPARE_ALLOWED_HOSTS` to your host names.
3. **Set `SEPARE_SECRET_KEY`**, keep it stable, and back it up separately from the data. Generate it with:

   ```bash
   openssl rand -base64 32
   ```

4. **Configure a real email transport** with TLS, and require **two-factor authentication** of instance admins (**Server admin › Sign-in methods**, [required by policy](../guides/access-control/accounts.md#two-factor-authentication-required-by-policy)).
5. **Keep `/admin`, `/v1`, `/p` and `/mcp` behind the same proxy.** Do not expose port 4400 directly. The Docker Compose file binds it to loopback, and sets `SEPARE_TRUSTED_PROXIES=private` for its Caddy. Use Docker Engine 28 or newer: older engines could let hosts on the same network segment reach ports published on `127.0.0.1`.
6. **Create one token per consumer** with the narrowest permissions and datasets. Never give `admin` to agents or websites. Delete unused tokens. **Settings › API › Tokens** shows when each was last used.
7. **Keep `SEPARE_READ_TOKEN`, webhook secrets and other tokens** in server-side environment variables only, never in client bundles.
8. **Use private types for personal data** (forms) and **private datasets** for staging content. The assets of public datasets stay public by URL. Name a private type in a token's `types.read` only for tokens that process submissions, never for a website's read token.
9. **List exact CORS origins.** Avoid `*` unless the data is meant to be public.
10. **Leave the SSRF guards on.** Keep `SEPARE_ALLOW_PRIVATE_NETWORK` unset, and `SEPARE_PUBLIC_URL` set to the real (non-loopback) URL. If webhooks or backups must reach internal services, allow only that kind, and prefer a dedicated network ([Outbound requests](#outbound-requests-ssrf)).
11. **On shared instances, keep `local` and `rclone` backup targets with instance admins.** Set `SEPARE_BACKUP_ROOTS` if project admins need local backups.
12. **Use a long random webhook secret**, and verify signatures with `separe/next/revalidate` or your own check.
13. **Back up the data directory and test restores** ([Deployment](deployment.md#persistence-and-backups)). With Postgres or S3, follow [Storage: hardening Postgres and S3](storage.md#hardening-postgres-and-s3): a least-privilege role, its own schema, `sslmode=verify-full` and a private bucket.
14. **Run Separe as an unprivileged user.** The Docker image runs the server as the non-root `node` user (`SEPARE_RUN_AS=1000:1000`): it starts as root only to give a root-owned volume to `node`, and switches before any other code runs. `docker-compose.yml` starts it as `node` right away, with a read-only root filesystem, no capabilities and `no-new-privileges` ([Hardening in Compose](deployment.md#hardening-in-compose)). Keep Node.js, `sharp` and the image up to date, and watch the changelog's **Security** sections.
15. **Install plugins only from sources you trust.** They run with full server access.
16. **Let people in only from your networks** when they have fixed addresses, such as an office or a VPN ([Allowed addresses](#allowed-addresses)).
17. **Give instance tokens the narrowest scope and a short life.** `ops` for monitoring, `read` only for jobs that must read every project. Limit them to organizations and IP addresses where you can ([Instance tokens](#instance-tokens)).

## Authentication

Who can sign in, with what, and how the credential is stored:

- **User:** email and password, or a [sign-in link](#sign-in-links) by email ([Sign-in methods](../guides/sign-in-methods.md)), then a session cookie. Passwords are hashed with scrypt (N=2^15, r=8, p=1, 64-byte key, 16-byte salt) and compared in constant time. The minimum length is 10.
- **Session:** the `separe_session` cookie, 32 random bytes.
  - Only the SHA-256 hash is stored.
  - `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `SEPARE_PUBLIC_URL` is `https`.
  - On a loopback address with a port (`localhost:4501`, `127.0.0.1:4501`), every Separe cookie carries the port in its name: `separe_session_4501`, `separe_signin_4501`, `separe_device_4501` and `separe_stepup_4501`. Browsers keep cookies per host name, not per port, so two servers on one machine keep their own sign-ins. A real host name uses the plain names.
  - Without Remember me: a browser-session cookie, and the session ends after 12 hours without activity.
  - With Remember me: a persistent cookie, 30 days without activity, sliding.
  - Every session ends 90 days after sign-in. The three limits are set in Server admin › Sign-in methods › Sessions ([Sessions](../guides/access-control/accounts.md#sessions-remember-me-and-timeouts)).
  - The server enforces them on every request; an ended session answers `401 session_expired` or `401 session_revoked`.
  - Only valid on requests from the instance's own origin.
- **API token:** `Authorization: Bearer tsk_…`, 32 random bytes. Only the SHA-256 hash is stored, and the secret is shown once.
- **OAuth** (MCP clients, `separe login`): access tokens `tso_…` and rotating refresh tokens. See [AI agents](../guides/ai-agents.md#security-notes).
  - Access tokens last 1 hour. They work for `/mcp`, or for the project routes of the HTTP API when the grant was issued for `<public URL>/v1`.
  - Refresh tokens last 30 days, with reuse detection.
  - Both are hashed. Each grant is backed by a scoped API token and intersected with the approving user's current role.
- **Anonymous:** no credential. Published reads of public datasets only.

### First run

While the instance has no users, `POST /v1/auth/setup` requires a one-time setup token.

- It is 24 random bytes, printed once on first start, or `SEPARE_SETUP_TOKEN`. The variable is never printed, and `separe init` writes a strong one.
- A weak `SEPARE_SETUP_TOKEN` stops a server with a public URL from starting (`setup_token_weak`).
- Afterwards setup is closed (`409 already_setup`).
- `separe doctor` checks the token, the secret key and the permissions of `.env` and the data directory ([Install and configure](install-and-configure.md)).

### Throttling

Login, setup, invitations, resets and second factors are rate limited per client IP and per account (`429 rate_limited`).

Failed sign-ins also count **per network**, across every account:

- **The limit.** 50 failures in 15 minutes and 200 a day. Then sign-ins from that network wait (`details.scope: "network"`, with `Retry-After`).
- **Before hashing.** The check runs before the password is hashed, so a password spray across many addresses cannot load the server.
- **Known browsers pass.** A browser that signed in to the account here before (a cookie set on every sign-in) still signs in. So people behind one address (an office, a NAT) are not locked out of their usual browser by someone else's failures. A new device, or a browser with cleared cookies, waits like everyone else on that network.
- **What a network is.** An IPv4 address, or an IPv6 /64: one subscriber or server holds a whole /64, and hosting tenants that share one share its limits. Addresses that carry an IPv4 client count per client: NAT64 (`64:ff9b::/96`) and IPv4-compatible addresses by the IPv4 address, Teredo by the client's IPv4 address, local-use NAT64 (`64:ff9b:1::/48`) and link-local addresses by the full address.
- **What it does not stop.** A client that rotates IPv6 /64 networks is not slowed by this limit. The per-account limits still hold.

Behind a reverse proxy, list it in [`SEPARE_TRUSTED_PROXIES`](#trusted-proxies). Without it, every client shares the proxy's address.

### Trusted proxies

`SEPARE_TRUSTED_PROXIES` lists the reverse proxies whose forwarded headers Separe believes. It is **off by default**: no `X-Forwarded-*` or `X-Real-IP` header counts, whoever sends it, and the client is the address that connected.

```bash
SEPARE_TRUSTED_PROXIES=loopback                     # a proxy on this machine (Caddy, nginx)
SEPARE_TRUSTED_PROXIES=private                      # Docker networks, a load balancer on a private network
SEPARE_TRUSTED_PROXIES=10.0.0.0/8,203.0.113.7       # addresses and CIDR ranges
SEPARE_TRUSTED_PROXIES=fly                          # Fly.io
SEPARE_TRUSTED_PROXIES=digitalocean                 # DigitalOcean App Platform
```

- **Values.** IP addresses, CIDR ranges, `loopback` (`127.0.0.0/8`, `::1`), `private` (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), and the platforms `fly` and `digitalocean`, separated by commas or spaces. `separe-server doctor` reports entries it ignores.
- **Platforms.** `fly` and `digitalocean` trust the private ranges, like `private`. They also read the client address from the header the platform's proxy sets: `Fly-Client-IP` on Fly.io, `do-connecting-ip` on App Platform. That header comes before `X-Forwarded-For`, whose right-most entry is the platform's own edge there.
  - The header counts only from a listed peer, like every other.
  - Only the keyword turns it on. With `private` alone, a client-sent `Fly-Client-IP` that a proxy such as Caddy passes through is ignored.
  - With a CDN in front of the platform, the header holds the CDN's address.
- **Only from a listed peer.** The headers count only when the address that connected is in the list. A request from anywhere else cannot set them.
- **Separe in Docker behind the server's own web server** (the install script's `--behind-proxy`): `private`, not `loopback`. The web server connects to `127.0.0.1:<port>`, but Docker hands the connection to Separe from the Compose network's gateway, such as `172.18.0.1`. The port is published on loopback only, so only programs on the server reach it. With `loopback` alone, Separe would record the gateway's address for every visitor. See [Install script: Trusted proxies behind your web server](install-script.md#trusted-proxies-behind-your-web-server).
- **What it decides.** One setting, used everywhere:
  - the client IP, for the firewall, rate limits, the activity log, sign-in history and analytics (the platform's header, then `X-Forwarded-For`, then `X-Real-IP`);
  - the host, for project hosts, the previous site address and same-origin checks (`X-Forwarded-Host`; without it, `Host`);
  - the protocol (`X-Forwarded-Proto`), for example the origin of a form submission;
  - the country of the [sign-in history](../reference/http-api/accounts.md#sign-in-history), from a CDN's geo header (`cf-ipcountry`, `x-vercel-ip-country`, `cloudfront-viewer-country`, `x-country-code`);
  - the IP address, location and network in the [details of account emails](../reference/emails.md#details) and the [new sign-in](#new-sign-in-notices) notice.
- **Chains.** Separe reads `X-Forwarded-For` from the right and skips the hops that are in the list. The first hop that is not is the client. The left end is whatever the client sent, and is used only when every hop is trusted. With a CDN in front of your proxy, list the CDN's ranges too.
  - A port after an address (`203.0.113.7:4711`) is ignored.
  - An entry that is not an address ends the search, and the client is the proxy that wrote it. Nothing to its left counts, because the client may have sent it.
- **Several values.** For `X-Forwarded-Host` and `X-Forwarded-Proto`, the last value counts: the one the nearest proxy set.

The install script, `separe init` with Docker and the Compose file set `private`: Caddy reaches Separe over the Compose network, and Separe's port is published on loopback only. `separe init` without Docker sets `loopback`. On Coolify and Dokploy, set `private` ([Coolify](platforms/coolify.md), [Dokploy](platforms/dokploy.md)). Other platforms: [Hosting platforms](platforms/README.md#check-the-client-address).

### Invitations, resets and 2FA

- **Invitations and resets** are single-use links stored as hashes.
  - Invitations expire after 7 days, password reset links after one hour (24 hours for a link an instance admin creates).
  - The forgot-password flow does not reveal whether an account exists.
  - Changing or resetting a password signs out other sessions. It also revokes the person's agent credentials ([Account recovery](#account-recovery)).
  - An invitation for an existing account can only be accepted while signed in as that account.
- **Two-factor authentication**: TOTP with replay protection and recovery codes. Each person chooses, unless a policy requires it.
  - A policy of the server, an organization or a project requires it of everyone or of some roles, after a grace period of up to 90 days. Past the deadline the person's session can only set it up, confirm it's you and sign out (`403 two_factor_setup_required` for everything else). Their existing agent tokens keep working; new ones and app connections wait for 2FA (`403 two_factor_required`). See [Required by policy](../guides/access-control/accounts.md#two-factor-authentication-required-by-policy).
  - Its secrets are encrypted (AES-256-GCM) with the [secret key](install-and-configure.md#the-secret-key). That is `SEPARE_SECRET_KEY`, or the `secret.key` the server generates in the data directory when the variable is unset.
  - Turning 2FA on signs out other sessions.
- **Disabled users** lose their sessions immediately.

### Account recovery

A stolen session can mint lasting credentials that act as the person: personal agent tokens (`tsu_…`) and OAuth connections (MCP clients, `separe login`). Recovering the account ends them, not only the sessions.

What revokes every personal agent token and OAuth connection of the person (the grant, its access and refresh tokens, and codes not yet exchanged):

- **A password reset** with a reset link.
- **A new password set by an instance admin.**
- **Sign out everywhere** (Account › Sessions). The current session stays signed in.
- **Sign out everywhere for a user**, by an instance admin in Server admin › Users. `revokeAgentAccess: false` signs out the sessions only.
- **A password change** in Account › Security. The checkbox **Also revoke my agent tokens and connected apps** is on by default; over the API, `revokeAgentAccess: false` keeps them. Setting a first password (an account that signed in with links) keeps them unless `revokeAgentAccess: true`.

It also ends the account's pending email change and open sign-in links, in the same database transaction. A failure revokes nothing (`500 recovery_incomplete`).

What it tells the person:

- The answer carries `agentAccessRevoked: { tokens, apps }`.
- It lists the project, organization and instance tokens the person created and are still active (`createdTokens`), with a link to where each is revoked. They are kept (see below), so the person decides.
- The security notice names both, and the activity record of the action has `agentTokensRevoked`, `appsRevoked` and `createdTokens` in its details.

What it leaves alone, and why:

- **Two-factor setup and an admin's 2FA reset** sign out sessions only. They are about a device, not a stolen account.
- **Disabling an account** stops its agent credentials while it lasts and keeps its personal agent tokens. An OAuth client that refreshes its token meanwhile loses its grant for good. To recover a disabled account, set a new password or send a reset link: that revokes the rest.
- **Project, organization and instance tokens** belong to the project, organization or server, not to the person. A website's read token would break. Credentials among them that can administer need a step-up to create ([Step-up confirmation](#step-up-confirmation)).
- **Custom AI agents** run with their own credential, owned by the project.

Who can trigger it:

- The person, for their own account, from a Studio session. Agent credentials never reach the account routes.
- An instance admin, for anyone, in the Studio. Sessions are Studio only: agents get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

Every new personal agent token and OAuth connection also sends its person a security notice, so a victim sees a token a thief made. One that cannot administer needs no step-up: connecting Claude or the CLI stays one click, and recovery revokes it. A project, organization or instance token made from a person's session sends that person a notice as well (one email: an admin token's administrators' notice leaves the creator out).

**Requests in flight.** A request authenticated before a recovery could finish after it: a body sent slowly, or a step-up in between. Every route that creates a credential checks the caller again right before it writes, with nothing in between: the session still exists, the person is active, and an agent credential behind the request was not revoked. Otherwise it answers `401 session_revoked` (or `invalid_token`) and creates nothing.

### Sign-in links

The [magic link](../guides/sign-in-methods.md), when an instance admin turns it on:

- **Single use, 15 minutes.** The token is 32 random bytes; only its SHA-256 hash is stored. Using a link ends the account's other open links. A password reset, a disabled account or a changed address end them too.
- **Bound to the browser.** The request sets `separe_signin`, a random nonce in an `HttpOnly`, `SameSite=Strict` cookie limited to `/v1/auth/magic-link`. Only its hash is stored with the link, and the link works only with it. A wrong browser does not use the link up.
- **Mail-scanner safe.** The link opens a Studio page with a **Sign in** button: nothing signs in on `GET`. The token is in the URL fragment, never in a request line, an access log or a `Referer`.
- **No enumeration.** The same answer, the same rows and the same timing whether an account exists or not. The email goes out after the answer.
- **Rate limits in the database.** Per address and network (5 in 15 minutes, 20 a day, `+tag` and case ignored) and per network (20 in 15 minutes, 100 a day; IPv6 by /64), counted for unknown addresses too, shared by every server process. Nobody elsewhere can use up a person's allowance.
- **A sending cap.** At most 10 emails an hour and 30 a day to one address. Past it the answer is the same and nothing is sent, unless the browser signed in to that account here before (`separe_device`: a version, an issue time and an HMAC for one account; 180 days at most, forgotten on a password reset, "sign out everywhere" and a disabled account; sent only to the sign-in link routes).
- **Separate limits.** Confirmation links never count against the sign-in link limits.
- **The exact address.** A link works only while the account has exactly the address it went to.
- **Never kept in clear text.** The queued email is stored with the link redacted and sent from memory; a failed send is not retried.
- **Two-factor authentication** is asked after the link when the account has it.
- **Account email.** Sent through the server's transport, never suppressed or sandboxed, no unsubscribe link. The email log never keeps its body, and debug transcripts and logs show the link as `[redacted]`. Only the dev inbox (a development server) prints it to the server log.
- **People only.** Tokens, agent credentials and MCP calls cannot ask for or use a link (`403 people_only`). Cross-origin requests are refused (login CSRF).

**Invitations.** An invitation never sets a password for, or starts a session as, an existing account (password or not). Only an invitation to a pending account (status `invited`) creates credentials.

**Links only.** Password sign-in can be turned off only while all of these hold:

- the magic link is on;
- a transport that delivers sent a test email after the last change to **Server admin › Email**;
- the admin making the change has a verified address (they signed in with a link).

Stored passwords are kept and unusable, and resets are refused. A change of Server admin › Email is saved only after a check (`verify: true`). The way back is on the server, with a reset link for an admin without a password:

```bash
separe-server instance on password
separe-server users reset-link admin@example.com
```

### Single sign-on

An organization can sign people in with its own OpenID Connect provider ([Single sign-on](../guides/single-sign-on.md)). What protects the accounts:

- **The flow:** authorization code with PKCE, a state that works once for 10 minutes and only in the browser that started, and a nonce in the ID token. The provider comes from what Separe stored, never from the answer. Every organization has its own redirect address, so the provider of one organization cannot collect the answer of another's.
- **The ID token:** signature, issuer, audience and times are checked. Only asymmetric algorithms count.
- **Who it is:** the ID the provider gives the person, never the email address. An existing account in other organizations, with two-factor authentication or with rights on the server is connected only after its owner signs in the old way.
- **An address the provider does not vouch for** connects to nothing by itself. The first sign-in needs the old sign-in of the account, or a link sent to the address ([Single sign-on](../guides/single-sign-on.md#an-address-your-provider-does-not-vouch-for)).
- **Domains:** only addresses at a domain the organization proved, exactly as proved.
- **Reach:** the session opens that one organization. Tokens and connected apps made in it reach no further. An instance admin can give a connection the whole server; choose it only for your own company.
- **The client secret** is encrypted with the server's secret key, never returned, and sent only to the provider it was entered for.
- **Requests to the provider** go only to public addresses, unless Separe itself runs on a private one, and follow no redirects.
- **Way back in:** emergency administrators, an instance admin, or a shell on the server ([Locked out](../guides/single-sign-on.md#locked-out)).

Every sign-in, refusal, connection and change is in the activity log with its reason. The person who is refused sees a short sentence and a reference only.

### Step-up confirmation

"Confirm it's you": every sensitive change made in the Studio asks for one confirmation, in one dialog. That is:

- a restore, the download of an archive with the secret key, the backup encryption settings (`encrypt`, the passphrase, `includeSecretKey`), creating or changing a server backup target, and a manual run that sends an archive with the secret key to a target;
- two-factor setup and removal, new recovery codes, an email change, a new password;
- another account's address, password, reset link and two-factor reset (your own address and reset link are only in Account);
- a new instance admin (an account, an invitation or a new link of one, a promotion), re-enabling a disabled instance admin, and a new instance token. Every instance admin gets a notice of a new instance admin;
- a lasting credential that can administer, or more for one: a personal agent token or an OAuth app with admin (or the instance scope), an organization token with the administrator role, a project API token with admin. Agents never create these, and the administrators of what it reaches get a notice ([HTTP API: Credentials that can administer](../reference/http-api/ai.md#credentials-that-can-administer)). Personal tokens and OAuth apps without admin need no step-up; their person gets a notice ([Account recovery](#account-recovery));
- a token of a [custom MCP server](../guides/mcp-servers.md#tokens) that can write (`access: "server"`);
- a role that administers: owner or admin in a project, or administrator of an organization (also by invitation, a new link of one, in bulk, or as a new organization's administrator). Its holder can create lasting credentials, so it is confirmed like one. Agents never give these roles, dry runs ask nothing, and the people in charge get a notice;
- the server's email transport, with the password or a code only (never a link: the change could redirect it), after which every instance admin gets a notice through the old transport;
- the site address and the base domain, and turning password sign-in off;
- the [allowed addresses](#allowed-addresses), while the limit is on or goes on.

It confirms with one of these:

- **The password**, for an account without two-factor authentication.
- **A two-factor code** (authenticator or recovery code), for an account with it. Turning two-factor authentication off and new recovery codes always take a code.
- **A confirmation link** by email: single use, 10 minutes, bound to the browser (an `HttpOnly`, `SameSite=Strict` nonce cookie, `separe_stepup`) and to the session that asked. Using it confirms that session, in that browser, for 5 minutes: a copied session cookie alone is not confirmed. It needs an email transport that sends, not the magic link sign-in method, and is unavailable for a day after the server's email transport changed. The link is an account email, redacted everywhere like a sign-in link.
- **A sign-in of the last 10 minutes**, for an account with neither a usable password nor two-factor authentication. Two-factor setup takes a link instead, and so does every change of an instance admin who signed in with [single sign-on](#single-sign-on). When the server cannot send that link either, `separe-server users reset-link <address>` on the server gives them a password.
- While password sign-in is off, a stored password does not confirm. Wrong codes have their own allowance, so a stolen session cannot lock the person out of signing in.
- The first-run wizard's site step needs no confirmation only while the server's first instance admin is less than a day old; only setup starts the wizard.
- **Never** an API token, an agent credential, an MCP call (`403 step_up_people_only`) or a session that sees as another user. Agents change the site address with `confirm: true` instead; every other change listed here is for people. The sign-in methods are Studio only.
- **Not asked, on purpose:** creating an ordinary account with a password the instance admin chooses, and giving it a role that does not administer (editor, viewer, contributor, developer, member). Such an account creates no credential that administers.

#### Don't ask again

Someone who changes several settings in a row can tick **Don't ask again for 1 hour** in the dialog, under the password or code field. It is off by default.

- **What it does:** after the password or a two-factor code confirms it, the same session makes the changes listed above without asking again, until the time is up. The dialog then says until when, with **Ask me again**.
- **Only this session:** it belongs to the session (the sign-in in this browser), not to the account, the device or another session. A new sign-in starts without it, and **Account › Sessions** shows it on the session that has it, with **Ask me again**.
- **Only a password or a code starts it:** never a confirmation link (the server's email takes no link), a recent sign-in, or a running window, so it never extends itself.
- **Always asks**, also while it runs: your own password, two-factor setup and your own address, turning password sign-in off, another account's address, password, reset link and two-factor reset, a new instance admin or re-enabling one, an instance token, an instance-wide agent token or OAuth approval, the restore, the download of an archive with the secret key, the backup settings and targets that send the secret key, and a longer **Don't ask again**. These outlast the session: a stolen session in a remembered window must not turn into lasting access to the account or the server. Turning two-factor authentication off and new recovery codes take a code anyway.
- **It ends** with the session (sign-out, expiry, revocation, a disabled account), on a password change or reset, a two-factor change (on, off, new recovery codes, an administrator's reset), **Sign out everywhere**, an administrator changing the account's address or signing it out, **Ask me again**, and when the time is up. Turning the choice off ends every running one; a shorter length shortens them.
- **Never** for tokens, agents and MCP calls (they never confirm), and never while you see Separe as another user: the confirmation is refused there before a remembered one counts.
- **Recorded** in the activity log as `auth.step_up_remembered` (the length, the end, password or code) and `auth.step_up_remember_ended` (why it ended early).
- **The length:** **Server admin › Sign-in methods › Sessions › Confirm it's you**, 5 to 480 minutes (default 60), or off. Raising it asks the person to confirm. The API and MCP setting is `stepUpMinutes` ([HTTP API: Sessions](../reference/http-api/accounts.md#sessions)).

### New sign-in notices

When someone signs in to the Studio from a device the account has not signed in from before, the account's address gets a security notice: "New sign-in to your Separe account". It names the device, the country when known, and what is new, with the time, IP address and sign-in method in its details. It cannot be turned off.

- **Device:** browser family and operating system. **Network:** the IPv4 /24 or IPv6 /48 of the client address.
- **A new network alone sends nothing.** A known device on a new network (a phone on mobile data, a home line with a changing address) is quiet. The notice says so when a new device also comes from a new network.
- **Quiet:** the first sign-in of an account, first-run setup, an accepted invitation, the sign-in after a site address change, and a browser that signed in to the account here before (the known-browser cookie of [Throttling](#throttling)).
- **At most one a day** per account and device.
- **Never in the way:** the check never blocks or slows a sign-in, and a failing transport only shows in the email log.
- **What is kept:** keyed hashes of each account's devices and networks, never the addresses, for 400 days after they were last seen.

If it was not the person: change the password (it signs out the other sessions and, by default, revokes agent access) and sign out unknown sessions in Account › Sessions. The rule and the email in full: [Emails reference](../reference/emails.md#new-sign-in).

### Email

Email is sent through the server's transport, set in **Server admin › Email** ([Email](email.md)):

- by default, the dev inbox on a loopback URL, and the server log elsewhere;
- otherwise SMTP or an API provider.

SMTP requires TLS, unless the relay is on loopback and takes no login. Security **None** (`smtp.security: "none"`; `smtp.requireTls: false` in a project) opts out. Never do that over a network you do not control.

## Authorization

Every request resolves to a set of [permissions](../reference/permissions.md) for one project.

- The set can be restricted to some datasets.
- Through custom roles or token allow-lists, it can be restricted to some document types. Documents outside a read scope look missing.
- Custom roles, tokens, connected apps and AI agents can also be limited in which documents, fields and languages they change ([Write scope](../reference/permissions.md#write-scope)). It hides nothing.
- Each route and MCP tool checks the permission it needs. Without it, the answer is `403 forbidden` with `details.required`.

The rules:

- **Tokens never exceed their creator.** Token roles and permissions never exceed the permissions of the admin who created them. A token that an agent creates also keeps the agent's approvals.
- **`admin` is project-wide.** A credential limited to some datasets or types never holds it. So it cannot mint an unscoped token or invite an unscoped admin.
- **Type-scoped principals cannot read hidden documents indirectly.** Not by creating a draft with the id of a hidden document, and not through counts, MCP resources, exports or validation.
  - `validate` refuses documents of types they cannot read (`type_not_readable`).
  - It checks uniqueness, references, terms and translations only against documents they can read.
  - A URL conflict with a hidden document does not name it.
- **Private types need a grant.** API tokens and agent credentials (personal tokens, OAuth connections) read private content only of the types their type scope names (`types.read`). `admin` tokens read everything. See [Forms](../guides/access-control/private-content.md#tokens-and-private-data).
- **Private types never leak.** Private types (form submissions) never reach anyone without `content:read` on the dataset, and, for tokens, a grant. Not through queries, `->`, `references()`, `count()`, webhooks without `includePrivate`, cache tags or the CDN. See [Forms](../guides/access-control/private-content.md#what-is-and-is-not-exposed).
- **Files of private documents.** A document that becomes private takes its library files into private storage. If the storage refuses the move, the file's public URL keeps working until the move succeeds. The server retries for about a day, and Server admin › Health and `separe doctor` report it as a failure (`file_moves`). See [When a file move fails](../guides/access-control/private-content.md#when-a-file-move-fails).
- **Anonymous readers learn nothing about drafts.** Published taxonomy trees omit each term's `status` for readers without `content:read`. Usage counts leave out drafts and private documents.
- **Releases** need publish rights for every document type in them to schedule, unschedule, archive, unarchive, delete or revert (`403 type_not_allowed`). Release lists count only the versions the caller can read. See [Releases: permissions](../guides/releases.md#permissions).
- **Draft mode on the website.** Roles and tokens with a type scope get no draft-mode tokens (`403 preview_not_allowed`), because the website's draft mode shows every draft it renders. Only project admins see the preview secret. See [Visual editing: security](../guides/visual-editing.md#security).
- **[Live content](../guides/live-content.md#who-sees-which-changes)** streams follow the query endpoint's rules. Every subscriber hears only about documents it may read, and credentials are checked again at every ping.
- **An audit log** records sign-ins, membership and role changes, tokens, schema saves, publishes, data ops and settings changes. See [Access control](../guides/access-control.md#audit-log).

## Organizations

[Organizations](../guides/organizations.md) are the boundary between the clients of one instance. Nothing of one organization reaches the people, tokens or agents of another.

- **Access goes through the organization.** Every project route, MCP tool, resource and prompt resolves access through the project's organization.
- **Organization credentials stay inside.** Organization tokens and agent credentials scoped to an organization have no access anywhere else. The organization routes of other organizations answer `404 organization_not_found`, whether the organization exists or not.
- **Nobody joins without accepting.** Adding someone the organization does not know yet, to the organization or to one of its projects, sends an invitation. That is also the case when the address already has an account on the instance, and the answer is the same in both cases. So administrators cannot find out which addresses have accounts.
- **The administrator role** is granted and taken away by people only. `settings.defaultRole` cannot be `administrator`.
- **An agent credential with the instance scope** works only while its user is an instance admin.
- **A suspended organization's projects are read-only** on every path: HTTP, MCP tools, plugin routes, scheduled automations and publishes. Refused requests do not count toward the organization's `apiRequestsPerMonth`. People signed in to the Studio are never locked out by it.
- **A suspended organization can still shut people and credentials out.** Its administrators revoke tokens, connections, invitations and preview links and remove members, there and in its projects. These requests never create, extend or widen access ([Suspension](../reference/permissions.md#suspension)).
- **One write still goes through.** A read-only project still accepts the daily form retention job's erasure of expired submissions: deletes only, with no webhooks or live events. Keeping personal data past its retention period is not an option. Archived projects are treated the same.
- **Project tokens move with a project** when it is transferred, and keep working. The transfer's dry run lists them, so you can rotate the ones the old organization holds.
- **Storage quotas hold under parallel uploads.** Uploads and form attachments reserve their bytes against the organization's `storageBytes` quota before anything is stored, in one database transaction. Parallel uploads, also from several server processes, cannot pass it together.
- **Long-running agent calls follow access changes.** `wait_for_changes` checks its credential again every 10 seconds and on every wake-up, and live streams at every ping. A revocation or a transfer ends them.
- **CDN cache tags carry the project id** (`separe:<projectId>:…`). On a CDN zone shared by several projects, a purge in one project never drops another project's cached answers.
- **Organization tokens can carry an agent policy** (Require approval), like project tokens. Only people decide the queued calls.
- **Slugs name no other organization.** Slugs are unique on the server, so only the superadmin changes them. Anyone else gets `403 forbidden` for a new slug, taken or free, so `409 slug_taken` cannot list other organizations.
- **Refused requests from outside stay anonymous.** A `request.denied` event of a person or token from another organization goes into the project's log as "Someone outside this organization" or "A token from outside this organization": no name, email, ids, address or client. The full identity is in an instance-level copy that only the instance admin reads (`details.project` names the project). See [Activity: refused requests](../guides/activity.md#refused-requests).
- **Account details of members are for admins.** Members without `admin` see the other members' names and roles, not whether an account is an instance admin, its second factor or its sign-ins. Emails are for admins and roles that may publish, unless an admin shows them to every member ([Who sees which member fields](../reference/http-api/projects.md#members)).

The test `test/security-organizations-walk.test.ts` calls every registered route and every MCP tool as the people and tokens of one organization, with another organization's ids. A new route that leaks fails the gates.

### Projects a caller cannot see

A caller without access to a project learns no more about it than about an unknown id. Without access means not in the project: anonymous callers, people who are not members (of another organization, or of the same organization but not of this project), tokens of other projects, organization tokens of other organizations, credentials whose scope leaves the project out.

- **People and tokens without access get `404`.** Every refusal on the project's routes (`401`, `403`, a `404` of something in it, archived, suspended) is `404 not_found` "Project <id> not found", the same answer as for an id that does not exist. This holds on the management API (`/v1/projects/:id/…`) and the delivery API (`/p/:id/…`), for public projects too, and on routes that name the project elsewhere: `/v1/dashboards/project/:id` and `/v1/views/…?scope=project:<id>`.
- **A malformed request learns no more.** Invalid JSON, a missing field or a bad parameter from a caller without access answers `404` as well, for a real and an unknown id, with the same headers. So does a cross-origin preflight to a project that does not list the origin.
- **The published content of a public dataset stays public**: anyone reads it, with or without a credential, and a mistake in such a read (a query with a syntax error) keeps its `400`. Only the refusals change.
- **Anonymous callers** get `404 not_found` "Project <id> not found" on a project without a public dataset. On a public project they keep the route's `401` ("Authentication required"), and a private dataset answers like a missing one (`404 not_found` "Dataset <name> not found"), for a malformed request too.
- **Members keep the precise answer.** A member whose role is too low, a token of the project and the organization's administrators get `403` with the permission they lack and how to get it.
- **A deleted project answers as an unknown one**, to everybody: former members, administrators and its own tokens too ([Deleted projects](../guides/projects.md#deleted-projects)).
- **MCP answers the same for both.** A `project` argument or `?project=` naming a project the credential cannot reach is `project_not_allowed`, word for word the answer for an unknown id.
- **Refused writes are still recorded.** A write from outside answered with `404` is a `request.denied` event of the project, without the caller's identity ([Activity: refused requests](../guides/activity.md#refused-requests)).
- **Writes say nothing about the content.** A delivery write from outside is refused before its body is read, so no type names come back. A create with the id of a document the caller cannot read is `403 forbidden`, the refusal of a write it may not do, not `409 document_exists`.
- **Form intake** (`/p/:id/:ver/forms/…`) keeps its own answers: a website's visitors post there without a token.
- **Routes with their own credential** (an incoming hook's key, the signature of an email provider or a chat platform, a calendar feed or attachment link) name a problem with the request only after the credential matched. Before, an incoming hook answers `404 not_found` "Not found" for every reason.
- **A CORS origin is visible to that origin.** A project that lists an origin answers its preflight, because a browser sends none of your credentials with it.
- **Deletes by id** of a token or CORS origin that is not the project's answer `404` and record nothing.

`test/org-boundaries.test.ts` checks these answers byte for byte against an unknown id, for people and every kind of token. `test/project-boundary.test.ts` sends well-formed and malformed requests to every registered project route and lists the routes that are public on purpose, with the reason.

## Instance tokens

[Instance tokens](../guides/access-control/tokens.md#instance-tokens) (`tsi_…`) reach the whole server without a person, so they are fenced in tighter than any other token:

- **Only the instance admin creates them.** Project admins, organization administrators, project tokens and instance tokens themselves get `403`.
- **They expire.** At most 365 days; there is no token without an expiry.
- **Two read-only scopes.** `read` reads content as a project read token does. `ops` reads operations data and no content: database statistics (sizes, never rows), backup status without downloads, analytics summaries without the request log. Neither writes, changes settings, reads secrets or lists people.
- **Private data needs a grant.** A `read` token sees private types and private documents only for the types listed at creation.
- **Optional fences.** Organizations, an IP allowlist (`403 ip_not_allowed`) and a rate limit.
- **Revoked means at once.** The next request gets `401 invalid_token`, and live streams end at their next ping.
- **Stored as a hash.** The secret is shown once and stored as a SHA-256 hash. It never appears in the activity log, the request log or error messages.
- **Every refusal is logged.** Expired, revoked and wrong-address uses are `instance_token.denied` events in the activity log, at most once a minute per token and reason.

The test `test/instance-tokens.test.ts` calls every registered write route with both scopes. A new route that lets an instance token write fails the gates.

## See as another user

[See as another user](../guides/access-control/members.md#see-as-another-user) lets an admin use the Studio as a chosen person. It is fenced in so that it cannot become a way around the permission model:

- **No shared credentials.** The mode is a row bound to the admin's own session. The other person's password, two-factor secrets, sessions and tokens are never read, shown or created.
- **One rule for every route.** The request's principal becomes the other person, so each route, query, module gate and type scope applies their access as usual. No route has a special case.
- **Never above the admin.** Instance admins see as anyone. Organization administrators and project admins see as people of their organization or project, inside it only, and never as a higher role (`403 see_as_higher_role`). The right is checked again on every request.
- **Read-only by default.** Writes are refused (`403 see_as_read_only`) until the admin turns on changes, which is recorded.
- **The account is off limits.** Account, session, two-factor, agent token and OAuth approval routes, new API tokens and password confirmations answer `403 see_as_account_protected`, with changes allowed too.
- **Time-limited.** 30 minutes by default, 120 at most. Signing out ends it.
- **People only.** Tokens, OAuth grants and agents cannot start it (`403 see_as_people_only`), and it cannot be nested.
- **Audited.** Start, end, the switch for changes, refused writes and every change are in the activity log, with the admin as the actor ("Admin as User").

The test `test/see-as.test.ts` covers each fence.

## Calendar feeds

The [publishing calendar](../guides/calendar.md#subscribe-in-a-calendar-app) lets a person subscribe from a calendar app with a secret address.

- **The secret is the credential.** Calendar apps cannot send a token, so the address carries a random secret (`cal_` and 256 bits). Separe stores its SHA-256 hash and shows the address once.
- **Read-only.** The address answers `GET` with an iCalendar file and nothing else.
- **Ended with the sessions.** Whatever revokes a person's sessions revokes all their feeds too: **Sign out everywhere**, a password change or reset, turning on two-factor authentication, and an administrator ending the sessions, resetting 2FA or setting a password.
- **The owner's access, at read time.** Each read runs as the person, with their current role and scopes. Private types and documents they may not read are never in the feed. A removed member or a disabled account closes it at once.
- **Revocable.** The owner revokes a feed in the calendar's **Subscribe** dialog, or over the API (`DELETE /v1/calendar/feeds/:id`). Only people make feeds: tokens, agents and sessions that see Separe as another user cannot.
- **Not logged.** The request log replaces the secret in the path.
- **Limits.** 10 feeds per person and project.

Treat the address like a password: anyone who has it reads that calendar. Titles of scheduled and planned content are in it.

## CSRF and origins

- **CSRF token.** Requests authenticated by the session cookie that change state (anything but `GET`, `HEAD` and `OPTIONS`) must send the `X-CSRF-Token` header. The token is returned by login and by `/v1/auth/me`.
  - Bearer-token requests are not affected, because browsers never attach them automatically.
  - The read-only `POST` endpoints for queries and validation are exempt.
- **The session cookie counts only on the instance's own origin.** That is the request's host over http or https, or `SEPARE_PUBLIC_URL`. A request with another `Origin` is anonymous, even from an origin in the CORS list.
- **Sign-in from another origin is refused.** Sign-in, setup, invitation, password-reset and email-confirmation `POST`s from another origin get `403 cross_origin`. So a foreign page cannot sign a visitor into an attacker's account.
- **Host check.** `SEPARE_ALLOWED_HOSTS` turns on a `Host` header check (`403 host_not_allowed`).
- **The media host is media-only.** The media host (`SEPARE_MEDIA_URL`, `SEPARE_MEDIA_HOSTS`) serves `GET` and `HEAD` of public asset paths. See [Media CDN](performance-and-caching.md#media-cdn).
  - It answers `404` to everything else: Studio, API, MCP, OAuth, sign-in and signed private files.
  - Cookies and `Authorization` headers are ignored there, and no cookie is ever set. So a CDN in front of it cannot cache a session, and a page on that host cannot use one.
  - The media hosts pass the `SEPARE_ALLOWED_HOSTS` check.
  - Keep the media host a different host name from the CMS. The session cookie is host-only, so it is never sent to another host.

## CORS

Browsers on other origins call the project API only from the origins listed under **Settings › API › CORS origins**.

- Tokens from a browser need **Allow credentials**.
- `*` allows anonymous reads only.
- Everything else gets `403 cors`.
- Server-side requests send no `Origin` and are not affected.

Details: [Access control: CORS](../guides/access-control/tokens.md#cors).

## Security headers

- **`Content-Security-Policy`** on the Studio (`/admin/`). `SEPARE_STUDIO_CSP` replaces it, and `off` removes it.
  - Scripts from the instance only, with inline bootstrap scripts allowed by hash.
  - `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`.
  - Images and media also from `https:`, for embed thumbnails.
  - `connect-src`: the instance and `https://tiles.openfreemap.org` (the default map style).
  - Frames only from the embed players the Studio shows: YouTube, Vimeo, Spotify, SoundCloud and Loom.
  - On a project's pages (`/admin/p/<project>/…`), for signed-in users who may use that project, `frame-src` and `form-action` also list the [preview origins](../guides/visual-editing.md#security) of that one project. That lets the Presentation tool frame the website. The list is capped at 2 KB and never holds the CMS's own origin.
  - On the same pages, `connect-src` lists the hosts of the project's own [map style](../guides/maps.md#change-the-map-style).
  - Other projects' origins are never added.
- **`Content-Security-Policy: default-src 'none'; …; sandbox`** on assets that are not raster images, audio, video or PDF (SVG, text, JSON, unknown types), and on private files. Such files never run script on the CMS origin when opened directly.
- **`X-Content-Type-Options: nosniff`** on everything.
- **`X-Frame-Options: DENY`** on everything except asset URLs. Your websites can still embed assets.
- **`Referrer-Policy`** on everything: `strict-origin-when-cross-origin`. The Studio sends `same-origin`, and private files `no-referrer`.
- **`Strict-Transport-Security`** on everything, when the site address is https: `max-age=31536000` (one year, fixed). `includeSubDomains` and preload are left to your proxy, because they affect other hosts.

**Errors do not leak internals.** Unexpected errors return `500 internal_error` with an `errorId`. The message and stack go to the server log only. The same holds for MCP tool results, resources and prompts, release errors, `release.failed` webhooks and embed refresh reports. SQL, Postgres and driver messages never reach them.

## Search engines

Your website runs elsewhere and has its own `robots.txt`. This server keeps its administration out of search engines, and lets the media your website links to be found.

What each kind of path gets:

- **The administration** (the Studio, the APIs, MCP, OAuth, sign-in and setup, private files): always `X-Robots-Tag: noindex, nofollow`, and disallowed in `robots.txt`. This is not a setting.
- **Images, thumbnails and share cards** (`/images/`, `/thumbs/`, [`/plugins/seo/…/card/`](../guides/share-images.md)): crawlable, and search engines may index them, as on any image CDN.
- **Public files** (`/files/`): crawlable, with `X-Robots-Tag: noindex`, so documents such as PDFs stay out of search results.
- **Everything else** (other plugin routes, preview links, `llms.txt`, errors): crawlable, with `X-Robots-Tag: noindex, nofollow`.

`/robots.txt` answers on every host (the site address, media hosts and project hosts). It disallows the administration and allows everything your website links to:

```text
User-agent: *
Disallow: /files/private/
Allow: /images/
Allow: /thumbs/
Allow: /files/
Allow: /plugins/
Disallow: /p/
Disallow: /mcp
Disallow: /oauth/
Disallow: /.well-known/
Disallow: /admin
Disallow: /v1/
```

The disallowed paths come from the server's route groups, the same ones the [firewall](firewall.md#conditions) uses. Link preview crawlers (when someone shares a page in a chat or a social network) read `robots.txt` before they fetch the `og:image`, so previews always keep their images.

**Hide media from search engines** in **Server admin › Site address › Search engines** (off by default) gives images, thumbnails and share cards `X-Robots-Tag: noindex` too. They stay crawlable, so link previews keep working, but they leave image search. `/robots.txt` is the same either way.

Routes with their own header keep it. Preview links send `noindex, nofollow, noarchive` and calendar feeds `noindex`. The server adds what is missing, so a header never has fewer directives. Hosted form pages also carry a `noindex` meta tag.

Agents use `get_settings` and `update_settings` with `scope: "instance"` and `section: "searchEngines"`:

```json
{ "scope": "instance", "section": "searchEngines", "value": { "hideMedia": true } }
```

HTTP: `GET` and `PATCH /v1/instance/search-engines` ([reference](../reference/http-api/operations.md#search-engines)). The setting is stored with the server's settings and has no environment variable. There is no health check for it: nothing can make the administration indexable.

## Agents and MCP

- **Default agent tokens have the `contributor` role** (`content:read`, `content:write`, `assets:write`). Agents can draft, but not publish or change the schema.
- **An agent policy can make tools wait for a person** (`requireApproval`). Approving or rejecting an agent's tool call needs a person signed in to the Studio. Agents and tokens get `403 human_required`. The approver needs the tool's permission too.
- **Tokens can be limited** to datasets, to document types (`types: { read, write }`) and by rate (`rateLimit`). Exceeding the rate returns `429` with `Retry-After`.
- **A custom MCP server shows a part of the project** and nothing else, with tokens that open only it. Use one for a chat on a website and for an AI outside your team ([Custom MCP servers: security](../guides/mcp-servers.md#security)).
- **Agent writes are visible.** They are tagged in history, wait in the Studio's **All tasks** as drafts, and appear in the activity feed.
- **AI actions write drafts only.** Their output is validated against the schema before it is stored.
- **The MCP endpoint is stateless** and does not set cookies. Browser-originated calls must come from a CORS origin with **Allow credentials**.
- **OAuth consent** requires a signed-in Studio user, who picks the projects, datasets and permissions. The answer needs the session's CSRF token. The screen shows whether the app is verified and where the browser returns before **Allow access**. Publishing, schema changes and `admin` are never chosen for the user, and an `admin` grant can ask before admin changes.
- **Tool annotations** (`readOnlyHint`, `destructiveHint`) describe the real effect. Tools that change live content (publish, delete, schema, term and asset metadata changes) are destructive.
- **Treat agent output as untrusted.** An agent that reads web pages can be prompt-injected. Keep agent tokens draft-only, and review before publishing. Separe's own agents wait for a person before they publish after reading text from outside, and before they send data out after reading any private content ([Untrusted content](../guides/custom-agents.md#untrusted-content)).

## Asset URL privacy

Asset URLs have the same shape for every dataset:

```text
https://cms.example.com/images/<projectId>/<dataset>/<sha1>-<w>x<h>.<ext>
https://cms.example.com/files/<projectId>/<dataset>/<sha1>.<ext>
```

### Public datasets

Their asset URLs are public. Anyone with the address opens the file, and CDNs cache it with `Cache-Control: public, immutable`.

The address contains the SHA-1 of the file, but that keeps nothing secret: a public query lists the files of the dataset with their URLs. Do not treat an address as a password. To close a file, make it private.

### Private files and folders of the library

A file that is [private](../guides/images-and-media/private-files.md), itself or because of a folder above it, is protected like a file of a private dataset, on every route: originals, transforms, `/thumbs` and earlier versions.

- **Members** with `content:read` open it.
- **A token** needs the grant `separe.privateMedia` in `types.read`. `content:read` alone is not enough.
- **Anonymous queries** do not list, count or dereference it.
- **Making it private** purges the CDN by the file's tag. Copies that browsers cached while it was public can live on.
- **A public copy wins.** The same bytes as a public file in another public dataset keep the address open. The Studio and the API name those datasets.

### Private datasets

An asset held by a private dataset, and by no public one, is served only:

- with a valid **signed URL**, which carries `exp` and `sig` parameters;
- or to a request that can read the dataset: a Studio session on the CMS address, or a token with `content:read` on it.

The signature is HMAC-SHA256, with a key derived from `SEPARE_SECRET_KEY`, over the kind, project, dataset, file and expiry.

- Unsigned, tampered or foreign signatures (another project, dataset, asset or kind) get `403 invalid_signature`.
- Expired ones get `410 url_expired`.
- The asset under another dataset's path gets `404`.
- Responses are `Cache-Control: private` with `Referrer-Policy: no-referrer`, and never carry CDN cache tags.
- API responses (queries, documents, media library, MCP) sign these URLs for callers that can read the dataset. The lifetime is one hour.
- The signature does not cover transform parameters. Whoever holds a signed URL may request any size or format of that one asset until it expires.
- An asset that a public dataset also holds is public.

Details: [Images and media: Private datasets](../guides/images-and-media/other-files-and-privacy.md#private-datasets).

### Form uploads

Form uploads (private types) are stored outside the public store. They are only reachable through short-lived signed URLs (`/files/private/...`, 5 minutes by default) on the CMS address. The media host refuses them.

### Media host, key rotation and CDN copies

- With a media host (`SEPARE_MEDIA_URL`), asset URLs get that host, signed ones included. It reads no credentials, so a session never opens a protected asset there.
- Rotating `SEPARE_SECRET_KEY` invalidates every signed URL at once.
- After you make a public dataset private, purge the CDN. Copies it cached while the dataset was public may still be served from the edge.

## Uploads and URL imports

- **Type sniffing.** The MIME type is detected from the file's bytes. The client's `Content-Type` is ignored. Image endpoints refuse non-images (`415`).
- **Size limits.** By default, 25 MB for images and 200 MB for files (`SEPARE_MAX_IMAGE_MB`, `SEPARE_MAX_FILE_MB`), and 100 megapixels per image. A project can set lower limits in **Settings › Media › Advanced**.
- **SVG.** Uploaded SVGs are never parsed by the image library and never rasterized. Their size is read from the root element.
  - They are sanitized from an allow-list: no scripts, handlers, external references or entity expansion.
  - They are then still served with the sandboxing CSP, so scripts in them do not run on the CMS origin.
  - On your website, embed SVGs with `<img>`, not inline.
- **Image transforms are capped.**
  - 5000 px per requested side, and `dpr` up to 5.
  - Output at most 8192 px per side and 25 megapixels, whatever `w`, `h`, `dpr` and `pad` ask for.
  - Blur strength is capped.
  - Malformed parameters are `400 invalid_image_param`.
  - Transforms run in a bounded pool with a bounded queue (64 new sizes). Past it, a new size is not made: the image URL answers with the stored file, uncached ([Under load](../guides/images-and-media/images.md#under-load)).
  - Enlarging stays within those limits. As on Sanity, `clip` (the default without `fit`), `crop`, `fill` and `scale` enlarge a small image; `fit=max` never does.
  - A project can serve public images through [named presets](../guides/images-and-media/images.md#presets-only) only (`settings.media.transforms.mode: "presets"`). Visitors then cannot ask for new sizes, so they cannot churn the transform cache. Other parameters are `403 image_presets_only`.
- **Photo metadata** is removed from uploaded images before they are stored, because originals are public. That covers GPS location, serial numbers, owner names, XMP and IPTC. Orientation and colour profiles stay. `settings.media.metadata` can keep the creator and copyright (`keepCredit`) or the whole file (`keep`). See [Images and media: privacy](../guides/images-and-media/other-files-and-privacy.md#photo-metadata).
- **Files shared by a preview link** go out with the same types and policies, through the link's own address only. The server checks the link on every request: revoked, expired or switched off, and every file is closed at once ([Share files](../guides/preview-links.md#share-files)).
- **PDFs** cannot carry a CSP without breaking browsers' viewers. So they open inline only in the Studio, or with `settings.media.inlinePdf`. Links from other sites download them, and other sites cannot frame them.
- **Blob paths** are derived from hashes, never from client file names. Download names (`?dl=`) are sanitized.

## Outbound requests (SSRF)

Every request to a URL that a user, agent or admin entered goes through one guard (`src/lib/outbound.ts`). It refuses:

- loopback, private (RFC 1918), link-local (including cloud metadata at 169.254.169.254), carrier-grade NAT, reserved, multicast and documentation ranges;
- IPv6 unique-local, link-local and site-local addresses;
- IPv6 forms that embed an IPv4 address (mapped, compatible, NAT64, 6to4, Teredo).

`SEPARE_ALLOW_PRIVATE_NETWORK=1` allows private addresses. Unset, it depends on the caller:

- **Asset imports and OAuth client metadata documents** (`/assets/import`, `upload_asset` with `url`).
  - Checked at connect time on every redirect hop (DNS-rebinding safe). At most 3 redirects, 30 seconds and a size cap.
  - Private addresses only with `SEPARE_ALLOW_PRIVATE_NETWORK=1` (development only).
- **Webhooks and the webhook test.**
  - Checked at connect time, and again when a URL is saved. No redirects, 10 seconds.
  - Private addresses with `SEPARE_ALLOW_PRIVATE_NETWORK=1`. Allowed by default only when `SEPARE_PUBLIC_URL` is a loopback URL (local development).
- **The preview check** (`POST /p/:pid/v1/preview/:dataset/check`, `check_preview`).
  - Checked at connect time. No redirects, 8 seconds, and it reads at most the first bytes of the answer. The URL is one that a project admin set.
  - Private addresses as for webhooks.
- **HTTP-based backup targets** (S3, Separe).
  - Checked at connect time (DNS-rebinding safe), with streaming request and response bodies. No redirects.
  - Private addresses with `SEPARE_ALLOW_PRIVATE_NETWORK=1`, for example MinIO on the internal network. Allowed by default only when `SEPARE_PUBLIC_URL` is a loopback URL.
- **AI providers** (the base URLs in Server admin › AI, which only instance admins set).
  - Private and loopback addresses are always allowed: a model server may run on your network.
  - The base URLs of an organization's own connections must be public, unless `SEPARE_ALLOW_PRIVATE_NETWORK=1` (or a loopback `SEPARE_PUBLIC_URL`) allows private addresses.
  - Link-local addresses (cloud metadata) are always refused, in every IPv6 form that embeds one. `SEPARE_ALLOW_PRIVATE_NETWORK` does not change this.
  - Checked at connect time on every call (DNS-rebinding safe). Redirects only within the same origin ([AI › Security](../guides/ai/operations.md#security)).
- **Firewall list downloads** (`SEPARE_FIREWALL_LISTS_URL`).
  - HTTPS only, checked at connect time. At most 3 redirects, 15 seconds and 512 KB.
  - Private addresses, and plain `http://`, as for backup targets.

Setting `SEPARE_ALLOW_PRIVATE_NETWORK=0` forbids private addresses, even on a loopback development URL.

**Check from outside** (Server admin › Site address) posts to the probe URL an instance admin set. It is checked like a webhook: private addresses as for webhooks, no redirects except a `307` or `308` to the same URL with or without a trailing slash, 20 seconds and 4 KB. See [Reachability probe](#reachability-probe).

## Reachability probe

[Check from outside](site-address.md#check-from-outside) asks a probe on the internet to fetch the server's check token. The probe is `https://separe.dev/api/reach/` by default, or any Separe server that is [a probe for other servers](site-address.md#be-a-probe-for-other-servers) (`POST /v1/reach-probe`). Both run the same code (`src/lib/reach-probe.ts`). A probe fetches URLs for strangers, so it is a server-side request forgery surface by design. The rules are narrow.

**What the server sends.** Only when an instance admin, or their agent, asks: a `POST` with the JSON body `{ host, token }`, over `https`. A plain `http` probe URL is accepted only where `SEPARE_ALLOW_PRIVATE_NETWORK` allows private addresses, for local probes. The token is valid for 10 minutes, for any number of fetches, and proves nothing but the way in. Nothing goes in the URL, so nothing ends up in access logs.

**What the probe learns.** The host name and, by resolving it, the server's IP addresses. It needs nothing else.

**What the probe does:**

- **Input:** the host is a DNS name or an IP literal, never a URL, port, path or user. `localhost`, `.local`, `.internal`, `.home.arpa`, `.test`, `.invalid`, `.onion` and other local or reserved names are refused. The token must be 8 to 64 letters, digits, `-` or `_`. The body is JSON only, at most 1 KB, with exactly these two fields. A browser on another site cannot send it without a CORS preflight, which the probe never allows.
- **Addresses:** the `A` and `AAAA` records are resolved once each, through DNS, never `/etc/hosts`, with one try and at most 3 seconds. Every address must be public:
  - IPv4 outside every special-purpose range: private, loopback, link-local and cloud metadata, carrier-grade NAT, documentation, benchmarking, multicast, reserved and the like.
  - IPv6 inside global unicast `2000::/3`, outside the documentation, 6to4 and IETF protocol ranges in it (Teredo among them). This refuses IPv4-mapped (`::ffff:10.0.0.1`), IPv4-compatible and NAT64 forms too, so an IPv6 spelling of a private IPv4 address never passes.
  - One address that is not public refuses its whole family (`not_public`): a record set that mixes public and private addresses is a trick or a mistake.
- **Connection:** to the address that was checked, as an IP literal, so a second DNS answer cannot swap it (DNS rebinding). Port 80 only. The `Host` header carries the name.
- **Redirects:** one, only to `https://<the same host>/.well-known/separe-check/<the same token>` on port 443, again to the checked address. Any other target is not fetched (`redirect_refused`), and a second redirect is never followed.
- **Limits:** 5 seconds per family for everything, the DNS lookup included, response headers up to 8 KB, the body read up to 128 bytes. A longer body is not a token.
- **IPv6 from the probe:** a probe without an IPv6 route of its own (serverless platforms often have none) says so (`probe_no_ipv6`), and Separe shows IPv6 as not tested, never as a fault of the `AAAA` record. The probe finds out in two steps:
  - before connecting, a UDP `connect()` to a global IPv6 address, which sends no packet;
  - some platforms have a local IPv6 route but no way out (AWS Lambda, so Vercel), and every IPv6 connection then fails at once with "no route" (`ENETUNREACH`, `EADDRNOTAVAIL`, `EAFNOSUPPORT`, `ENETDOWN`). After such a failure the probe opens one TCP connection to a public anycast address (`[2001:4860:4860::8888]:443`, at most 2 seconds, cached for a minute, no data sent). When that fails too, the answer is `probe_no_ipv6`.
- **Answer:** per family only `{ family, status, tokenMatched, error, ms }`. Never the body, a header or an address. Separe keeps from it only these fields, an error from its own list, and a plain error code; it never shows other text from a probe to people or agents.
- **Rate limits:** 10 checks per client address in 10 minutes (IPv6 by `/64`); 20 connections per address checked (IPv4 by `/32`, IPv6 by `/64`), counted after resolving, so many names that point at one address share its budget; and at most 16 checks at once per process. A request without a client address is refused. Counters inside their window are never dropped: when the table is full, the probe answers `503 probe_busy`, and a busy answer is not charged.
- **No logging, nothing stored.** The probe writes nothing about a check: no log line, no database row. The rate limit keeps counters for 10 minutes in memory. A Separe server's probe route records no activity event.

**On separe.dev** the probe is a Vercel function. Vercel keeps its usual request log (method, path, status and the caller's address), never the body. The function's limits are per instance; a rate-limit rule in Vercel's firewall comes on top.

**On your own Separe server** the module is off by default. Turn it on only on a server that should be someone else's probe: it then answers anyone who asks, within the limits above.

## Queries and resource limits

- **No query injection.** GROQ-lite is evaluated by Separe's own interpreter over in-memory data. No SQL is generated from queries, so there is no query injection into the database. Pass user input as parameters (`$slug`), not by concatenating query strings.
- **Query limits.** Expensive queries fail with `422 query_too_expensive` instead of blocking the server.
  - 10,000 characters of text, 64 levels of nesting and a tree of 1,024 levels (operator chains).
  - An evaluation budget: `SEPARE_QUERY_BUDGET`, 20 million steps.
  - A result size: `SEPARE_QUERY_MAX_RESULT_MB`, 256 MB.
  - `match`, `score()`, `geo::contains()` and `geo::intersects()` are charged for the words and polygon vertices they compare. A large `$q` or two large polygons cannot keep the server busy.
  - Index builds are not charged to the query that triggers them, and are bounded on their own: each index is built once and then follows the writes, a reader has at most 8 word and 32 value indexes per view, and the word indexes of a view stop at four times the budget in all. Indexes are built again only when the views are: after a large write (an import, a restore) or a write by another process, none of which an anonymous caller can do. An anonymous caller pays the time of the builds it triggers from its anonymous budget ([Index builds](performance-and-caching.md#index-builds)).
- **Anonymous query budget.** Each network (an IPv4 address or an IPv6 /64) may spend 10 seconds of evaluation on uncached anonymous queries, refilled at 100 ms a second. Past it: `429 query_rate_limited` with `Retry-After`.
- **Anonymous plugin answers.** The public routes of plugins (`llms.txt`, page metadata) have the same budget of their own. Share cards have a [line of their own](../reference/share-images.md) instead. An answer the caller already has (`304`) costs nothing. Past it: `429 rate_limited` with `Retry-After`.
  - Cache hits cost nothing. Unique query text, which misses the cache every time, is what the budget limits: each miss or error costs at least 2 ms, parsing included. The check of a GraphQL operation the server has not seen lately is charged as well, before it is parsed.
  - Anonymous results are cached in their own quarter of the cache (entries and bytes), so unique queries cannot push out the results stored for tokens and sessions.
  - Tokens and sessions that read the dataset are never limited; a token without `content:read` (a forms token) counts as anonymous. A website's server should query with a read token and `visibility: "public"` ([Anonymous query budget](../reference/http-api/querying.md#querying)).
- **Request bodies are bounded** before a route reads them, also chunked bodies without `Content-Length`. Larger bodies get `413 payload_too_large`.
  - JSON and CSV: `SEPARE_MAX_BODY_MB`, 32 by default.
  - Uploads: the image and file limits.
  - Archive imports, backup uploads and form intake keep their own limits.
- **Live content streams are capped** per token, user or anonymous IP (`SEPARE_LIVE_MAX_PER_CLIENT`, 20; IPv6 by /64) and per instance (`SEPARE_LIVE_MAX_CONNECTIONS`, 2000). Anonymous streams hold at most 90% of the instance limit, so a crowd of public readers cannot lock members out. A client that stops reading is disconnected after 1 MB of queued events. See [Live content: limits](../guides/live-content.md#limits-and-deployment).
- **Anonymous readers** can only use the `published` perspective on public datasets. Draft and raw reads are never cacheable (`Cache-Control: private, no-store`).
- **`llms.txt` and `schema.json`** need `content:read`, unless the project sets `exposeSchema: true`. Private types are never shown to anonymous readers.
- **Archive imports and snapshot restores** are capped at `SEPARE_MAX_IMPORT_MB` (the upload, 2048 by default) and `SEPARE_MAX_EXPANDED_MB` (decompressed, 16384 by default).

## Webhooks

- **Signed requests.** Each request carries `separe-signature: t=<unix>,v1=<HMAC-SHA256>` over the timestamp and the raw body. Verify it and reject old timestamps ([Webhooks](../guides/webhooks.md#verifying-signatures)). Custom headers cannot replace the signature or the `separe-*` headers.
- **Private documents** only reach webhooks with `includePrivate`, or webhooks subscribed to `submitted`. `->` in other hooks' projections resolves through the public view.
- **Sealed secrets.** Webhook secrets are sealed with the secret key (AES-256-GCM). See [Webhooks: the signing secret](../guides/webhooks.md#the-signing-secret).
  - A secret is shown once, when the webhook is created or its secret rotated.
  - Lists show only its last four characters (`secretHint`). Other stored secrets (email, AI and plugin credentials) show their first and last four characters for values of 20 characters or more, only the last four for 16 to 19, nothing under 16.
- **Private addresses** are out of reach unless allowed ([Outbound requests](#outbound-requests-ssrf)).

## Backups and data ops

- **Project admins are tenants.** They cannot point backup targets at the server itself.
  - `local` targets need an instance admin, or `SEPARE_BACKUP_ROOTS`. Project admins then use `<root>/<projectId>/…`.
  - The data directory is never allowed.
- **`rclone` targets** use the server's own rclone remotes and the SSH keys they reference. So only instance admins can add them. The same holds for the SFTP `keyFile` field (a key file on the server).
- **SFTP and FTP targets** of a project reach public hosts only, like S3: a private address answers `400 private_address` unless `SEPARE_ALLOW_PRIVATE_NETWORK=1`. Server backups (instance admins) may use the local network, for example a NAS.
  - SFTP pins the server's host key after you confirm its fingerprint; a different key fails with `host_key_mismatch`.
  - Their credentials reach rclone through the environment of one rclone process, never its command line, and no rclone config file is written. The server's own `RCLONE_*` variables and ssh-agent are not used.
  - Plain FTP (`tls: none`) sends passwords and data unencrypted: the Studio warns. Prefer FTPS or SFTP.
- **Credentials** are encrypted with `SEPARE_SECRET_KEY` and never returned.
  - `env:NAME` references read the server environment and can only be set by instance admins.
  - They never resolve Separe's own secrets. `SEPARE_TARGET_ENV_ALLOW` can limit them further.
- **Imports** validate document ids and types. Restored blobs are checked against their content hash.
- **Non-admin exports** contain only what the exporter can read, and no settings beyond languages and sites.
- **Settings and custom roles from a file** go through the same validators as `PATCH /v1/projects/:id` and `POST /v1/projects/:id/roles`. That covers an imported archive and a restored snapshot.
  - Invalid settings stop the operation.
  - Invalid roles, for example one granting `admin`, are skipped with a warning.
  - `settings.firewall` is never taken from a file.

## Plugins

Plugins run as trusted code inside the server and the Studio.

- **Who installs them.** The instance operator installs plugins in the server config file. An instance admin can also install the first-party plugins bundled with Separe in **Server admin › Modules & plugins**.
- **Project admins** can only turn them on and set options.
- **Secret options** are encrypted with `SEPARE_SECRET_KEY` and masked in the API.
- **Content reads.** Plugin code that reads content through `ctx.content` gets the caller's read rules.
- **Private documents.** Plugin hooks receive private documents (form submissions, private types and assets) only when the plugin sets `includePrivate: true`, or the operator grants it in the server config. Review such a plugin before you install it. See [Plugins: private documents in hooks](../reference/plugin-api/options-and-hooks.md#private-documents-in-hooks).
- **Studio plugins** that call external APIs from the browser need `SEPARE_STUDIO_CSP`.

## Allowed addresses

Let people sign in and work on this server only from the networks you choose, such as your office and its VPN. It is off by default, and it holds for everybody, instance admins included.

A stolen password, sign-in link or session is then of no use outside those networks. Your websites and their visitors are not affected.

### Turn it on

1. Open **Server admin › Allowed addresses** (under **Security**).
2. Choose **Add my address**. An IPv6 connection adds its whole network (`/64`), because devices change their address inside it.
3. Add your other networks with **Add address**. Give each one a note, so you know later whose it is.
4. Under **Check an address**, try the address of a colleague. It answers whether they would get in, and through which entry.
5. Turn on **Limit people to these addresses**, and confirm it's you.

Every change on the page is saved at once. Before the limit goes on, and before a change of the list while it is on, the Studio names the administrators whose last seven days of sign-ins came from an address that would be refused.

An entry is one address or a range:

```text
203.0.113.7
203.0.113.0/24
2001:db8:20::/48
```

- **The widest range** is `/8` for IPv4 and `/16` for IPv6 (`/7` for private IPv6 addresses). A wider one lets in a large part of the internet, so it is refused.
- **IPv4 written as IPv6** (`::ffff:203.0.113.7`) counts as the IPv4 address.
- **The list** holds up to 200 entries, with a note of up to 200 characters each.

### If nobody can get in

For example when your office gets a new address. Run this on the server:

```bash
separe-server instance off allowed_addresses
```

With Docker:

```bash
docker compose exec separe separe-server instance off allowed_addresses
```

A running server picks it up within a few seconds. The list is kept. Correct it in the Studio, then turn the limit on again there or with `separe-server instance on allowed_addresses`.

Three things keep you from locking yourself out in the Studio:

- A change that would leave out your own address is refused (`address_self_lockout`).
- The limit does not go on while Separe cannot tell who connects (`client_address_unknown`, [Behind a proxy](#behind-a-proxy)).
- An empty list cannot be turned on (`allowed_addresses_empty`).

### Behind a proxy

Separe must see the address of the person, not of your proxy. Name the proxy in [`SEPARE_TRUSTED_PROXIES`](#trusted-proxies), then restart Separe:

```bash
SEPARE_TRUSTED_PROXIES=loopback     # a proxy on this machine
SEPARE_TRUSTED_PROXIES=private      # Docker, or a proxy on a private network
```

Until then the page says **The limit cannot be turned on yet**. An `X-Forwarded-For` header from anybody who is not a listed proxy is ignored, so nobody can claim an allowed address. The listed proxy itself must append to the header or overwrite it, never pass on what the client sent. With a CDN in front of your proxy, list the CDN's ranges too.

### What a refused person sees

The Studio shows one page: **You cannot use this server from here**, with their address to copy and **Try again**. It never shows the list or its notes.

- **They stay signed in.** The session is neither ended nor extended. Back on an allowed network, they go on without signing in again.
- **Unsaved work is kept** while the tab stays open, and is saved when they are back.
- **Open live screens stop** at once, or within about two seconds of a change made on the command line.

Over HTTP the answer is `403 address_not_allowed`, with the caller's own address in `details.address`.

### What it covers

- **Every request with a person's session**: the Studio, its API and live streams, project hosts, and [See as another user](#see-as-another-user).
- **Every way to get a session**: password, sign-in link, two-factor code, password reset, invitation, setup, confirmation links and the approval of an OAuth app.

**Nothing leaks before the refusal.** The address is checked before the password, code or link is read. The answer is the same for every account, whether it exists or not. The attempt counts against no account, and a single-use link stays usable from an allowed network.

These stay open to everybody:

- the content API without a session, media and forms;
- preview links, share links and calendar feeds, which carry their own secret;
- webhooks and automation hooks that come in;
- health checks, `robots.txt` and other well-known files.

From an address that is not allowed, a session cookie gives no more than an anonymous visitor gets: media, forms and links ignore it, and the content API refuses a request that sends one.

### Tokens and agents

Tokens and agents work from every address until you turn on **Limit tokens and agents too**. It covers API, organization and instance tokens, connected agents and MCP, and counts only while the limit for people is on.

Leave it off when a website on a hosting platform or an AI tool in the cloud connects with a token: their addresses change, so they would stop working. To limit one instance token only, use [its own address list](#instance-tokens). When both are set, both apply.

### What it does not do

- **It does not replace two-factor authentication.** Everybody on an allowed network can still try to sign in. [Require a second factor](../guides/access-control/accounts.md#two-factor-authentication-required-by-policy) of instance admins too.
- **It does not hide the sign-in page or your public content.** To close the port itself, use the network's own firewall.
- **It does not trust a network with more.** An allowed address gives no permission.
- **A shared address lets in everybody behind it**, such as a mobile operator or a public VPN. Use an address only you use.

### Who can change it, and what is recorded

Instance admins, in the Studio, after [confirming it's them](#step-up-confirmation). Agents and tokens can neither read nor change it.

- **Refusals** are in the [security log](#sign-ins-and-live-traffic) as *Address not allowed*, with the address and, for a session, the account. Repeats within a minute are one event.
- **Changes** are in the activity log as `instance.allowed_addresses_updated`, with the number of entries added and removed. The addresses are left out, because agents can read that log.

## Firewall and bot protection

The built-in [firewall](firewall.md) is off by default. It works per project and per instance.

- It blocks known AI crawlers and scrapers.
- It rate limits anonymous traffic per client.
- It protects forms and sign-in.
- It bans addresses after repeated failures.

Rules are evaluated in memory, before authentication. Signed-in instance admins are never blocked, and a change that would lock out the project's admins is refused.

In an emergency, turn it off for the whole server, on the server ([Firewall: break glass](firewall.md#safety)):

```bash
separe-server instance off firewall
```

Turn it on again once you have fixed the rule, because off also lifts every ban and rate limit.

The firewall complements a CDN or WAF. It does not replace one.

<a id="request-logging-and-debug-capture"></a>

## Sign-ins and live traffic

The **security log** records who tries to get in, and what the firewall does about it. Instance admins read it in **Server admin › Live traffic**, in two tabs:

- **Sign-ins** (always there): every sign-in attempt on this server.
- **Traffic** (the [firewall](firewall.md#live-traffic) module): firewall decisions, probes of secret paths, refused requests and bans, as they happen.

### What is recorded

Sign-in events, with or without the firewall:

- **Attempts on accounts:** signed in, wrong password, two-factor code wrong, locked out, account disabled or not active, refused for too many attempts.
- **Attempts on addresses that have no account:** the same results show as *Unknown account*. They exist only in this log, not in Activity.
- **Sign-in links:** requested, expired, already used, invalid, opened in another browser.
- **Password resets** that were requested.
- **Refused addresses:** a sign-in, a session or a token from outside the [allowed addresses](#allowed-addresses).

For each one:

- the time, the result, the method (password, sign-in link, setup, invitation, reset) and the second factor;
- the account, or the address that was tried;
- the full client address, its country, and the user agent (read as browser, system, device, or a bot's name and category);
- the session it created, and whether the device or the country is new for the account.

With the firewall module on, the log also records traffic: firewall decisions (also in monitor mode), probes of secret paths, `401` and `403` answers to anonymous clients, and bans. To keep sign-ins only, turn off **Record traffic** under the **Settings** button of Live traffic.

Repeats from one client within a minute are one event with a count, so a flood stays one row.

### Privacy

- **An attempted address is stored only when it is a valid email address.** Anything else typed into the sign-in form is dropped, because people type passwords into the wrong field.
- **Never stored:** passwords, tokens, codes, sign-in link tickets, cookies.
- **Paths and query strings:** stored as requested, with secrets replaced by `[redacted]`: route parameters that are secrets (tokens, tickets, signatures), secret parameters (`token`, `key`, …) and values that look like credentials.
- **Same answers for every address.** A sign-in, a sign-in link request and a password reset answer the same, in the same time, whether the account exists or not. The log is the only place that tells them apart.

The log keeps full client addresses. That is the point of it, so keep it short:

- **Retention:** 7 days by default, 1 to 90. Older events are deleted every hour.
- Set it in **Server admin › Live traffic** (**Settings** on the page), in the Studio only (agents get `403 studio_only`). It is an instance setting, not an environment variable.
- [Analytics](analytics.md) and [Activity](../guides/activity.md) keep their own, truncated addresses by default.

### Read it

Both tabs work the same way:

- **Period, search and filters,** all in the URL: result, method, account or address, user, IP address or range (`203.0.113.0/24`, `203.0.113.*`), country, client type (browser, bot, AI, tool), user agent, status, path, rule. Click a value in a top list to filter by it; Alt-click to leave it out.
- **Summary:** totals, a chart over the period, and the top addresses, countries, accounts and user agents (Sign-ins) or addresses, paths, rules and user agents (Traffic).
- **Events:** a paged list, or **Live**. On a phone, rows become cards.
- **An event's details:** what happened in one sentence, the session (with **Revoke**), the firewall's decision, and the address's counts: events in the last hour and 24 hours, accounts it tried, other addresses that tried the account, first and last seen, banned now.
- **Export:** CSV or JSON of exactly the view.

From an event:

- **Block…** the address or its network ([Live traffic](firewall.md#live-traffic) describes the dialog; with the firewall module off, the module must be turned on first).
- **See all from this address**, **Look up the client**, **Open the user**, **Revoke the session**.

**Analytics › Requests** shows each request's address too. Its menu filters by it, and, for instance admins with the firewall module on, opens it in Live traffic or blocks it. Analytics keeps addresses truncated by default (`203.0.113.0`), so the menu offers the network (`203.0.113.0/24`).

<a id="alert-on-failed-sign-ins"></a>

### Alert on failed sign-ins

Separe tells you when many sign-ins fail in a short time. It is on by default. Set it in **Server admin › Live traffic › Sign-ins**, under **Settings**:

- **On the whole server:** 30 failures (5 to 10,000). Many accounts tried from many places, or one account tried hard.
- **Against one account:** 15 failures (3 to 1,000).
- **Counted over:** 10 minutes (5 to 60).

**What counts.** Every failed sign-in in this log: a wrong password or code, an address without an account, an expired link. Attempts refused after a lockout count too, so an attack that goes on passes the threshold, while a person who locks themselves out (10 wrong passwords) and tries a few more times stays below it.

**Who is told.** An email and a notice in the Inbox, each with a link to the attempts:

- Instance admins, about the server and about any account.
- The administrators of an organization, about an account of their own member. They count only what happened since the person joined, and never hear about the server as a whole.
- Somebody who is both gets one notice about the account.

The notice says how many attempts failed, in how long, against which account or how many accounts, and from how many addresses. It never holds what somebody typed.

**How often.** After a notice, the same account or the server stays quiet for an hour. Instance admins, and each organization, hear about at most 20 accounts an hour. A restart does not send a notice again.

Each person turns the emails off in **Account › Notifications** (**Failed sign-ins**, **Failed sign-ins of members**). To send the alert to a team chat, add a [notification rule](../guides/notification-channels.md) for `security.sign_in_alert` on the server, or `organization.sign_in_alert` in an organization.

The Inbox belongs to a project, so an instance admin who is in no project gets the email only.

### What an organization's administrators see

**Organization settings › Sign-ins** has a part of this log for [the administrators of an organization](../guides/organizations.md#sign-ins-of-members): the sign-ins of its own members, with shortened addresses. Attempts on unknown addresses and on other people's accounts stay on the server's page.

### For agents

Sign-ins, security traffic and blocking are Studio only, reads too. Agents and API tokens get `403 studio_only` on `/v1/instance/security/…`, `/v1/organizations/:oid/sign-ins` and `/v1/instance/firewall/…`, with the Studio screen in `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)). The routes are in [HTTP: security log](../reference/http-api/operations.md#security-log), for instance admins in a Studio session.

## Request logging

With the [analytics](analytics.md) module on, the request log keeps, for each sampled request:

- the request id (`X-Request-Id`, on every response);
- the method, the route template and the actual path;
- the query string, with secret-looking values redacted;
- the status, timing and sizes;
- the caller, the client IP (truncated by default) and the user agent;
- the referer's origin;
- for a 4xx or 5xx, the error code, message, hint and details;
- for a 5xx, also the error id the client got and the server stack trace. Only admins can read them. Other analytics readers see the generic message.

The log never keeps headers, bodies, cookies or tokens. Nothing turns that on: there is no capture mode, and a logged request cannot be sent again from the log.

**Redacted before storage**, in the path, the query string, error messages and stack traces:

- query parameters named like `password`, `token`, `secret`, `key`, `apiKey`, `signature` or `code`;
- secret route parameters, such as the key of an incoming automation hook;
- Separe tokens, JWTs, `Bearer …` strings and signed-URL parameters anywhere.

See [What is redacted](analytics.md#what-is-redacted).

A GET query carries its parameters in the query string. A website that passes personal data as GROQ parameters should send those queries as POST ([Privacy](analytics.md#privacy)).

## Known limitations

- **Assets.** Asset URLs of public datasets are public by URL. Assets of private datasets need signed URLs. But a signed URL can be passed on until it expires (at most one hour), and a CDN may keep public copies cached from before a dataset was made private.
- **Writes.** A type-scoped writer's references are checked against all documents (reference integrity). So a write can still tell it that an id exists in a type it cannot read. It does not tell what the document contains.
- **Organizations: request quota.** Anonymous delivery requests count toward an organization's `apiRequestsPerMonth`. Heavy public traffic can use up the quota and stop the website and agents until the month ends. People keep the Studio. Put a CDN in front of public sites.
- **Organizations: tokens.** Project tokens keep working after a transfer. The transfer's dry run lists them (`projectTokens`). Tokens that an organization token created stay when the organization token is revoked.
