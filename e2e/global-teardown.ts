import { existsSync, readFileSync } from 'node:fs'
import { SERVERS_FILE } from './support/paths.ts'

export default async function globalTeardown() {
  if (!existsSync(SERVERS_FILE)) return
  const servers = JSON.parse(readFileSync(SERVERS_FILE, 'utf8')) as Record<string, { pid: number }>
  for (const s of Object.values(servers)) {
    try { process.kill(s.pid, 'SIGTERM') } catch { /* already gone */ }
  }
}
