---
updated: 2026-12-31
---

# Custom MCP servers

Give an AI a part of your content and nothing else. A custom MCP server is a named doorway into one project: it has an address of its own, the documents you chose, a few tools and its own tokens.

In the Studio: [Give an AI a part of your content](../manual/mcp-servers.md).

It is an optional module, off by default. To connect an agent that works in the whole project, read [Connect an agent](../getting-started/connect-an-agent.md) instead.

**On this page**

- [What it is for](#what-it-is-for)
- [Make a server](#make-a-server)
- [Connect a client](#connect-a-client)
- [Choose the content](#choose-the-content)
- [Conditions](#conditions)
- [Choose the tools](#choose-the-tools)
- [Writing and approvals](#writing-and-approvals)
- [Tokens](#tokens)
- [People who connect with their account](#people-who-connect-with-their-account)
- [Who may do what](#who-may-do-what)
- [When the owner leaves](#when-the-owner-leaves)
- [Turn it off, change it, delete it](#turn-it-off-change-it-delete-it)
- [What it did](#what-it-did)
- [Security](#security)
- [The definition](#the-definition)
- [Errors](#errors)

## What it is for

- **A chat on your website.** It answers from published posts and pages. Drafts, the internal handbook and form submissions do not exist for it.
- **Support knowledge.** The chat in your app reads the help articles marked for customers. Articles for the support team stay hidden, whatever a customer asks.
- **A partner's or a writer's AI.** A partner reads your press releases. A freelance writer's AI writes drafts of blog posts, and an editor approves each change.

The project's own MCP server (`/mcp`) keeps working next to them. It shows an agent everything its role may read. A custom server shows what you named.

## Make a server

You need the permission `mcp:manage`: project owners and admins have it.

1. An instance admin turns on **MCP servers** in **Server admin › Modules & plugins**. An organization or a project can turn it off for itself. In the demo it is on.
2. In the project, open **Settings › API › MCP servers** and make a server.
3. Say what it is for. The AI that connects reads the title, the description and the instructions.
4. Choose the document types, and what the AI may do with them.
5. Look at the preview: how many documents of each type it shows, a few titles, and its tools.
6. Save. The server has its address now, such as `https://cms.example.com/mcp/website-assistant-8f3k2p`.
7. Make a [token](#tokens), or let people [connect with their account](#people-who-connect-with-their-account).

The address comes from the title and never changes, also when you change the title.

The demo has two servers in the Demo site: **Website assistant** and **Draft writer** ([What the demo shows](../getting-started/demo/what-the-demo-shows.md#agents-and-ai)).

### Over MCP

An agent proposes a server, and a person approves it. Start with a dry run. It saves nothing and shows the documents and tools the server would have:

```json
{ "name": "upsert_mcp_server", "arguments": {
  "title": "Partner news",
  "description": "Press releases for our partner's assistant",
  "definition": { "types": { "pressRelease": {} } },
  "dryRun": true
} }
```

The same call without `dryRun` waits in the Inbox under **All tasks**. The agent has to act for a person, who becomes the owner: use a personal agent token or an OAuth connection. A project token belongs to nobody (`403 person_required`).

Agents never make tokens. A person does that in the Studio.

The tools are in the `admin` toolset ([MCP tools: custom MCP servers](../reference/mcp-tools/mcp-servers.md)).

### Over HTTP

In a Studio session (`cookies.txt` and `$CSRF`, [Auth and sessions](../reference/http-api/accounts.md#auth-and-sessions)):

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/mcp-servers" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'content-type: application/json' \
  -d '{
    "title": "Partner news",
    "description": "Press releases for our partner'\''s assistant",
    "definition": { "types": { "pressRelease": {} } }
  }'
```

The answer has the server with its `id` and `url`. Then make a token for it:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/mcp-servers/$SERVER_ID/tokens" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'content-type: application/json' \
  -d '{ "label": "Partner assistant", "expiresInDays": 90 }'
```

`secret` is shown once. Every route is in [HTTP API: MCP servers](../reference/http-api/projects.md#mcp-servers).

## Connect a client

Use the address of the server, not `/mcp`. The examples use the demo's **Website assistant**: `separe demo` prints its address and its token under **MCP server**.

### Claude Code

With a token of the server:

```bash
claude mcp add --transport http website-assistant "$SERVER_URL" \
  --header "Authorization: Bearer $SERVER_TOKEN"
```

With your own account, leave the header out. The client opens the sign-in in the browser:

```bash
claude mcp add --transport http draft-writer "$SERVER_URL"
```

### Cursor

Add the server to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "website-assistant": {
      "url": "https://cms.example.com/mcp/website-assistant-8f3k2p",
      "headers": { "Authorization": "Bearer tsm_…" }
    }
  }
}
```

Without `headers`, Cursor signs you in with your account. Keep a file with a token out of the repository.

### A backend

The chat on a website calls the server from its backend. The browser never gets the token.

Ask a question by hand first:

```bash
curl -X POST "$SERVER_URL" \
  -H "Authorization: Bearer $SERVER_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "search_documents", "arguments": { "q": "agent", "pageSize": 3 } } }'
```

In code, one function is enough. There are no sessions and no handshake to keep:

```ts
// Server code only: SEPARE_MCP_TOKEN must not reach the browser.
export async function callTool(name: string, args: Record<string, unknown>) {
  const res = await fetch(process.env.SEPARE_MCP_URL!, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SEPARE_MCP_TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const { result, error } = await res.json()
  if (error) throw new Error(error.message)
  return result.structuredContent
}
```

Give your model the tools that `tools/list` returns, and run each call it makes through this function. An SDK that speaks MCP over Streamable HTTP does both with the same address and header.

A tool that refuses a call answers with `error` in its `structuredContent`, with a `code` and a `hint` the model can act on.

## Choose the content

A type you do not name does not exist for the server. It is in no list, no search, no count and no answer to a query. That holds in a public dataset too.

For each type you decide:

- **Every document, or the ones that fit a condition** ([Conditions](#conditions)).
- **Private documents too.** They stay hidden until you say so. This covers documents of a [private type](access-control/private-content.md#private-types) and single [private documents](access-control/private-content.md#private-documents).
- **Reading, or changing as well** ([Writing and approvals](#writing-and-approvals)).

For the whole server you decide:

- **The dataset.** One server shows one dataset.
- **Published or drafts.** A server that reads shows published content unless you choose drafts. A server that writes always shows drafts.
- **Private fields and form submissions.** They are personal data, and off by default. A form in the list needs this switch.
- **Files.** The files that the shown documents use (the default), the whole media library, or none. Private files are never shown.

Published content has the values a visitor of your website gets: the ids of people are left out, unless the server shows private fields.

## Conditions

A condition decides which documents of a type exist for the server. It looks at the document's own fields:

```groq
status == "active"
audience == "customers"
isAccessibleForFree != false
_lang == "en"
"blog" in _sites
defined(excerpt) && publishedAt > "2026-01-01"
```

- **The language** is that of a [write scope's filter](../reference/permissions.md#the-filter), without `identity()`. References to other documents (`->`) and sub-queries are not possible, so nobody changes what is visible by editing another document.
- **A change applies at once.** A document that stops fitting is gone from the next answer.
- **Private fields** cannot be in a condition unless the server shows private fields. Which documents appear would tell the hidden value.
- **A field that is gone.** When somebody deletes or renames the field, the server lists the problem in `problems`, and the Studio shows it. Fix the condition.

The preview says how many documents fit: `documents` of `of`.

## Choose the tools

A server has its own small set of tools. By default it offers all that its access allows:

- **Always:** `get_project_context`. The AI learns there what the server is for.
- **Read:** `get_schema`, `query`, `search_documents`, `get_document`.
- **Files, unless files are off:** `list_assets`.
- **Write drafts:** `create_document`, `edit_document`, `discard_draft`, `validate_document`.
- **Publish:** `publish`, `unpublish`.

Name fewer in `tools` when the AI needs less. A simple chat does well with `search_documents` and `get_document`.

Nothing else of the project is there. A server has no `call_api`, no settings, no history, no comments, no resources and no prompts. The tools of plugins (SEO, Menus and your own) are not offered either: they are on the project's own `/mcp`.

## Writing and approvals

`access` says how far the server goes:

- **`read`**: nothing changes.
- **`draft`**: it creates and changes drafts of the types with `write: true`. A person publishes.
- **`publish`**: it also publishes and takes documents offline.

`approval` says what waits for a person in the Inbox under **All tasks**:

- **`none`**: nothing waits.
- **`publish`**: publishing and taking offline wait.
- **`writes`**: every change waits.

A call that waits answers `status: "approval_required"`. It runs once a person approves it, with the limits the server has at that moment. A dry run never waits.

Rules for writes:

- Validation, reviews, history and webhooks work as for every other write.
- A changed document stays inside the condition. The AI cannot change a field that the condition reads (`field_not_writable`).
- A new document starts with the values the condition asks for. With `status == "active"` it starts as active.
- A reference can point only at a document or file the server shows (`reference_not_visible`). When posts need an author, name the type `author` too, without `write`.
- `locales` limits the languages it may write. It hides nothing.

The demo's **Draft writer** is such a server. It reads posts, authors, categories and topics, and writes posts only:

```json
{
  "access": "draft",
  "types": { "post": { "write": true }, "author": {}, "category": {}, "topic": {} },
  "media": "library",
  "approval": "writes"
}
```

## Tokens

A token of a server starts with `tsm_`. It opens that one server. The project's `/mcp`, the HTTP API and every other server refuse it. The other way round, no project token, personal agent token or Studio session opens a custom server.

To make one, open the server in **Settings › API › MCP servers** and add a token. You choose:

- **A name** that says where it is used, such as *Website chat*.
- **What it may do.** `read` never writes, also when the server does. `server` does all that the server allows, now and after you change the server. It is made by a project admin, who confirms it with a password or a two-factor code.
- **How long it works:** 1 to 365 days, 90 unless you say otherwise. There is no token without an end.
- **From where it works:** optionally a list of IP addresses and ranges. Use it when your backend has a fixed address.

The secret is shown once. Make one token for each place that connects, so you can delete one without breaking the others.

To replace a token, make a new one, put it into your backend, and delete the old one. A deleted token stops at once.

Each token has its own request limit, `perMinute` of the server (60 by default). Over it, the answer is `429`.

## People who connect with their account

A person can connect a client with only the address. The client opens the Studio's consent screen, which says what the server shows and changes.

`people` says who may:

- **`"members"`** (the default): every member who reads the project.
- **A list of user ids:** only these members.
- **An empty list:** nobody. The server takes tokens only.

The AI then acts for that person, inside both limits: the server's and the person's own. A viewer who connects to a server that writes only reads.

The connection ends at once when you take the person off the list, when they leave the project, or when you disconnect them on the server's page. An organization that turned off [personal agent access](organizations.md#connections) allows no such connections.

## Who may do what

- **Make and change servers, and make tokens that read:** `mcp:manage`. Owners and admins have it, developers do not. Grant it with a [custom role](access-control/members.md#custom-roles).
- **Make a token that can write:** a project admin.
- **Nobody gives away more than they have.** Whoever saves the content of a server, turns it on or makes a token must be able to read and change all of it themselves (`403 mcp_server_beyond_access`).
- **Turning a server off and changing its texts** need only `mcp:manage`.
- **Agents** list servers, propose one or a change (a person approves), and turn one off at once. Tokens, connections and deleting a server are a person's ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## When the owner leaves

A server belongs to the person who made it. It shows what the server names **and** what its owner may read today. The same holds for the person who made a token.

- **The owner gets a smaller role:** the server shows and changes less, at once.
- **The owner leaves the project, or their account is disabled or deleted:** the server stops. Its list entry says `state: "stopped"`, and its tokens answer `401`.

To bring it back, somebody who manages servers and has access to all of its content takes it over in the Studio, or over HTTP:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/mcp-servers/$SERVER_ID" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'content-type: application/json' \
  -d '{ "takeOver": true }'
```

The address and the tokens keep working. Nothing changes for the clients.

A token also stops when the person who made it leaves, while the server is still on. Take the server over, also when you own it already: you then answer for the tokens of everybody who left.

## Turn it off, change it, delete it

- **Turn off** a server to stop it for a while. Its address answers `404`. Its tokens and connections are kept and work again when it is on.
- **Change** it any time. The change applies to the next call of every client. Clients that keep a list of tools reload it when they connect again.
- **Two people editing:** send the `revision` you read. The second save gets `409 mcp_server_changed` instead of overwriting the first.
- **Delete** it, and its tokens and connections are gone with it. The address does not come back.

While the module is off, every custom server answers `404`. The servers and their tokens are kept.

## What it did

- **The server's page** has its calls and errors of the last 7 days, and when each token and connection was last used.
- **The [activity log](activity.md)** has every server and token that was made, changed or deleted, and every write of a server.
- **The history of a document** names the server and the token, such as *Draft writer · Writer laptop*.
- **[Analytics](../self-hosting/analytics.md)** counts the requests with the other MCP traffic.

## Security

**The wall.** The limits are checked where the server reads content, not in the tools. A hidden document is missing from queries, references, counts, search and errors alike. An answer about it is the same as about a document that never existed. A type that is not named, a condition that cannot be read and a server without an owner all show nothing.

**Its limits.** Know these before you open a server to the outside:

- **An id can stay visible.** When a shown document refers to a hidden one, the reference still holds its id (`_ref`). The hidden document's title and content stay hidden. Do not put secrets into document ids.
- **A taken slug is refused as taken.** A server that writes can learn that some hidden document has a slug or another unique value. It does not learn which.
- **Files on public addresses are public.** `list_assets` hides files from the server. A public file still opens for anybody who has its address. Make a file [private](images-and-media/private-files.md) when that matters.
- **A token in a web page is readable by every visitor.** Call the server from your backend. A browser on another website is refused (`403 cors`) unless you add its origin with **Allow credentials** under [CORS origins](access-control/tokens.md#cors).
- **What the AI says is not checked.** The server decides what the AI can read, not how it answers. Text in your content can influence it, so let writes wait for a person when the AI also reads text from strangers.
- **Everybody with the token sees the same.** A token acts for nobody, so it does not know which visitor asks. Do not show one customer's data through a server that all customers use.

[Restricted documents](access-control/document-sharing.md) stay hidden from tokens, also when their owner opens them. A person who connects with their account sees the ones that they and the owner may both open.

Good habits:

- Name as few types as the job needs, and look at the preview after each change.
- Give the token to one place, with an address list when you can.
- Start with `read`. Add `draft` with `approval: "writes"` before you let anything publish.

## The definition

`definition` says what a server shows and does. Leave out what you do not need. In a change, what you leave out stays, and `types` replaces the whole list.

```json
{
  "access": "read",
  "dataset": "production",
  "perspective": "published",
  "types": {
    "post": { "filter": "isAccessibleForFree != false" },
    "page": {},
    "guide": {}
  },
  "media": "used",
  "people": []
}
```

- **`access`**: `read` (default), `draft` or `publish`.
- **`dataset`**: the project's default dataset when you leave it out.
- **`perspective`**: `published` (default) or `drafts`. A server that writes always has `drafts`.
- **`types`**: the document types by name, at least one. Each takes:
  - `filter`: a [condition](#conditions), at most 1,000 characters;
  - `private`: `true` shows its private documents too;
  - `write`: `true` lets the server change its documents. It needs `access` `draft` or `publish`.
- **`privateFields`**: `true` shows private fields and form submissions.
- **`media`**: `used` (default), `library` or `none`.
- **`tools`**: the names of the tools to offer. Left out or `null`: every tool the access allows.
- **`approval`**: `none` (default), `publish` or `writes`.
- **`locales`**: the languages it may write. Left out or `null`: every language.
- **`perMinute`**: requests per minute for each token and connection, 1 to 600. The default is 60.
- **`people`**: `"members"` (default) or a list of user ids, at most 100.

How many servers and tokens a project can have: [Known limits](../self-hosting/known-limits.md#custom-mcp-servers).

## Errors

- **`invalid_mcp_server`**: the definition does not fit. `details.field` names the place, such as `types.post.filter`, and the `hint` lists what is possible.
- **`mcp_server_not_found`**: nothing answers at this address. The server is off or deleted, the module is off, or the address is mistyped.
- **`invalid_token`**: the token belongs to another server, has expired or was deleted, or the server is stopped. The message says which.
- **`ip_not_allowed`**: the token has an address list, and the call came from somewhere else.
- **`reference_not_visible`**: a write points at something the server does not show.

Every code: [Error codes: agents, AI and MCP](../reference/http-api/error-codes/ai-and-mcp.md#custom-mcp-servers).
