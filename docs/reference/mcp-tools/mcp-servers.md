---
updated: 2026-12-31
---

# MCP: custom MCP servers

The two tools that manage the [custom MCP servers](../../guides/mcp-servers.md) of a project, and the tools such a server offers itself.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [Manage the servers](#manage-the-servers)
- [The tools of a server](#the-tools-of-a-server)
- [Protocol](#protocol)

## Manage the servers

These are tools of the project's own MCP server (`/mcp`), in the toolset `admin`. They are listed while the module `mcp_servers` is on.

| Tool | Permission | Purpose |
|---|---|---|
| `list_mcp_servers` | `mcp:manage` | The servers with their state, tokens and use, or one server. |
| `upsert_mcp_server` | `mcp:manage` | Make a server or change one. Waits for a person. |

- **`list_mcp_servers`** `{ id? }`: each server with its `definition`, `url`, `state` (`on`, `off` or `stopped`), `problems`, tokens, connected people and calls of the last 7 days. Never a secret. Policy group `admin`.
- **`upsert_mcp_server`** `{ id?, title, description?, instructions?, enabled?, definition, takeOver?, dryRun? }`: without `id` it makes a server, with `id` it changes one. What you leave out stays. Policy group `admin.tokens`.
  - It always waits for a person's approval ([Agent boundaries](../permissions.md#agent-boundaries)). Two calls run at once: a dry run, and `{ id, enabled: false }`, which turns a server off.
  - `dryRun: true` answers with `preview`: the documents each type shows (`documents` of `of`), a few titles and the tools.
  - `definition` is described in [The definition](../../guides/mcp-servers.md#the-definition).
  - The agent acts for a person, who becomes the owner. A project token gets `403 person_required`.
  - A server never gives more than its owner has (`403 mcp_server_beyond_access`).

```json
{ "name": "upsert_mcp_server", "arguments": {
  "title": "Website assistant",
  "description": "Published posts and pages, for the chat on the website",
  "definition": { "types": { "post": { "filter": "isAccessibleForFree != false" }, "page": {} } },
  "dryRun": true
} }
```

Making and deleting tokens, disconnecting people and deleting a server are Studio only (`403 studio_only`).

## The tools of a server

A client that connects to `/mcp/<address>` gets these tools and no others. The server's `access`, `media` and `tools` decide which of them it lists.

**Always**

- **`get_project_context`** `{}`: what the server is for, its types with document counts, the languages, its tools, and what waits for a person.

**Find and read**

- **`get_schema`** `{ type? }`: the types with their fields. With `type`: the value each field takes, the condition as `limit`, and the values a new document starts with as `startsWith`.
- **`query`** `{ query, params? }`: a [GROQ-lite](../groq-lite.md) query over the documents of the server.
- **`search_documents`** `{ q, types?, lang?, page?, pageSize? }`: documents by words, best match first. `pageSize` is 20, at most 100.
- **`get_document`** `{ id }`: one document. A server that shows drafts adds `status`: `draft`, `changed` or `published`.

**Look up files** (not with `media: "none"`)

- **`list_assets`** `{ q?, kind?, page?, pageSize? }`: images and files with their address, size, dimensions and alt text.

**Write drafts** (`access` `draft` or `publish`)

- **`create_document`** `{ type, attributes, dryRun? }`: a new draft. The values that the condition asks for are filled in.
- **`edit_document`** `{ id, set?, unset?, insert?, ifRevisionID?, dryRun? }`: changes the draft of a document.
- **`discard_draft`** `{ ids, dryRun? }`: throws away unpublished changes.
- **`validate_document`** `{ id }`: would it publish? Its errors and warnings.

**Publish** (`access` `publish`)

- **`publish`** `{ ids, dryRun? }`: several documents publish together or not at all.
- **`unpublish`** `{ ids, dryRun? }`: takes documents offline. Their content stays as drafts.

They differ from the project's tools of the same name:

- They take only the arguments above: no dataset, no perspective, no project.
- A document outside the server answers like one that does not exist.
- A write may point only at documents and files the server shows (`422 reference_not_visible`).

A token that only reads, and a person who may not write, get the reading tools. Any other name answers `unknown_tool`.

## Protocol

`POST /mcp/<address>` speaks the same [protocol revisions](connecting.md#protocol) as `/mcp`, with a few methods: `initialize`, `ping`, `server/discover`, `tools/list` and `tools/call`. Resources, prompts, tasks and subscriptions answer `-32601`.

The `instructions` of the server's answer to `initialize` are its title, its description, a line about what it shows and the instructions its maker wrote. The title is in `serverInfo.title`.

Toolsets and `?project=` have no meaning here.
