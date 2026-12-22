# separe

The client for [Separe](https://github.com/separecms/separe), the open-source content platform and headless CMS for teams and AI agents. It works the way Sanity does, on your own server. This package is what a website, a frontend or a plugin repository installs: the SDK and the `separe` CLI. It has no runtime dependencies and ships plain JavaScript with TypeScript types, so frameworks need no `transpilePackages`.

```bash
npm install separe
```

The server is a separate package, [`@separecms/server`](https://github.com/separecms/separe/blob/main/docs/self-hosting/install-and-configure.md) (`npm create separe`, or the Docker image).

## Query content

```ts
import { createClient, defineQuery } from 'separe'

const client = createClient({ url: process.env.SEPARE_URL!, projectId: process.env.SEPARE_PROJECT_ID!, dataset: 'production' })
const POSTS = defineQuery(`*[_type == "post"] | order(publishedAt desc) { _id, title, "slug": slug.current }`)
const posts = await client.fetch(POSTS)
```

## Entry points

| Import | What |
|---|---|
| `separe` | `createClient`, `defineQuery`, `Patch`, `Transaction`, stega and i18n helpers |
| `separe/schema` | `defineType`, `defineField`, `defineConfig`, `definePlugin`: the schema, the site config and plugins as code |
| `separe/next` | Next.js App Router: cached fetch helpers, draft mode, the routing proxy (`createSepareProxy`), the website firewall |
| `separe/next/revalidate`, `separe/next/live`, `separe/next/visual-editing` | revalidation webhook route, live content, visual editing |
| `separe/next/seo`, `separe/next/menus` | the SEO plugin: metadata, JSON-LD, robots, sitemap, `llms.txt` and Markdown pages; navigation menus |
| `separe/image` | the image URL builder (`createImageUrlBuilder`) and the `next/image` loader (`separeImageLoader`) |
| `separe/portable-text` | Portable Text to HTML and plain text |
| `separe/forms` | forms as code and validation |
| `separe/structure` | the Studio's Structure as code |
| `separe/preview`, `separe/live`, `separe/visual-editing` | preview secrets, live updates, overlays for any framework |
| `separe/webhooks`, `separe/firewall`, `separe/manage`, `separe/migrate` | webhook signatures, the website firewall, the management API, content migrations |
| `separe/studio`, `separe/studio-env` | types for Studio plugin code |

The full list with examples: [the ecosystem page](https://github.com/separecms/separe/blob/main/docs/getting-started/ecosystem.md) and the [SDK reference](https://github.com/separecms/separe/blob/main/docs/reference/sdk.md).

## CLI

The `separe` command talks to a running server: `--url`, `--project` and `--token`, or `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN` (also read from `./.env`), or the `api` block of `separe.config.ts`.

```bash
npx separe deploy --dry-run               # what a deploy would change: schema, settings, automations, dictionary
npx separe deploy                         # the schema, Structure and the rest of separe.config.ts to the server
npx separe typegen --out lib/separe.types.ts --queries 'lib/**/*.ts'
npx separe agents                         # the MCP server and the agent skills for Claude Code, Cursor, Codex …
npx separe doctor                         # can this machine reach the server, read the project, run a query?
```

Also `schema diff|deploy|pull`, `pull settings|automations|routes|firewall`, `documents query|get|create|patch|publish`, `media upload`, `cors list|add|remove`, `api`, `dataset` and `backup`. `npx separe --help` lists them. Server commands (`init`, `serve`, backups, users, …) run where `@separecms/server` is installed (`npx separe-server …`); in a server project `separe` hands every command to it. This package is MIT and holds no server code: `typegen` reads the schema deployed on the server.

Reference: [CLI](https://github.com/separecms/separe/blob/main/docs/reference/cli.md).

## Links

- [Website](https://separe.dev) and [documentation](https://separe.dev/docs)
- [Source and issues](https://github.com/separecms/separe)
- [News and releases on X](https://x.com/separecms)

## License

[MIT](LICENSE) © 2026 Jan Horecny. The Separe server (`@separecms/server`) is under the AGPL-3.0; a website or plugin that uses this package can have any license ([License](https://github.com/separecms/separe/blob/main/docs/getting-started/license.md)).
