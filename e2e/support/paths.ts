import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ROOT = resolve(E2E_DIR, '..')
export const TMP = join(E2E_DIR, '.tmp')
export const SERVERS_FILE = join(TMP, 'servers.json')
export const AUTH_FILE = join(E2E_DIR, '.auth', 'admin.json')

export interface ServerInfo {
  url: string
  port: number
  dataDir: string
  setupToken: string | null
  projectId: string | null
  admin: { email: string; password: string } | null
  tokens: { agent: string; read: string; forms: string } | null
  /** 0.18: the seed's organizations (Acme Agency has its own administrator) */
  organizations: { demo: { id: string } | null; acme: { id: string; projectId: string; admin: { email: string; password: string } } | null } | null
  log: string
}
