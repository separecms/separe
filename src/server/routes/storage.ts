// P (TES-013): which database and media storage this instance uses (instance admins; no secrets).
// MCP: get_instance_status { part: "storage" } (src/mcp/tools/instance-status.ts). Guide: docs/self-hosting/storage.md.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { storageStatus } from '../../store/backends.ts'

export function registerStorage(http: Http, app: App, h: Helpers) {
  http.get('/v1/instance/storage', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'no-store')
    return c.json(storageStatus(app))
  })
}
