---
updated: 2026-12-22
---

# Run Separe locally

Run Separe on your own computer to try it, to build a website against it, or to work on Separe itself. When the site is ready, the same content moves to a server ([Move from local to a server](#move-from-local-to-a-server)).

Locally there is no TLS, no proxy and no email server to set up. The Studio runs on `http://localhost:4400/admin/`, emails go to a dev inbox in the Studio, and the website runs next to it on port 3000. To put Separe on a server instead, read [Install script](install-script.md) or [Deployment](deployment.md).

**On this page**

- [Choose a way to run it](#choose-a-way-to-run-it)
- [With npm](#with-npm)
- [With Docker Desktop](#with-docker-desktop)
- [From a checkout of the repository](#from-a-checkout-of-the-repository)
- [The Studio and a website side by side](#the-studio-and-a-website-side-by-side)
- [AI features with a local model](#ai-features-with-a-local-model)
- [Email](#email)
- [Local HTTPS, only if you need it](#local-https-only-if-you-need-it)
- [Where the data lives](#where-the-data-lives)
- [Reset and reseed](#reset-and-reseed)
- [Stop and back up](#stop-and-back-up)
- [Move from local to a server](#move-from-local-to-a-server)

## Choose a way to run it

- **npm** (`npm create separe`): the usual start. Needs Node.js 24. One folder holds the server, its `.env` and its data.
- **Docker Desktop**: no Node.js on your computer, and the same image and Compose file as on a server. The [install script](install-script.md#on-your-computer) does every step of [With Docker Desktop](#with-docker-desktop) with one command, and upgrades it when you run it again:

  ```bash
  curl -fsSL https://separe.dev/install.sh | bash
  ```

- **A checkout of the repository**: for contributors to Separe. The server restarts on code changes.

All three serve the same Studio, APIs and MCP endpoint on port 4400.

## With npm

1. Create the project. It installs `@separecms/server` and the `separe` client, then asks four questions:

   ```bash
   npm create separe my-cms
   ```

2. Answer **This computer** and `http://localhost:4400` (Enter accepts both). Type your email to get an admin with a generated password, and pick a starter schema ([Quick start](../getting-started/quick-start.md#1-run-separe)). Nothing is written until you confirm the review screen.
3. Start it:

   ```bash
   cd my-cms
   npm start        # http://localhost:4400/admin/
   ```

The project's scripts:

- `npm start` runs `separe-server serve`. Ctrl-C stops it.
- `npm run doctor` checks the setup (`separe-server doctor`).
- `npm run separe -- <command>` runs any server command. It is the same as `npx separe-server <command>`.

Restart the server after you edit `.env`. There is no watch mode, because the server code comes from the package.

When port 4400 is taken, init offers the next free one. It writes it to `.env` as `SEPARE_PORT`, with the matching `SEPARE_PUBLIC_URL`.

## With Docker Desktop

You need [Docker Desktop](https://docs.docker.com/desktop/) (or Docker Engine 28 and Compose 2.24 or newer) and a checkout of the repository. The steps below are what the [install script](install-script.md#on-your-computer) does for you; follow them to set it up by hand.

1. Get the repository and the example `.env`. Every line in it is commented out: the defaults fit a local run.

   ```bash
   git clone https://github.com/separecms/separe.git
   cd separe
   cp .env.example .env
   ```

2. Build the image and start Separe on `127.0.0.1:4400`:

   ```bash
   docker compose up -d --build
   ```

3. Read the one-time setup token from the log:

   ```bash
   docker compose logs separe
   ```

4. Open `http://localhost:4400/admin/`, enter the token, and create the admin and the first project.

The data lives in the Docker volume `separe_separe-data`, so it survives `docker compose down` and rebuilds.

**Another port.** Set both values in `.env`:

```bash
SEPARE_HOST_PORT=4500
SEPARE_PUBLIC_URL=http://localhost:4500
```

Then start it again:

```bash
docker compose up -d
```

**Demo content.** `separe demo` can run next to the server, which picks up the new project on its next request:

```bash
docker compose run --rm separe demo
```

**Server commands** run inside the container:

```bash
docker compose exec separe separe-server doctor
```

**The website from inside the container.** `localhost` inside the container is the container itself. A webhook to a site on your computer goes to `http://host.docker.internal:3000/…` on Docker Desktop. On Linux, add the `host-gateway` mapping from [AI features with a local model](#ai-features-with-a-local-model).

Everything about the image and the Compose file is in [Deployment: Docker](deployment.md#docker).

## From a checkout of the repository

For contributors. The server restarts when its code changes.

```bash
git clone https://github.com/separecms/separe.git
cd separe
npm install
npm --prefix admin install
npm run build:admin    # the Studio, once (or use npm run dev:admin for hot reload)
npm run demo           # demo project; prints the admin login and tokens
npm run dev            # server on :4400 with node --watch
npm run dev:admin      # optional: the Studio on http://localhost:5173/admin/ with hot reload
```

`npm run dev:admin` proxies the API, media and MCP to port 4400. More in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## The Studio and a website side by side

Separe runs on port 4400 and the website on 3000. Next.js, Astro and SvelteKit pick their own default port: set it to 3000, or allow their port in CORS.

- **Studio:** `http://localhost:4400/admin/`
- **API and queries:** `http://localhost:4400/p/<projectId>/v1/…`
- **MCP for agents:** `http://localhost:4400/mcp`
- **Website:** `http://localhost:3000`

1. **Connect the site.** Put the values in the site's `.env.local`. The token comes from **Settings › API › Tokens** and is needed for the CLI and drafts ([Quick start: create the site](../getting-started/quick-start.md#3-create-the-site)).

   ```bash
   SEPARE_URL=http://localhost:4400
   SEPARE_PROJECT_ID=<the project id>
   SEPARE_TOKEN=<a token>
   ```

   Check the connection from the site:

   ```bash
   npx separe doctor
   ```

2. **Allow the site's origin** for browser requests, such as live preview and forms sent from the browser. The demo adds it already. Or use **Settings › API › CORS origins**.

   ```bash
   npx separe cors add http://localhost:3000
   ```

3. **Set up preview and revalidation.**
   - Set the preview URL to `http://localhost:3000` under **Settings › Websites**.
   - Point a webhook at `http://localhost:3000/api/revalidate`. From Docker, use `http://host.docker.internal:3000/api/revalidate`.
   - Webhooks may reach private addresses while Separe runs on `localhost` ([Webhooks](../guides/webhooks.md)).

The Next.js example in the repository (`examples/next-site`) is set up this way. Copy its `.env.example` to `.env.local` and fill in the values that `npm run demo` prints. For other frameworks, see [Frameworks](../guides/frameworks/README.md).

## AI features with a local model

AI actions, translations and AI automation steps need an LLM. Locally you can use a model on your own computer through an OpenAI-compatible server, with no API key and no cost per call.

1. Start a local model server.
   - **Ollama.** Install [Ollama](https://ollama.com/download), pull a model that fits your memory, and leave it running. It listens on `127.0.0.1:11434`.

     ```bash
     ollama pull qwen3:8b
     ```

     Then [give it enough context](../guides/ai/ollama.md#ollama-on-your-own-computer-or-server) for the assistant.

   - **LM Studio.** Download a model and start the server from the **Developer** tab ([LM Studio server](https://lmstudio.ai/docs/developer/core/server)). It listens on port 1234.

     ```bash
     lms server start
     ```

2. In the Studio, open **Server admin › AI** and choose **Ollama**, or **Custom (OpenAI-compatible)** with the LM Studio preset. The address depends on how Separe runs:

   | Separe runs | Ollama | LM Studio |
   |---|---|---|
   | With npm | `http://localhost:11434/v1` | `http://localhost:1234/v1` |
   | In Docker | `http://host.docker.internal:11434/v1` | `http://host.docker.internal:1234/v1` |

3. Pick the model (`qwen3:8b`, or the id LM Studio shows) and click **Test connection**.
4. Make it the main model ([Server AI](../guides/ai/models.md#providers)).

Separe asks for structured output with a JSON schema. If the test answers but the output is not JSON (`agent_output_invalid`), try a larger or newer model.

**Docker on Linux** has no `host.docker.internal` by default.

1. Add it with a `docker-compose.override.yml` next to `docker-compose.yml`. Compose reads it automatically.

   ```yaml
   services:
     separe:
       extra_hosts:
         - "host.docker.internal:host-gateway"
   ```

2. Let Ollama listen beyond loopback with `OLLAMA_HOST=0.0.0.0`. Then keep port 11434 closed in your firewall.

## Email

Locally you need no mail server. While `SEPARE_PUBLIC_URL` is `http://localhost:…` and no transport is set, every email goes to the **dev inbox**.

- **Email log** in the Studio (Insights in the project's sidebar) shows each message as the recipient would see it. Account emails, and the mail of every project, are in **Server admin › Message log**.
- Invitation, password-reset and sign-in links are also printed in the server log.
- More in [Email: the dev inbox](email.md#the-dev-inbox).

To test real SMTP, run Mailpit and point Separe at it ([Email: Mailpit](email.md#mailpit)). In a checkout, either command starts it with its inbox on `http://localhost:8025`:

```bash
npm run mail:dev                              # docker run, SMTP on localhost:1025
docker compose --profile mail up -d mailpit   # next to Separe in Compose, SMTP on mailpit:1025
```

## Local HTTPS, only if you need it

Plain `http://localhost` is fine for almost everything, because browsers treat `localhost` as a secure context. Use HTTPS locally only when something requires it, such as a website that runs on `https://` locally and embeds the Studio's preview, or a test of `Secure` cookies.

1. Put Caddy in front of Separe with its local certificate authority:

   ```bash
   caddy trust     # once: installs Caddy's local CA in your system
   caddy reverse-proxy --from https://localhost:8443 --to localhost:4400
   ```

2. Set these in Separe's `.env`, then restart Separe:

   ```bash
   SEPARE_PUBLIC_URL=https://localhost:8443
   SEPARE_TRUSTED_PROXIES=loopback
   ```

> [!NOTE]
> With an `https://` site address, Separe sends `Strict-Transport-Security` for one year. The browser then forces `https://` on every `localhost` port, your website's too. The lifetime is fixed, so set up local HTTPS only when you need it.

Set the address before you upload media, because asset URLs contain it ([When to set SEPARE_PUBLIC_URL](../reference/configuration.md#when-to-set-separe_public_url)).

In Docker, the `tls` profile serves `https://localhost` the same way, with Caddy's CA inside the container ([HTTPS with Caddy](deployment.md#https-with-caddy)). Your browser does not trust that CA.

For a public HTTPS address, such as an MCP client in the cloud or a colleague's browser, use a real server ([Server providers](providers/README.md)) rather than a tunnel to your computer.

## Where the data lives

- **npm project:** the data is in `./data` in the project. The secret key is `SEPARE_SECRET_KEY` in `.env`.
- **Checkout:** the data is in `./data` in the checkout. The secret key is `data/secret.key`, unless `.env` sets it.
- **Docker:** the data is in the volume `separe_separe-data`. The secret key is `/data/secret.key` in the volume, unless `.env` sets it.

Also:

- `SEPARE_DATA_DIR` moves the data directory.
- `data/` and `.env` are in `.gitignore`. Never commit them.
- What the data directory holds: [Data directory layout](../reference/configuration.md#data-directory-layout).

## Reset and reseed

### Add the demo project

Run `separe demo`. It adds to what you have. A running server picks the new project up on its next request.

```bash
npx separe-server demo            # in an npm project (npm run demo in a checkout)
npx separe-server demo --photos   # or: real photos and videos from Pexels into ~/.cache/separe/demo-media first
```

It creates the *Demo site* project, its team and five tokens, and prints them. It also creates a second organization, *Acme Agency*, with one small project. On an instance without an admin, it also creates the admin `demo@example.com` with the password `demo`. Running it again keeps the demo projects that are there and adds the missing ones ([Reset the demo](../getting-started/demo.md#reset-the-demo)). What it contains: [The demo project](../getting-started/demo.md).

The demo password and tokens are public. They are for local demos only: change the password before the server is reachable from the internet, and never move an instance with the demo to a server.

### Start from scratch

This deletes all local content, users and tokens.

- **npm project or checkout:**
  1. Stop the server.
  2. Move the data directory away (or delete it):

     ```bash
     mv data data.old
     ```

  3. Start again. The server prints a new setup token. Or run `separe demo` first.
  4. Put the new project's id into `separe.config.ts`.
- **Docker:** delete the volume and start again. Add the last two commands for demo content.

  ```bash
  docker compose down -v
  docker compose up -d
  docker compose run --rm separe demo
  docker compose restart separe
  ```

## Stop and back up

**Stop** with Ctrl-C (npm) or with `docker compose stop` (Docker). Nothing is lost. Start again with `npm start` or `docker compose start`.

**Back up one project** while it runs. This writes the documents, drafts, assets, schema and settings ([Export](backups-and-migration.md#export)):

```bash
npx separe-server dataset export --project <id> --out site.tar.gz
```

**Back up the whole instance.** Stop the server and copy the data directory together with `.env`. `.env` holds the secret key, so keep the copy private.

```bash
tar czf separe-$(date +%F).tar.gz data .env
```

For Docker, stream the volume out as in [Backing up the volume](deployment.md#backing-up-the-volume).

## Move from local to a server

Set up the server first ([Server providers](providers/README.md)). Then pick what to move.

### One project, without users and tokens (recommended)

This sends a snapshot of the local project to the server: documents, drafts, assets, schema and settings. The server keeps its own users, tokens and secrets, takes a safety snapshot first, and recomputes asset URLs for its own address ([Copy to another server](backups-and-migration.md#8-copy-to-another-server)).

1. On the server, create the project and an API token with the **admin** permission.
2. In the local Studio, open **Settings › Data › Backups › Add target** and pick the kind **Separe instance**. Name it `production` and enter the server's URL (`https://cms.example.com`), the project id there and the admin token. Click **Test**.
3. Open **Settings › Data › Promote › Copy to another server**. Pick the target, look at the preview and click **Copy to server**. Or from the terminal:

   ```bash
   npx separe-server backup send --project <local id> --target production --dry-run
   npx separe-server backup send --project <local id> --target production
   ```

Copy again whenever the local project has changes for the server.

### One project as a file

1. Export it locally with `dataset export` ([Stop and back up](#stop-and-back-up)).
2. On the server, open the new project's **Settings › Data › Export / Import** and press **Import an archive…**. Turn on **Apply the archive's schema** and **Apply its settings**, choose **As in the archive**, and check the plan before you import ([Import an archive](backups-and-migration.md#import-an-archive)). Import each dataset of the project this way.

### The whole instance, with users, tokens and history

1. Stop the local server.
2. Copy the data directory into the server's data volume ([restore into the volume](deployment.md#backing-up-the-volume)).
3. Use the same `SEPARE_SECRET_KEY` on the server. Otherwise stored credentials and 2FA secrets cannot be read.
4. Asset URLs still contain `http://localhost:4400`. Set the server's `SEPARE_PUBLIC_URL`, keep Separe stopped, and rewrite them, once per project ([CLI: separe api](../reference/cli/content.md#common-calls)):

   ```bash
   docker compose run --rm separe api POST media/rewrite-urls --project <id>
   ```

5. Start Separe.

### From SQLite to Postgres

On the server, use `separe-server instance move` ([Storage: moving an existing instance](storage.md#moving-an-existing-instance)).
