---
updated: 2026-12-08
---

# Project hosts

A project host gives each project's API its own address, like Sanity's `<projectId>.api.sanity.io`. With the base domain `api.example.com`, these two requests are the same:

```bash
curl "https://cms.example.com/p/w9zcn2uw/v1/data/query/production?query=count(*)"
curl "https://w9zcn2uw.api.example.com/v1/data/query/production?query=count(*)"
```

Project hosts are optional. The site address keeps serving every project's API at `/p/<projectId>/v1`. To give the server its own domain first, read [Site address](site-address.md).

**On this page**

- [Turn them on](#turn-them-on)
- [DNS](#dns)
- [Certificates](#certificates)
- [Use them from a website](#use-them-from-a-website)
- [What a project host serves](#what-a-project-host-serves)
- [Turn them off or move them](#turn-them-off-or-move-them)
- [Troubleshooting](#troubleshooting)
- [Reference](#reference)

## Turn them on

1. Create the wildcard DNS record ([DNS](#dns)).
2. In the Studio, open **Server admin › Site address**.
3. Under **Project hosts**, enter the base domain, such as `api.example.com`, and choose **Check**. The check looks up a random name under the domain, which only a wildcard record answers.
4. Choose **Save**, and confirm it's you: your password, your two-factor code when it is on, or a confirmation link. See [Confirm a change with your password](site-address.md#confirm-a-change-with-your-password).
5. Open a project's **Settings › API**. **API address** shows its project host, such as `https://w9zcn2uw.api.example.com/v1`, and the client options for it.

From the command line on the server:

```bash
cd /opt/separe
sudo docker compose exec separe separe-server site-address base-domain api.example.com --dry-run
sudo docker compose exec separe separe-server site-address base-domain api.example.com
```

On an npm install, in the server's directory:

```bash
npx separe-server site-address base-domain api.example.com --dry-run
npx separe-server site-address base-domain api.example.com
```

The dry run checks the wildcard record and changes nothing. A running server picks the change up within 10 seconds.

An instance admin's agent calls the same route with `call_api`: first with `dryRun: true`, then with `confirm: true`.

```json
{ "name": "call_api", "arguments": { "method": "PUT", "path": "/v1/instance/site-address/base-domain", "body": { "baseDomain": "api.example.com" }, "dryRun": true } }
```

## DNS

At your DNS provider, create one wildcard record for the base domain:

- **`A`**: `*.api.example.com` with the server's IPv4 address.
- **`AAAA`**: only for the server's own IPv6 address.

One record covers every project, also the ones you create later. Turn off any proxy (Cloudflare: **DNS only**) until the certificates exist.

`separe-server doctor` checks the record (check `project_hosts`). It looks up `separe-check-<random>.api.example.com` and compares the answer with the server's addresses.

> [!NOTE]
> The base domain itself (`api.example.com`) needs no record. Only its subdomains are project hosts.

## Certificates

**On demand (the default).** Caddy in the [Docker setup](deployment.md#https-with-caddy) gets a certificate for each project host at its first HTTPS request. Before it does, it asks Separe, and Separe approves only `<projectId>.<base domain>` of a project that exists. Random names get nothing, so scanners cannot use up Let's Encrypt's limits. You change nothing in the Caddyfile.

The first request to a new project host waits a few seconds for its certificate. Open the API address once after you create a project to get it ahead of time.

**One wildcard certificate.** For many projects, or to avoid the first-request wait, use a wildcard certificate for `*.api.example.com`. Let's Encrypt issues wildcards only through a DNS challenge, so Caddy needs your DNS provider's module and an API token.

1. Build a Caddy image with the module. This example uses Cloudflare; [caddy-dns](https://github.com/caddy-dns) lists the others. Save it as `deploy/caddy.Dockerfile`:

   ```dockerfile
   FROM caddy:2.11.9-builder AS builder
   RUN xcaddy build --with github.com/caddy-dns/cloudflare
   FROM caddy:2.11.9
   COPY --from=builder /usr/bin/caddy /usr/bin/caddy
   ```

2. In `docker-compose.yml`, build the `caddy` service from it, and pass the token:

   ```yaml
   caddy:
     build: { context: ., dockerfile: deploy/caddy.Dockerfile }
     environment:
       CLOUDFLARE_API_TOKEN: ${CLOUDFLARE_API_TOKEN}
   ```

3. Add a site for the wildcard to `deploy/Caddyfile`, before the `https://` site:

   ```caddy
   *.api.example.com {
   	tls {
   		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
   	}
   	import separe
   }
   ```

4. Put `CLOUDFLARE_API_TOKEN` in `.env` (a token with **Zone › DNS › Edit** for the zone), then restart:

   ```bash
   sudo docker compose --profile tls up -d --build
   ```

With your own proxy (nginx, a load balancer), point a wildcard certificate and `server_name *.api.example.com` at Separe the same way as the site address, and keep the `Host` header.

## Use them from a website

**JavaScript.** Like `@sanity/client`, set `apiHost` to the base domain and turn on `useProjectHostname`:

```ts
import { createClient } from 'separe'

export const client = createClient({
  apiHost: 'https://api.example.com',
  useProjectHostname: true,
  projectId: 'w9zcn2uw',
  dataset: 'production',
  useCdn: true,
})
```

- Requests go to `https://w9zcn2uw.api.example.com/v2026-11-01/…`.
- The Next.js helpers (`defineLive`, `SepareLive`) and the image and video URL builders take the setting from the client.
- Image URLs built from a reference (`urlFor(post.mainImage)`) use the project host too. It serves the project's public media.
- Scripts that call the management API, the `separe` CLI and MCP keep using the site address: a project host serves only the project API.

**Any other language.** Use `https://<projectId>.<base domain>/v1/…` wherever the docs say `<site address>/p/<projectId>/v1/…`.

**CORS.** Browsers send the website's origin, as they do to the site address. Add it under **Settings › API › CORS origins**.

## What a project host serves

- **The project API**: every route under `/p/<projectId>/v1/…` (or `/vYYYY-MM-DD/…`), as `/v1/…`. Query strings are kept.
- **The project's public media**: `/images|files|thumbs/<projectId>/…`, anonymously, like the [media host](performance-and-caching.md#media-cdn). Stored asset URLs still point at the site address, or at `SEPARE_MEDIA_URL`.
- **Nothing else.** The Studio, `/mcp`, sign-in, the instance API (`/v1/projects/…`), `/healthz` and other projects' media answer `404 not_found` with a `hint` that names the site address.

How requests are treated:

- **Credentials:** API tokens (`Authorization: Bearer …`) and anonymous reads only. Session cookies are never read there, and no response sets one. Studio sessions stay on the site address.
- **CORS:** the project's CORS origins apply. The site address counts as a foreign origin there.
- **Unknown project ids** answer `404 not_found`, as `/p/<id>/…` does. The answer reveals nothing more about other projects.
- **Rate limits, the firewall, caching and analytics** see the request as `/p/<projectId>/v1/…`. Analytics and the request log record that path, so a project's traffic shows up in one place, whichever address the website uses.
- **HSTS:** project hosts send the same `Strict-Transport-Security` header as the site address.
- **Project ids with `_`** are not valid host names and have no project host. Ids that Separe generates are always valid.
- **The site address and the media host** are never project hosts, even when they sit under the base domain.

## Turn them off or move them

- **Turn off:** **Server admin › Site address › Project hosts › Turn off**, `PUT /v1/instance/site-address/base-domain` with `baseDomain: null`, or the CLI:

  ```bash
  sudo docker compose exec separe separe-server site-address base-domain off
  ```

  Websites that use project hosts stop reaching the API. Point them back at the site address first.
- **Move:** save another base domain. The old one stops at once: there is no redirect. Change the websites first, then the domain.
- **Change the site address:** project hosts are not affected ([Site address](site-address.md)).

## Troubleshooting

- **`404 not_found` "No project … on this server":** the first label is not a project id of this server. Copy the address from the project's **Settings › API**.
- **`404 not_found` "… on the project host":** the path is not part of the project API. Use the site address for the Studio, MCP, sign-in and `/v1/projects/…`.
- **A TLS error on a new project host:** the certificate is being issued. Try again after a few seconds. `docker compose logs caddy` says why it failed, for example a missing DNS record.
- **`403 host_not_allowed`:** `SEPARE_ALLOWED_HOSTS` is set and the request's host is not a project host of the current base domain. Check the base domain.
- **`401` with a session in the browser:** project hosts ignore cookies. Use a token on the server side, or the site address.

## Reference

- **Studio:** Server admin › Site address › Project hosts; Settings › API › API address.
- **CLI:** [`separe-server site-address base-domain`](../reference/cli/server.md#site-address).
- **MCP:** [`call_api` on the base domain route](../reference/mcp-tools/instance.md#site-address-and-setup), `get_instance_status` (`site_address.projectHosts`), `get_project_context` (`api`).
- **HTTP:** [Project hosts](../reference/http-api.md#project-hosts), [`PUT /v1/instance/site-address/base-domain`](../reference/http-api/operations.md#site-address).
- **SDK:** [`useProjectHostname`](../reference/sdk/client.md#clientconfig).
- **Errors:** `invalid_base_domain` in [HTTP API: Site address error codes](../reference/http-api/error-codes/operations.md#site-address-error-codes).
