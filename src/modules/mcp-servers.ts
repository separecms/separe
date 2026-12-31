import { registerMcpServers } from '../server/routes/mcp-servers.ts'
import { registerMcpServerTools } from '../mcp/tools/mcp-servers.ts'
import { mcpServers } from '../mcp-servers/access.ts'
import { defineModule } from './define.ts'

/** TES-1012: custom MCP servers of a project (src/mcp-servers/). */
export const mcpServersModule = defineModule({
  name: 'mcp_servers',
  adds: () => ({ tools: [registerMcpServerTools] }),
  routes: [registerMcpServers],
  stop: (app) => mcpServers(app).flush(),
})
