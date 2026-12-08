// TES-551: what a registry tool may return to the agent runtime besides plain data: the data and a one-line summary
// for the step log and the Studio ("3 rows", "Edit post (2 fields)"). MCP clients get `data`.
export class ToolOutput {
  data: unknown
  summary: string
  constructor(data: unknown, summary: string) { this.data = data; this.summary = summary }
}
