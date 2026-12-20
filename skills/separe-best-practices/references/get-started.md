# Get started with Separe in a repository

Set up a website, app or plugin repository against a Separe server: install the package, connect the CLI, check the connection, deploy a first schema and run a first query.

**Jump to:** [What you need](#what-you-need) · [A new project](#a-new-project) · [Install](#install) · [Connect the CLI](#connect-the-cli) · [Check the connection](#check-the-connection) · [The config file](#the-config-file) · [First deploy and query](#first-deploy-and-query) · [Content from the repository](#content-from-the-repository) · [Agent skills](#agent-skills) · [Common mistakes](#common-mistakes)

## What you need

| Value | Where it comes from |
|---|---|
| The server URL | The person who runs the Separe server, e.g. `https://cms.example.com` (locally `http://localhost:4400`). |
| The project id | Eight characters, e.g. `i7598nwo`: in the Studio's address bar (`/admin/p/<id>/…`) and under **Settings › General**. |
| The dataset | Usually `production`. |
| Credentials | Your own login (`npx separe login`) on your machine, or tokens a person creates in the Studio under **Settings › API › Tokens**. |
| Node.js | 24 or newer for the CLI. The SDK itself runs in any JavaScript runtime. |

No server yet? Setting one up is a server task (`npm create separe` in an empty folder, [Quick start](../../../docs/getting-started/quick-start.md#1-run-separe)); the website never installs `@separecms/server`. Like `sanity init`, it asks for a starter schema: `--template clean` (the default: a `siteSettings` singleton with the site name and `seo: seoSite`, the SEO plugin's site defaults) or `--template blog` (also `post`, `page`, `author` and `category`, with `seo` on posts and pages). It writes the schema to `separe.config.ts` in the server folder and, with `--project`, deploys it to the new project. There are no other templates or site kinds: model the rest in code.

**The demo's website.** When the user wants to see the demo project (`separe-server demo`) on a website, or Preview says the website is not running in the demo, run the command the demo printed. It sets up the Next.js example next to the server and starts it at `http://localhost:3000`:

```bash
npx separe-server demo website --project <id> --dry-run   # the plan
npx separe-server demo website --project <id>
```

Run it where the server is installed: it creates the website's tokens as the instance admin. Tokens are Studio only for every token and agent, so over HTTP (`--url` with `--token`) it stops with `studio_only` before it downloads anything. On another machine, ask the user to create the read, browser and forms tokens in the Studio (**Settings › API › Tokens**) and write `.env.local` by hand. `--no-install` writes the files only. Errors: `example_not_demo` (not the demo project), `example_needs_admin`, `studio_only` ([`separe demo website`](../../../docs/reference/cli/server.md#demo-website)).

## A new project

The person wants a project that does not exist yet. Ask before you create one, then use the first way that fits:

1. **The person creates it** in the Studio (**New project**) and gives you the id. Simplest; nothing to set up.
2. **No server yet**, on this machine: run `npm create separe -- --yes --admin-email <their email> --project "My site" --template blog` next to the website (not inside it). It makes the folder `separe-site` and prints the admin's password once (hand it over, never store it) and the project id. Start the server with `npm start` in that folder, then create a deploy token there: `npx separe-server tokens create --project <id> --role developer`.
3. **An organization token** (`tsg_…`, role developer), which an organization administrator creates in the Studio (**Organization settings › Tokens**). With it in `SEPARE_TOKEN`:

   ```bash
   npx separe api GET /v1/organizations
   npx separe api POST /v1/projects --data '{"name":"My site","organizationId":"<org id>"}'
   ```

   The same token deploys the schema and writes content in the new project.

A stored login (`npx separe login`) never carries the admin scope, so it cannot create projects. Then:

- put the id into `separe.config.ts` (`projectId`) and `.env.local` (`SEPARE_PROJECT_ID`);
- deploy the schema ([First deploy and query](#first-deploy-and-query)). A new project's schema is `live` until this first deploy, which makes the code its owner without `--takeover` ([schema](schema.md#owner-code-or-live));
- run `npx separe agents mcp --scope project` again, so the repository's agent connection defaults to the new project. Agents load it in their next session; Claude Code needs a restart (`claude --continue` keeps the conversation).

Guide: [Quickstart: AI coding agents › No project yet](../../../docs/getting-started/ai-coding-agents.md#no-project-yet).

## Install

```bash
npm install separe
```

`separe` is the client: every SDK entry point and the `separe` CLI, plain JavaScript with TypeScript types and no runtime dependencies, so no framework needs `transpilePackages`. It is MIT and holds no server code; the engine (GROQ evaluation, schema validation, the type generator) is in `@separecms/server` under the AGPL ([License](../../../docs/getting-started/license.md)). In a plugin repository install it as a dev dependency (`npm install --save-dev separe`).

> To try an unreleased build, build the packages in a checkout of the Separe repository (`node scripts/pack.mjs`) and install the tarball: `npm install /path/to/separe/dist/separe-<version>.tgz` ([Ecosystem: npm packages](../../../docs/getting-started/ecosystem.md#npm-packages)).

Pin the version to the server's minor (`"separe": "~0.21.0"` for a 0.21 server). To upgrade Separe, read the [upgrade guide](../../../docs/self-hosting/deployment.md#upgrading).

## Connect the CLI

The CLI finds the server and the credential in this order; flags win:

| Source | Use it for |
|---|---|
| `--url`, `--project`, `--token` flags | One-off commands, scripts. |
| `SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_TOKEN` in the environment, or in `./.env.local` and then `./.env` (first file that sets a variable wins, as in Next.js) | CI and sites that keep a deploy token. `SEPARE_ENV_FILE=<path>` reads only that file. |
| The `api` block and `projectId` of `separe.config.ts` | The URL and project for schema commands; `api.tokenEnv` names the token variable (default `SEPARE_TOKEN`). |
| A stored login: `npx separe login` | Your own machine. Opens the browser, signs you in and stores a credential per instance in `~/.config/separe/credentials.json` (mode 0600). Used only when no token flag or variable is set. A login never carries the admin scope. |

```bash
npx separe login --url https://cms.example.com   # browser sign-in; --no-browser prints a URL to open elsewhere
npx separe whoami                                # who you are on that instance, and with which credential
npx separe logout --url https://cms.example.com  # forget the stored credential (--all forgets every instance)
```

Which token for what (a person creates them in **Settings › API › Tokens** and copies the secret, shown once):

| Need | Role | Variable (server-only) |
|---|---|---|
| Deploy the schema, Structure and forms | **Developer** (`schema:write`) | `SEPARE_TOKEN`, or the name in `api.tokenEnv` |
| Read drafts and private datasets on the site's server | **Viewer** (`content:read`) | `SEPARE_READ_TOKEN` |
| Live draft updates in the browser (Next.js `browserToken`) | A second **Viewer** token, draft mode only | `SEPARE_BROWSER_TOKEN` |
| Submit website forms | Write-only token for the form types ([forms](forms.md)) | `SEPARE_FORMS_TOKEN` |
| Change CORS origins with `npx separe cors add` (the change waits for a person's approval in the project's Tasks) | Admin (a stored login is not enough) | Only for that command, given by the person; never stored in the repository |
| Show a draft or a release to someone without an account: `npx separe api POST preview-links --data '{"document": "<id>", "label": "<for whom>", "expiresInDays": 7}'` (`api GET preview-links` lists them; the project's Who can share must allow you) | **Editor** or up (`preview:share`) | The stored login, or a token given for that command. Hand the printed link over in the same answer: without `SEPARE_SECRET_KEY` on the server it is shown once ([Preview links over HTTP](../../../docs/guides/preview-links.md#preview-links-over-http)) |
| Check a scheduled email digest the person asks about: `npx separe digest list`, `npx separe digest preview <id>` (`--as <user id>` for a recipient's copy), `npx separe digest send <id> --dry-run` for who would get it ([CLI: digest](../../../docs/reference/cli/content.md#digest)). A real send (`send <id> --yes`) only when the person asks | Admin (`--org <id>`: organization administrator; `--instance`: instance admin) | The stored login, or a token given for that command |
| Pull the project's settings file with `npx separe pull settings` and deploy it with `npx separe deploy --only settings` | Admin | Only for that command, given by the person. The file (`separe.settings.json`) holds no secret and may be committed; run `npx separe deploy --dry-run` and show it before the deploy. The deploy waits for a person's approval in the project's Tasks |

Incorrect: a token in a file the browser loads.

```bash
NEXT_PUBLIC_SEPARE_TOKEN=tsk_...   # shipped to every visitor
```

Correct: server-only names, in `.env.local` (git-ignored).

```bash
SEPARE_URL=https://cms.example.com
SEPARE_PROJECT_ID=i7598nwo
SEPARE_DATASET=production
SEPARE_TOKEN=tsk_...        # Developer: schema deploys
SEPARE_READ_TOKEN=tsk_...   # Viewer: drafts on the server
```

## Check the connection

```bash
npx separe doctor          # add --json for machine-readable output
```

It checks, in order: the config, that the server answers (`/healthz`), that the `separe` package and the server are the **same minor version**, that the project is readable, and that a query runs. Every warning has a hint, for example `npm install separe@0.21` when the versions differ. Exit code `1` means a check failed.

## The config file

`separe.config.ts` sits at the root of the repository. Node runs it without a build step, so relative imports keep their `.ts` extension.

```ts
// separe.config.ts
import { defineConfig } from 'separe/schema'
import { post } from './schemaTypes/post.ts'

export default defineConfig({
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: 'production',
  api: { url: process.env.SEPARE_URL! },   // the deploy token comes from SEPARE_TOKEN (or api.tokenEnv)
  schema: [post],
  // structure: defineStructure(...)        // optional, see structure.md
})
```

A new project starts with the `siteSettings` singleton (`seo: seoSite`): keep it, it carries the site's SEO defaults ([seo-geo](seo-geo.md)). If `npm create separe` wrote the starter `separe.config.ts` into the server folder, move it (and its `schemaTypes/`) into the website repository, or keep deploying from there; one place owns the schema.

The project already has a schema? Pull it instead of retyping it: `npx separe schema pull --out separe.schema.ts`, import it as `schema`, and `npx separe schema diff` reports no changes. Who owns the schema (`code` or `live`) is in [schema](schema.md#owner-code-or-live).

## First deploy and query

```bash
npx separe schema diff      # what would change; nothing is saved
npx separe schema deploy    # dry run first, then apply
npx separe documents query '*[_type == "post"][0...3]{_id, title}'   # published content, as visitors see it
```

The client, once, in a server-only module:

```ts
// lib/separe.ts
import { createClient } from 'separe'

export const client = createClient({
  apiHost: process.env.SEPARE_URL!,
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: process.env.SEPARE_DATASET ?? 'production',
  apiVersion: '2026-11-01',
  useCdn: true,
})
```

When the server has project hosts (`separe doctor` shows a **Project host** line, the Studio shows it under Settings › API › API address), the client may use them like `@sanity/client`: `apiHost: 'https://api.example.com'` (the base domain) and `useProjectHostname: true` send requests to `https://<projectId>.api.example.com/v…`. Keep `SEPARE_URL` as the site address: the `separe` CLI, MCP and the Studio stay there ([Project hosts](../../../docs/self-hosting/project-hosts.md)).

Then a typed query ([typegen](typegen.md)):

```ts
import { defineQuery } from 'separe'
export const POSTS_QUERY = defineQuery(`*[_type == "post" && defined(slug.current)] | order(publishedAt desc)[0...12]{ _id, title, "slug": slug.current }`)
const posts = await client.fetch(POSTS_QUERY)
```

Published content of a public dataset needs no token. Now pick the framework reference ([nextjs](nextjs.md), [astro](astro.md), [sveltekit](sveltekit.md), [nuxt](nuxt.md), [react-router](react-router.md), [angular](angular.md), [static-sites](static-sites.md), [other-languages](other-languages.md)).

## Content from the repository

Seed or update content from files in the repository (fixtures, a launch page, a converted export) with the CLI, not a hand-written script against the API. It needs a token with `content:write` (`SEPARE_TOKEN`, an Editor token) and, for uploads, `assets:write`. Each command is one transaction; run it with `--dry-run` first and show the user the result.

```bash
npx separe media upload public/hero.jpg --alt "The harbour at dusk"   # prints the asset id: image-…
npx separe documents create content/launch.json --dry-run             # one object, an array, or NDJSON; - reads stdin
npx separe documents create content/launch.json --missing             # --missing skips ids that exist, --replace overwrites them
npx separe documents patch drafts.launch --set title="Launch week" --unset subtitle
npx separe documents publish launch --dry-run                         # publish only when the user asks for it
```

- Give each document an `_id` with `drafts.` (`drafts.launch`), so it lands as a draft for a person to review and publish. An `_id` without it writes the live document.
- Reference an uploaded image by its id: `"mainImage": { "_type": "image", "asset": { "_ref": "image-…" } }`.
- `--json` prints the server's answer (`results` names every written id); an error prints `{ "error": { "code", "message", "hint" } }`, and the `hint` is the next step.
- An invalid draft is saved and its problems are listed; `--strict` refuses it. `publish` refuses invalid drafts with `422 validation_failed`.

Every flag: [CLI reference: documents](../../../docs/reference/cli/content.md#writing-documents), [media](../../../docs/reference/cli/content.md#media).

## Agent skills

```bash
npx separe agents --url https://cms.example.com   # the MCP server for the coding agents, and the client skills into .claude/skills
npx separe agents --list                          # what it would install: the skills and the agents found
npx separe agents skills --dir .cursor/skills     # only the skills, into another agent's folder
npx separe agents skills --force                  # overwrite local copies after an upgrade
```

The installed copies link to the documentation of the installed version. A known server's plugin skills (SEO, GEO, …) come along. Content editing, translations, media and administration over MCP are server skills; `separe agents` adds the Separe server to the user's coding agents with OAuth, without touching their other MCP servers. In the site's repository use `npx separe agents --scope project`: the repository's `projectId` becomes the connection's default project, so its tools act there without a `project` argument.

## Common mistakes

| Symptom | Cause and fix |
|---|---|
| `unknown_flag` or `Unknown command` | Every command checks its flags and names the closest one (`Did you mean --keep-last?`). Run `npx separe <command> --help`; never keep a misspelt flag in a script. |
| `confirmation_required` (exit 1) | A server command that deletes or overwrites data (`npx separe-server dataset import --conflict overwrite`, `backup restore`, `upgrade`) needs `--yes` without a terminal. Show the user its `--dry-run` first; add `--yes` only after they agreed. |
| `server_only` from the CLI | The command runs on the server (`init`, `instance`, `tokens`, `migration run`, `backup server`, …): `npx separe-server <command>` where `@separecms/server` is installed, or ask the person who runs the server. |
| `401` or `403` from `schema deploy` | The token lacks `schema:write` (Developer role), or the variable named in `api.tokenEnv` is empty. `npx separe whoami` shows which credential the CLI uses. |
| `doctor` warns about versions | `npm install separe@<server minor>`. |
| The CLI ignores `.env.local` in a script | The shell expanded `$SEPARE_PROJECT_ID` before the CLI loaded the file. Let the CLI read the variables; do not pass them as flags in `package.json` scripts. |
| Config fails to load | A relative import without `.ts`, or a validation function (`(rule) => …`) in a field. |
