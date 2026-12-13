---
updated: 2026-12-08
---

# License

Separe is open source. The server and the Studio are under the GNU Affero General Public License, version 3 (AGPL). The client that websites and plugins install is under the MIT License. A commercial license is available for cases where the AGPL does not fit.

This page explains what that means for you in plain words. The binding texts are the [AGPL](https://github.com/separecms/separe/blob/main/LICENSE) and [LICENSING.md](../../LICENSING.md).

**On this page**

- [Which part has which license](#which-part-has-which-license)
- [Can I build a commercial website with Separe?](#can-i-build-a-commercial-website-with-separe)
- [Can I host Separe for clients?](#can-i-host-separe-for-clients)
- [What counts as a change I must publish?](#what-counts-as-a-change-i-must-publish)
- [Can I write a closed-source plugin?](#can-i-write-a-closed-source-plugin)
- [What about my content?](#what-about-my-content)
- [When do I need a commercial license?](#when-do-i-need-a-commercial-license)
- [Can I fork Separe?](#can-i-fork-separe)
- [Can I contribute?](#can-i-contribute)

## Which part has which license

**AGPL-3.0-only:** what runs on the server.

- The npm package `@separecms/server` and the Docker image: the API, the Studio, the MCP server and the first-party plugins.
- The engine inside it: the GROQ query engine, schema validation, and the type generator.

**MIT:** what you install in, or copy into, your own code.

- The npm package `separe`: the SDK, the Next.js helpers, the client CLI and the plugin API typings (`separe/schema`, `separe/studio`). It contains no server code.
- The npm package `create-separe`.
- The client skills (`npx separe agents skills`).
- The Next.js example in `examples/next-site`.
- Three of the example plugins in `examples/plugins/`: `color-palette`, `automation-step-example` and `blocks-kit` (with the React components a website imports).
- The code samples in this documentation.

The full map by directory is in [LICENSING.md](../../LICENSING.md#license-map).

## Can I build a commercial website with Separe?

Yes. There is nothing to pay and nothing to publish.

- Your website talks to Separe over the HTTP API. It is a separate program, and the AGPL does not reach it.
- The `separe` package your website installs is MIT. Your website can have any license, also a closed one.
- This holds for client projects, online shops, apps and internal tools alike.
- Using `@separecms/server` as a tool during development (`typegen`, `migration import-acf`) does not put your website under the AGPL.

## Can I host Separe for clients?

Yes.

- **Unchanged Separe:** host it for as many clients as you like and charge for it. The AGPL asks nothing more of you.
- **Changed Separe:** you may host that too. The AGPL then asks you to offer the source code of your version to the people who use it over the network, under the AGPL. A link in the Studio or on your website is enough.
- **Changed Separe, changes kept private:** this needs a [commercial license](#when-do-i-need-a-commercial-license).

## What counts as a change I must publish?

Changes to Separe's own code: the server, the Studio and the first-party plugins.

These are not changes to Separe, and you keep them private if you like:

- your configuration, environment variables and `separe.config.ts`;
- your schemas, content and media;
- your website and its code;
- your own plugins, when they follow the [plugin rule](#can-i-write-a-closed-source-plugin);
- deployment files such as your `docker-compose.yml` or proxy configuration.

## Can I write a closed-source plugin?

Yes, when the plugin uses only the plugin API.

Plugins run inside the server and the Studio, which are AGPL. On its own, the AGPL could be read to cover a plugin loaded that way. So Separe's license has an explicit [plugin exception](../../LICENSING.md#plugin-exception). It lets you license a plugin as you choose, also as closed source and for sale, when all three points hold:

1. The plugin talks to Separe only through the documented [plugin API](../reference/plugin-api.md): the manifest, `separe/schema`, `separe/studio`, the Studio module `@separecms/studio`, and the documented hooks, routes, tools and extension points.
2. The plugin contains no Separe code except MIT parts, such as the `separe` package or the example plugins.
3. The plugin is not a changed copy of AGPL code, such as a first-party plugin or a Studio component.

A plugin that copies code from the server, the Studio or a first-party AGPL plugin is under the AGPL. Start from the [example plugins](../extending/plugins.md) or the documentation instead.

The exception covers your plugin only. If the plugin needs a change in Separe itself, that change is under the AGPL.

## What about my content?

Your content is yours. The license covers the software, not what you keep in it.

- Documents, media, schemas, settings and backups belong to you.
- What the API returns to your website is your content, under whatever terms you choose.
- Content that an AI agent writes through Separe is yours in the same way.

## When do I need a commercial license?

When you cannot or do not want to meet the AGPL. Typical cases:

- You run a changed Separe as a hosted service and want to keep your changes private.
- You build Separe's server or Studio into a product that is not under the AGPL.
- You ship Separe to customers under other terms than the AGPL.
- Your company's policy does not allow AGPL software.

A commercial license comes from the author and replaces the AGPL for you. Ask through the contact page:

```text
https://separe.dev/contact
```

## Can I fork Separe?

Yes, under the AGPL: your fork stays open source under the same license.

The name "Separe" and the logo are trademarks and do not come with the code. A fork needs its own name and logo; it may say that it is based on Separe. You may always say that your website or plugin uses or works with Separe. The rules are in [TRADEMARKS.md](../../TRADEMARKS.md).

## Can I contribute?

Yes. Before a pull request is merged, you agree once to the [Contributor License Agreement](../../CLA.md). You keep the copyright in your work. The agreement lets the author publish it under the AGPL, the MIT License and commercial licenses, which is what keeps this licensing model possible. How to sign: [CONTRIBUTING.md](../../CONTRIBUTING.md#contributor-license-agreement).
