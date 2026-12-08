// The server version, read from package.json at runtime: one source of truth for /healthz, MCP serverInfo and
// the CLI. scripts/release.mjs bumps package.json; nothing else needs editing.
import { readFileSync } from 'node:fs'

export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
