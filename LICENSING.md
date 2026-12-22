# Licensing

Separe is dual-licensed.

- **The server and the Studio are open source under the GNU Affero General Public License, version 3 only** (`AGPL-3.0-only`, [LICENSE](LICENSE)).
- **The client side is under the MIT License**, so a website, a plugin or an integration can use any license.
- **A commercial license** is available from the author for anyone who cannot meet the terms of the AGPL.

Copyright (c) 2026 Jan Horecny. Plain-language answers to common questions: [License](docs/getting-started/license.md).

**On this page**

- [License map](#license-map)
- [What the AGPL asks of you](#what-the-agpl-asks-of-you)
- [Plugin exception](#plugin-exception)
- [Commercial license](#commercial-license)
- [Commercial directories](#commercial-directories)
- [File headers](#file-headers)
- [Contributions](#contributions)
- [Trademarks](#trademarks)
- [Third-party software](#third-party-software)

## License map

Everything in this repository is `AGPL-3.0-only` unless this map says otherwise.

**AGPL-3.0-only** ([LICENSE](LICENSE)), published as the npm package `@separecms/server` and as the Docker image:

- `src/`: the server, the MCP server, the migrations and the full CLI `separe-server`. It holds the engine: the GROQ query engine, schema validation, the type generator and permalinks. Nothing in `src/` is under the MIT License.
- `admin/`: the Studio.
- `plugins/`: the first-party plugins, except the files and folders listed under MIT below.
- `skills/`: the server skills (`metadata.audience: server`).
- `docs/`, `brand/`, `scripts/`, `deploy/`, `bench/`, `test/`, `e2e/`, `Dockerfile`, `docker-compose.yml` and the top-level files.

**MIT**, each part with its own `LICENSE` file:

- `sdk/`: the client SDK, including the plugin API typings `sdk/schema.d.ts`, `sdk/studio.d.ts` and `sdk/studio-env.d.ts`, and the client CLI `separe` in `sdk/cli/`. The npm package `@separecms/server` ships its own compiled copy of `sdk/cli/`; `sdk/LICENSE` travels with it, so those modules stay MIT inside the AGPL package.
- `packages/separe/`: the npm package `separe` (the SDK and the client CLI). Everything inside the published package is MIT, and it holds no code from `src/`.
- `packages/create-separe/`: the npm package `create-separe`.
- `skills/`: the client skills (`metadata.audience: client`, `license: MIT` in their front matter). They are mirrored to `separecms/separe-skills`.
- `examples/next-site/`: the Next.js example. Copy it into your own website.
- `examples/plugins/color-palette/`, `examples/plugins/automation-step-example/` and `examples/plugins/blocks-kit/`: three example plugins. Copy them to start your own plugin. `blocks-kit` also shows the website part of a plugin: its React components (`next.js`) and styles, which websites import, are MIT like the rest of the folder. The fourth example, `examples/plugins/reading-time/` (the plugin tutorial), stays `AGPL-3.0-only`.
- The Next.js helpers of the SEO and Menus plugins, `plugins/seo/next.js` and `plugins/menus/next.js` with their `.d.ts` files (`separe/next/seo`, `separe/next/menus`). They carry the line `SPDX-License-Identifier: MIT` ([File headers](#file-headers)).
- Code samples in the documentation. Copy them into your own code.

The logo and the name are not licensed by either license ([Trademarks](#trademarks)). Fonts keep their own license (SIL Open Font License; the `OFL-*.txt` files next to them).

## What the AGPL asks of you

This is a summary. The [license text](LICENSE) is what counts.

- **You may use Separe for any purpose**, also commercially and for clients, at no cost.
- **Running an unmodified Separe asks nothing more of you.** That includes hosting it for clients.
- **If you change Separe and let other people use your version over a network**, you must offer those users the source code of your version under the AGPL (section 13). A link in the Studio or on your website is enough.
- **If you distribute Separe**, changed or not, you pass on the same license and the source code.
- **Your content stays yours.** The license covers the software. It does not cover the documents, media and schemas you keep in Separe, or what the API returns.
- **Your website stays yours.** A website that reads content over the HTTP API with the MIT `separe` client is a separate program. The AGPL does not reach it.
- **The engine inside your program is different.** Every import from `@separecms/server` runs the AGPL engine in your own process. A program that does this is covered by the AGPL together with the engine, unless you hold a [commercial license](#commercial-license). Reading content over HTTP avoids the question.

## Plugin exception

Plugins run inside the server and the Studio. Without an exception, a plugin loaded into an AGPL program could be seen as part of one combined work under the AGPL. The author does not want that for plugins that only use the public plugin API. So the following additional permission applies.

**Separe Plugin Exception, version 1.0.** Additional permission under section 7 of the GNU Affero General Public License, version 3:

> A "Plugin" is a work that
>
> 1. interacts with Separe only through the Plugin Interface, and
> 2. contains no code of Separe other than code that the [license map](#license-map) puts under the MIT License, and
> 3. is not a modified version of any part of Separe that is under the AGPL.
>
> The "Plugin Interface" is the documented plugin API of Separe: the plugin manifest, the modules `separe/schema` and `separe/studio` of the `separe` package, the Studio module `@separecms/studio` that the Studio provides to plugins through its import map, and the hooks, routes, tools and extension points described in `docs/reference/plugin-api.md`.
>
> The copyright holder of Separe gives you permission to load a Plugin into Separe, to link or combine a Plugin with Separe, and to convey the result, without the Plugin itself being governed by the terms of the AGPL. You may license a Plugin under terms of your choice, including proprietary terms. Section 13 of the AGPL does not require you to offer the source code of a Plugin.
>
> Separe itself, and every modified version of it, stays under the AGPL. This permission does not cover changes to Separe, even when a Plugin needs them.
>
> If you modify Separe, you may extend this exception to your version, but you are not obliged to do so. If you do not wish to do so, delete this exception statement from your version.

In practice:

- **A plugin you write against the plugin API can be closed source**, and you can sell it.
- **A plugin that copies code from the server, the Studio or a first-party AGPL plugin is under the AGPL.** Start from the MIT example plugins or the documentation instead.
- **The first-party plugins stay under the AGPL.** The exception is about your plugins, not about ours.

## Commercial license

The author sells a commercial license for cases where the AGPL does not fit. You need one when you want to:

- offer a changed Separe as a hosted service without publishing your changes;
- embed Separe, or parts of its server or Studio, in a product that is not under the AGPL;
- distribute Separe to customers under other terms than the AGPL;
- work under a company policy that does not allow AGPL software.

A commercial license replaces the AGPL for the licensee. Its terms (scope, price, support) are agreed in writing with the author. Nothing in this file is an offer or a grant of a commercial license.

Ask for one through the contact page:

```text
https://separe.dev/contact
```

## Commercial directories

Separe may later ship features that are not open source. The rule is fixed now, so that the boundary is clear from the first such file.

- Such code will live only in a top-level directory named `ee/`, with its own `ee/LICENSE` (a commercial license).
- Nothing outside `ee/` may depend on code inside `ee/`. Separe without the `ee/` directory must build, pass its tests and run.
- The npm packages and the Docker image built from the AGPL and MIT parts never contain `ee/` code.

There is no `ee/` directory today. Every feature in this repository is under the AGPL or the MIT License.

## File headers

Source files carry no license header by default. The [license map](#license-map) decides, by directory.

One case needs a header. The MIT `separe` package ships four files that live in an AGPL directory: the Next.js helpers of the SEO and Menus plugins (`plugins/seo/next.js`, `plugins/menus/next.js` and their `.d.ts` files). They run in a website and call the plugin's HTTP routes. Each of these files starts with:

```js
// SPDX-License-Identifier: MIT
```

- **A file with this line is under the MIT License**, wherever it lives.
- **No file in `src/` carries it.** The engine is under the AGPL. Up to 0.61 the `separe` package shipped about a hundred modules of `src/` under the MIT License (the GROQ engine, schema validation, the type generator); since then they are under the AGPL only. Versions already published keep the license they were published with.
- **The list is closed.** `scripts/pack.mjs` and `test/packages.test.ts` fail when the `separe` package holds any module of `src/`, any plugin file other than these four, or one of the four without the line. Importing a server module from the client CLI therefore never puts it under the MIT License by accident.
- **The helpers import nothing from their plugin.** A helper that needs plugin code gets its own copy written for it, or calls an HTTP route.
- **Never add the line to another file of `src/` or `plugins/`.** Code that a website needs belongs in `sdk/`. Ask the maintainer first.
- New files elsewhere may carry `// SPDX-License-Identifier: AGPL-3.0-only`. It is optional, and existing files are not rewritten.

## Contributions

Every contribution needs a signed [Contributor License Agreement](CLA.md). It lets the author keep offering Separe under the AGPL, the MIT License and commercial licenses. How to sign: [CONTRIBUTING.md](CONTRIBUTING.md#contributor-license-agreement).

## Trademarks

The name "Separe" and the Separe logo are trademarks of the author. Neither the AGPL nor the MIT License gives a right to use them. A fork must use another name and logo. The policy: [TRADEMARKS.md](TRADEMARKS.md).

## Third-party software

Separe depends on other open source packages. Each keeps its own license; the lockfiles (`package-lock.json`, `admin/package-lock.json`, `plugins/seo/package-lock.json`) name them. Code adapted from other projects says so in a comment at the top of its file. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists that code with its licenses.
