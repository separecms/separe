// TES-1012: custom MCP servers over MCP: list them, and make or change one. Tokens are made by people in the Studio.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, objectArg, str } from './_api.ts'

export function registerMcpServerTools(): void {
  registerToolProvider((tc): Tool[] => {
    const P = (pid: string) => `/v1/projects/${pid}/mcp-servers`
    return [
      apiTool(tc, {
        name: 'list_mcp_servers', toolset: 'admin', module: 'mcp_servers', title: 'List the MCP servers', group: 'admin', perm: 'mcp:manage', ann: 'read',
        description: 'The custom MCP servers of the project: smaller MCP servers with an address of their own, chosen content and chosen tools. Each with its definition, state, tokens (never a secret), connected people and calls of the last 7 days. id: one server.',
        props: { id: str('One server (mcs_…)') },
        call: (a, pid) => ({ method: 'GET', path: a.id ? `${P(pid)}/${enc(a.id)}` : P(pid) }),
      }),
      apiTool(tc, {
        name: 'upsert_mcp_server', toolset: 'admin', module: 'mcp_servers', title: 'Make or change an MCP server', group: 'admin.tokens', perm: 'mcp:manage', ann: 'update',
        covers: ['POST /v1/projects/:pid/mcp-servers', 'PATCH /v1/projects/:pid/mcp-servers/:id', 'POST /v1/projects/:pid/mcp-servers/preview'],
        description: 'Make a custom MCP server (without id) or change one (with id; what you leave out stays). Waits for a person; dryRun: true shows first what it would show: documents per type, samples and tools. ' +
          'definition: { access: "read" (default) | "draft" | "publish", types: { "<type>": { write?, filter?: "status == \\"active\\"" (a condition on the document\'s own fields), private?: true for its private documents } } (a type that is not named does not exist there), ' +
          'perspective: "published" (default) | "drafts", dataset, locales: languages it may write, privateFields, media: "used" (default: files its documents use) | "library" | "none", tools: names (default: all its access allows), approval: "none" | "publish" | "writes" (what waits for a person), perMinute, people: "members" or user ids who may connect with their account }. ' +
          'It never gives more than its owner has. A person makes its tokens in Settings › API › MCP servers.',
        props: { id: str('The server to change (mcs_…)'), title: str('What it is for, such as "Website assistant"'), description: str('When to use it; the AI that connects reads it'), instructions: str('How the AI that connects should work with the content'),
          enabled: bool('false turns it off at once'), definition: objectArg('What it shows and does'), takeOver: bool('Become its owner (a server whose owner left)'), dryRun: bool('Check it and show what it would show, without saving') },
        call: ({ id, ...b }, pid) => ({ method: id ? 'PATCH' : 'POST', path: id ? `${P(pid)}/${enc(id)}` : P(pid), body: b }),
      }),
    ]
  })
}
