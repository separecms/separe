import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { ROOT, SERVERS_FILE, TMP } from './support/paths.ts'
import { mergeRun } from '../scripts/e2e-map.mjs'
import { join } from 'node:path'

export default async function globalTeardown() {
  if (existsSync(SERVERS_FILE)) {
    const servers = JSON.parse(readFileSync(SERVERS_FILE, 'utf8')) as Record<string, { pid: number }>
    for (const s of Object.values(servers)) {
      try { process.kill(s.pid, 'SIGTERM') } catch { /* already gone */ }
    }
  }
  // The usage map of the gates' e2e planner (scripts/e2e-map.mjs): what each spec of this run used.
  try {
    let commit: string | null = null
    try { commit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() } catch { /* not a checkout */ }
    mergeRun({ usageDir: join(TMP, 'usage'), root: ROOT, commit })
  } catch { /* the map is a cache: never fail the run for it */ }
}
