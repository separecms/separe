# Custom MCP servers

A named doorway into one project (module `mcp_servers`): an address of its own (`/mcp/<address>`), chosen document types, a few tools and its own tokens (`tsm_…`). For a chat on a website, support knowledge, or a partner's or writer's AI. The tools are in the toolset `admin` and need `mcp:manage`. Guide: [Custom MCP servers](../../../docs/guides/mcp-servers.md).

## When to propose one

- The AI should see a part of the project and nothing else: propose a server, not a project token. A read token reads every published type and every draft.
- An agent that works for the team in the whole project keeps `/mcp` with a role and a policy ([tokens-and-agents](tokens-and-agents.md)).

## Propose a server

1. `get_schema`: the types, and the fields a condition can use. `list_mcp_servers`: maybe one fits already.
2. Dry run, and show the user `preview`: `documents` of `of` for each type, the samples and the tools.

   ```json
   { "name": "upsert_mcp_server", "arguments": {
     "title": "Website assistant",
     "description": "Published posts and pages, for the chat on the website",
     "instructions": "Answer from this content only. Say so when nothing here answers the question.",
     "definition": { "types": { "post": { "filter": "defined(excerpt)" }, "page": {} }, "people": [] },
     "dryRun": true
   } }
   ```

3. The same call without `dryRun` waits for a person (`approval_required`). Follow it with `list_tasks`. The server's `url` is in the result once it is approved.
4. Tell the user to make its token: Settings › API › MCP servers. You cannot (`403 studio_only`), and you never ask for the secret.

## Rules

- **Name as little as possible.** A type you leave out does not exist there. Private documents need `private: true` on the type; private fields and form submissions need `privateFields: true`. Ask the user before you set either.
- **Start with `access: "read"`.** For a writer's AI use `access: "draft"`, `write: true` on the types it changes, and `approval: "writes"`. Name the types its references point at too, without `write`.
- **A condition** reads the document's own fields: no `->`, no sub-query, no `identity()`.
- **A server never gives more than its owner has.** The owner is the person you act for. A project token cannot make one (`403 person_required`).
- **The token goes to a backend**, never into a web page.
- **Something looks wrong with a server:** `upsert_mcp_server { id, enabled: false }` turns it off at once, without approval.

## State and errors

- `state: "stopped"`: the owner left or lost access. Somebody with the same access takes it over in the Studio, or approves your `upsert_mcp_server { id, takeOver: true }`; the person you act for becomes the owner. Its address and tokens keep working.
- `problems`: a type or a field in the definition is gone. Propose a fixed `definition`; `types` replaces the whole list.
- `422 invalid_mcp_server`: `details.field` names the place; follow the `hint`.
- `403 mcp_server_beyond_access`: the person you act for does not have what the server would give. A project admin sets it up.
