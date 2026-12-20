---
updated: 2026-12-20
---

# Site address

The site address is the address of your Separe server: the Studio is at `<address>/admin/`, the API at `/v1` and MCP at `/mcp`. This page shows how to give the server its domain, change it later, and what happens when you do.

To install a server, read [Install script](install-script.md) instead. When to pin the address with a variable instead: [When to set SEPARE_PUBLIC_URL](../reference/configuration.md#when-to-set-separe_public_url). To give each project's API its own host, read [Project hosts](project-hosts.md).

**On this page**

- [Give the server its domain](#give-the-server-its-domain)
- [Confirm a change with your password](#confirm-a-change-with-your-password)
- [Change it from the command line](#change-it-from-the-command-line)
- [Change it with an agent](#change-it-with-an-agent)
- [What a change does](#what-a-change-does)
- [Stay signed in on the new address](#stay-signed-in-on-the-new-address)
- [When the check fails](#when-the-check-fails)
- [Check from outside](#check-from-outside)
- [Behind a proxy that redirects to HTTPS](#behind-a-proxy-that-redirects-to-https)
- [Locked by SEPARE_PUBLIC_URL](#locked-by-separe_public_url)
- [How certificates work](#how-certificates-work)
- [Reference](#reference)

## Give the server its domain

Do this when you installed without a domain (the Studio is at `https://<server-ip>/admin/`), or when you move to another domain.

1. At your DNS provider, create an `A` record for the domain with the server's IPv4 address. Add an `AAAA` record only for the server's own IPv6 address. Turn off any proxy (Cloudflare: **DNS only**) until the certificate exists.
2. In the Studio, open **Server admin › Site address**.
3. At the bottom of the page, open **Change the site address**.
4. Enter the domain, such as `cms.example.com`, and choose **Check**. The check proves the way in from DNS to Separe.
5. Choose **Review the change**. It lists what the change affects.
6. Choose **Change the address**. Confirm it's you: your password, your two-factor code when two-factor authentication is on, or a confirmation link. Separe gets the certificate first, then switches. This takes up to a minute.
7. Choose **Open** with the new address within 10 minutes. You stay signed in there: the link carries a one-time sign-in for you ([Stay signed in on the new address](#stay-signed-in-on-the-new-address)).

The first-run wizard has the same step. You can skip it there and come back here later.

The page is read-only first. It shows:

- the address and where it comes from: the setting, or `SEPARE_PUBLIC_URL` (locked);
- its **Status**: DNS and the way in, checked when the page opens (**Check again** repeats it);
- how certificates are obtained;
- the previous address and until when it redirects;
- the [project hosts](project-hosts.md).

The change is collapsed at the bottom on purpose: the address is usually set once, after the install.

## Confirm a change with your password

In the Studio, these changes ask you to confirm it's you ([step-up confirmation](security.md#step-up-confirmation)): your password, your two-factor code (or a recovery code) when two-factor authentication is on, or a confirmation link sent by email:

- **Change the address**;
- the [project hosts](project-hosts.md) base domain: **Save** and **Turn off**;
- **Stop redirecting** the previous address.

A wrong password or code changes nothing. After 10 wrong passwords, wait 15 minutes.

These do not ask:

- **Checks and reviews** (dry runs). They change nothing.
- **Agents.** `call_api` on `PUT /v1/instance/site-address` and `…/base-domain` needs an instance admin's personal agent token and `confirm: true`.
- **The CLI on the server** (`separe-server instance address`). It needs shell access to the server.
- **The first-run wizard**, for 24 hours after it starts. The account was created minutes before, in the same flow. A wizard resumed later asks like the Server admin page.

An account without a password confirms with the link, or within 10 minutes of signing in.

Over HTTP, send the password as `currentPassword` or the code as `code`. Without them, a request from a Studio session gets `403 reauth_required`. See [HTTP API: Site address](../reference/http-api/operations.md#site-address).

## Change it from the command line

The CLI runs on the server. In a Docker install:

1. Check the domain:

   ```bash
   cd /opt/separe
   sudo docker compose exec separe separe-server instance address check cms.example.com
   ```

2. See what the change affects, without changing anything:

   ```bash
   sudo docker compose exec separe separe-server instance address set cms.example.com --dry-run
   ```

3. Change it:

   ```bash
   sudo docker compose exec separe separe-server instance address set cms.example.com
   ```

On an npm install, run the same commands in the server's directory:

```bash
npx separe-server instance address set cms.example.com --dry-run
```

A running server picks up the change within 10 seconds.

## Change it with an agent

An instance admin's agent reads it with `get_instance_status { part: "site_address" }` and changes it with `call_api` `PUT /v1/instance/site-address`.

1. The agent calls it with `dryRun: true` and tells you what the change affects and whether the check passed.
2. With your go-ahead, it calls it again with `confirm: true`.

The agent needs no password: its token belongs to an instance admin, and the tool asks for `confirm: true`.

Over HTTP, the same is `PUT /v1/instance/site-address`. See [HTTP API: Site address](../reference/http-api/operations.md#site-address).

## What a change does

1. **Checks again:** DNS, then a token round-trip (below).
2. **Marks the new address as pending.** Caddy may now get a certificate for it.
3. **Gets the certificate:** Separe connects to the new address until it serves a valid certificate, for up to 90 seconds.
4. **Switches.** Links in emails, OAuth, MCP and new media URLs use the new address at once.
5. **Redirects the old address** with `301` (`308` for writes) to the same path on the new one, for 30 days. Change the period with **Redirect the old address for** or `--grace-days`. **Stop redirecting** ends it early.
6. **Rewrites stored media URLs** to the new address, unless media are served from `SEPARE_MEDIA_URL`.

What changes for people and agents:

- **Studio sign-ins:** everyone else signs in again on the new address. Browser sessions belong to an address. The person who made the change stays signed in through the link ([below](#stay-signed-in-on-the-new-address)).
- **Agents connected with OAuth** (MCP clients, `separe login`) connect again. Their tokens name the old address. Personal agent tokens and API tokens keep working.
- **The MCP URL** becomes `<new address>/mcp`. `separe agents mcp` updates a coding agent's configuration.
- **Websites:** point `SEPARE_URL` at the new address. Until then the redirect keeps them working.
- **CORS origins, webhooks and project settings** that name the old address are listed by the review. Change them yourself.
- **Two-factor apps** keep working. Their entries still show the old address as the label.

## Stay signed in on the new address

Browser sessions belong to an address, so the new address does not know your session. When you change the address in the Studio (Server admin › Site address or the first-run wizard), the **Open** button carries a one-time sign-in:

- It works once, for 10 minutes, and only on the new address.
- It signs in the person who made the change, with the same **Remember me** choice as before.
- It travels in the link's fragment (`#handoff=…`), which browsers never send to a server or in a `Referer`. The Studio removes it from the address bar before it uses it.
- Separe stores only a hash of it.

When the link has expired or was used, the Studio shows the sign-in page. Sign in with your email and password.

Agents, the CLI and API tokens get no link: they do not sign in with a browser. Over HTTP the link is `handoff` in the answer of `PUT /v1/instance/site-address`, and it is redeemed with `POST /v1/auth/handoff` ([HTTP API: Site address](../reference/http-api/operations.md#site-address)).

## When the check fails

The check stores a check token, valid for 10 minutes, then fetches `http://<domain>/.well-known/separe-check/<token>` from the server. It must come back through DNS, the firewall and Caddy. A failure names the cause:

- **No DNS record yet** (`no_dns`): the domain has no `A` or `AAAA` record. Create it and wait a few minutes.
- **The domain points at another server** (`wrong_a`): fix the `A` record.
- **An IPv6 record points elsewhere** (`stale_aaaa`): remove the `AAAA` record, or point it at this server's IPv6 address. Let's Encrypt tries IPv6 first.
- **The Cloudflare proxy is in the way** (`cloudflare`): set the record to **DNS only** until the certificate exists. Afterwards the proxy works with SSL/TLS mode **Full (strict)**.
- **A firewall blocks port 80** (`firewall`): open ports 80 and 443 (TCP) in the provider's cloud firewall and in `ufw`.
- **Nothing answers on port 80** (`refused`): Caddy is not running, or the domain points at a machine without a web server.
- **Another web server answers** (`other_server`): the record still points at an old server, or a proxy in front does not pass the check path.

> [!NOTE]
> A check from the server itself does not cross the provider's cloud firewall on most VPS providers. Let's Encrypt does, so a blocked port shows up as a failed certificate, with the cause in the error. [Check from outside](#check-from-outside) finds it before that.

Behind your own proxy that cannot pass `/.well-known/separe-check/`, use **Skip the checks** (`--skip-checks`). When TLS ends at your own proxy, use **Skip the certificate** (`--skip-certificate`). Both options are in Server admin › Site address and, after a check, in the first-run wizard.

## Check from outside

The check above runs from the server itself. When the public address sits on the server's own network interface, as on most VPS providers, that request never crosses the provider's cloud firewall. **Check from outside** asks a probe on the internet to do the same round-trip, so a blocked port 80 shows up before Let's Encrypt fails.

It runs only when you ask for it. Nothing calls the probe by itself.

1. Open **Server admin › Site address**.
2. In **Check from outside**, choose **Check from outside**. It checks the current address.
3. To check a new domain before you change to it, open **Change the site address**, enter the domain and choose **Check from outside** there.

The result has one row for IPv4 and one for IPv6, each with what to change:

- **Reaches this server:** the token came back.
- **Port 80 does not answer:** a firewall in front of the server drops it. Open TCP ports 80 and 443 in the provider's cloud firewall (security group), as well as on the server.
- **Port 80 refuses connections:** nothing listens on port 80 at that address, or a firewall rejects it.
- **No AAAA record: IPv6 not tested:** the domain has no IPv6 address. That is fine when the server has no public IPv6 address.
- **The IPv6 address cannot be reached:** the `AAAA` record points nowhere. Fix it or remove it.
- **Another web server answers:** the token did not match, so the record points at another server, or a proxy in front does not pass `/.well-known/separe-check/` to Separe.
- **Port 80 redirects elsewhere:** the probe follows one redirect, only to the same path over HTTPS on the same host.
- **Not a public address:** the record is a private or reserved address. Nobody on the internet can reach it.
- **Not tested from outside: the probe cannot reach IPv6:** the probe itself has no IPv6 connection (serverless platforms often have none). It says nothing about your `AAAA` record. A probe with IPv6 can test it.
- **Not tested: the probe checked this address too often:** the probe allows 20 checks of one address in 10 minutes. Try again later.

A local or private site address, such as `http://localhost:4400`, cannot be checked from outside. The button says so.

### What the probe receives

Separe sends the probe a `POST` with a JSON body: the host name and a check token, valid for 10 minutes. Anyone who has it in that time can fetch it, so it proves only the way in, nothing else. Nothing goes in the URL. The probe then:

- resolves the host and refuses private and reserved addresses;
- fetches only `http://<host>/.well-known/separe-check/<token>` on port 80, over IPv4 and IPv6, within 5 seconds, the DNS lookup included;
- follows one redirect, only to the same path over HTTPS;
- answers per family only the HTTP status, whether the token matched, an error code and the time. Never the page it got.

The probe learns the host name and, by resolving it, the server's IP address. The default probe stores nothing and logs nothing. Details: [Security: Reachability probe](security.md#reachability-probe).

### Choose the probe

The probe is a server setting, shown under the button. The default is `https://separe.dev/api/reach/`, the probe on the Separe website.

To change it:

1. Choose **Change** next to **Probe**.
2. Enter another probe URL and choose **Save**, or choose **Turn off** or **Use the default**. The URL must be `https`: a plain `http` probe would carry the host and the token in the clear (it is accepted only with `SEPARE_ALLOW_PRIVATE_NETWORK=1`, for a local probe in development).
3. Confirm it's you, as for the address itself.

Any Separe server can be a probe ([Be a probe for other servers](#be-a-probe-for-other-servers)). Use its address with `/v1/reach-probe`, such as `https://cms.example.org/v1/reach-probe`.

Agents use two MCP tools:

- `call_api` `POST /v1/instance/site-address/check-outside` runs the check. `url` in the body is optional and defaults to the current address.
- `call_api` `PUT /v1/instance/site-address/reach-probe` sets the probe with `confirm: true`. `"default"` restores the default, and `""` or `"off"` turns Check from outside off.

Over HTTP, the same is `POST /v1/instance/site-address/check-outside` and `PUT /v1/instance/site-address/reach-probe`. See [HTTP API: Site address](../reference/http-api/operations.md#site-address).

### Be a probe for other servers

This server can answer `POST /v1/reach-probe` for other Separe servers, so they can run their Check from outside through it. It is off by default.

Turn it on only on a server that should be someone's probe: it then answers anyone who asks, with no credentials. This server's own Check from outside does not need it. The rules and limits are in [Security: Reachability probe](security.md#reachability-probe).

1. Open **Server admin › Site address**.
2. At the bottom of **Check from outside**, turn on **Be a probe for other servers**. Turning it off asks first.

Over HTTP, an instance admin sends:

```bash
curl -X PUT "$SEPARE_URL/v1/instance/site-address/serve-probe" \
  -H "Authorization: Bearer $ADMIN_SESSION_OR_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "enabled": true }'
```

- The answer is `{ changed, serveProbe: { enabled, updatedAt, updatedBy }, siteAddress }`. `GET /v1/instance/site-address` returns `serveProbe` too.
- An agent asks with `call_api` on the same route. The change waits for a person's approval in **Server admin › Approvals** ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- Each change is recorded as `instance.serve_probe_changed`.
- While it is off, `POST /v1/reach-probe` answers `404 probe_not_served`.

## Behind a proxy that redirects to HTTPS

Coolify, Dokploy and many load balancers answer port 80 with a redirect to HTTPS and hold the certificate themselves. The check follows that redirect once:

- only to `https://<the same domain>/.well-known/separe-check/<the same token>`, on port 443;
- any other target (another host, path, port or scheme) is not fetched, and the check fails with `other_server`.

When the token comes back over HTTPS, the check passes with a note that a proxy in front holds the certificate (`tlsByProxy: true` over HTTP and MCP). Then:

1. Turn on **Skip the certificate** (`--skip-certificate`, `skipCertificate`). The Studio turns it on for you. Separe's own certificate step does not apply.
2. Set `SEPARE_TRUSTED_PROXIES` so Separe sees the visitors' addresses and the HTTPS scheme, not the proxy's. A proxy on the Docker network (Coolify, Dokploy) is `private`. See [Configuration](../reference/configuration.md).

If the proxy's certificate is not trusted yet, the check still passes and says so: browsers warn until the proxy has a valid certificate.

## Locked by SEPARE_PUBLIC_URL

`SEPARE_PUBLIC_URL` in the server's environment wins over the setting. The Studio then shows the address as locked, and changes are refused with `409 site_address_locked`.

To manage the address in the Studio:

1. Remove `SEPARE_PUBLIC_URL` from `.env`.
2. Restart the server:

   ```bash
   cd /opt/separe
   sudo docker compose up -d
   ```

The address stays the same: Separe stored the value as its setting when it first started with it.

## How certificates work

Caddy gets certificates on demand. At the first HTTPS request for a name, it asks Separe (`GET /internal/tls/ask`) whether the name belongs to this server. Separe approves:

- the site address;
- the previous address, during its redirect period;
- a new address while a change is under way;
- the media host (`SEPARE_MEDIA_URL`, `SEPARE_MEDIA_HOSTS`);
- the server's own IP addresses (`SEPARE_IP_CERTIFICATE`, `SEPARE_SERVER_IPS`);
- the [project hosts](project-hosts.md) of existing projects, `<projectId>.<base domain>`.

So a change needs no edit of the Caddyfile and no restart. The ask endpoint answers only Caddy on the Compose network: requests through a proxy, or from a public address, get `404`.

Without a domain, the installer writes `SEPARE_IP_CERTIFICATE`. Caddy then gets a Let's Encrypt certificate for the IP address with the 6-day `shortlived` profile and renews it by itself. Once the server has a domain, remove that line from `.env` if the IP address should no longer answer HTTPS.

Browsers send no name for an IP address. Behind Docker's network Caddy cannot tell which address a client used, so `https://[<ipv6>]/` gets the IPv4 certificate. On Linux the installer then runs Caddy on the host's network, so the IPv6 address gets its own certificate. See [Deployment: IPv6 IP certificates](deployment.md#ipv6-ip-certificates-host-networking).

> [!IMPORTANT]
> Never delete Caddy's data volume (`separe_caddy-data`). Let's Encrypt issues at most 5 certificates for the same name a week, and Caddy keeps them there.

### Warnings by email

On a server set up by the install script (Caddy in front and `SEPARE_SERVER_IPS` set), the server checks its site address every hour and emails the instance admins when:

- **the certificate expires within 14 days.** Caddy renews it 30 days ahead, so renewing has failed. One email until it is valid for 21 days again.
- **the site address no longer resolves to the server's addresses** (`SEPARE_SERVER_IPS`). It counts only after the address pointed at the server once, and only when two checks in a row saw it elsewhere. A site behind a proxy such as Cloudflare never pointed here, so it is never reported.

Each is sent once per episode and host ([Certificate expires soon](../reference/emails.md#certificate-expires-soon), [Site address no longer points here](../reference/emails.md#site-address-no-longer-points-here)). An admin turns them off with **Server alerts** in Account › Notifications. Servers without Caddy or without `SEPARE_SERVER_IPS` make no such check.

## Reference

- **Studio:** Server admin › Site address, and step 3 of the first-run wizard. The same page sets the base domain of [project hosts](project-hosts.md) and runs [Check from outside](#check-from-outside).
- **CLI:** [`separe-server instance address`](../reference/cli/server.md#instance).
- **MCP:** [`get_instance_status` and `call_api`](../reference/mcp-tools/instance.md#site-address-and-setup).
- **HTTP:** [Site address](../reference/http-api/operations.md#site-address), and the probe route [`POST /v1/reach-probe`](../reference/http-api/operations.md#reachability-probe).
- **Errors:** `invalid_site_address`, `site_address_locked`, `site_address_unreachable`, `site_address_certificate_failed`, `reauth_required`, `probe_not_served`, and for Check from outside `invalid_reach_probe`, `reach_probe_off`, `reach_probe_local`, `reach_probe_rate_limited`, `reach_probe_unavailable`, `reach_probe_refused` in [HTTP API: Site address error codes](../reference/http-api/error-codes/operations.md#site-address-error-codes).
- **Variables:** `SEPARE_PUBLIC_URL`, `SEPARE_SERVER_IPS`, `SEPARE_IP_CERTIFICATE`, `SEPARE_ACME_CA` in [Configuration](../reference/configuration.md).
