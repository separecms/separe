// TES-529: start as root, run as SEPARE_RUN_AS. Platforms such as Railway and Easypanel mount a volume at /data that
// belongs to root, which the image's unprivileged user (node, uid 1000) cannot write to. The Docker image therefore
// starts as root with SEPARE_RUN_AS=1000:1000, and src/cli.ts imports this module second (after .env is loaded, before
// any other server module): when the process is root, it gives the data directory to that user if it belongs to
// someone else, then switches the whole process to it (setgroups, setgid, setuid). Nothing else ever runs as root,
// `docker exec … separe-server …` as root included. Without SEPARE_RUN_AS, or when not root (`--user 1000:1000`, the
// Compose file), nothing happens. No shell, no gosu: Node's own process calls.
import { chmodSync, chownSync, lchownSync, lstatSync, mkdirSync, readdirSync, statSync, accessSync, constants } from 'node:fs'
import { join, resolve } from 'node:path'
import { env } from '../config.ts'

export interface RunAs { uid: number; gid: number }

/** `uid:gid` or `uid` (the group is the same number). Null when it is not that. */
export function parseRunAs(raw: string | undefined): RunAs | null {
  const m = /^(\d{1,10})(?::(\d{1,10}))?$/.exec((raw ?? '').trim())
  if (!m) return null
  const uid = Number(m[1]), gid = Number(m[2] ?? m[1])
  return uid > 0 && gid > 0 ? { uid, gid } : null
}

/** The system calls, injectable for tests (chown and setuid need root). */
export interface RunAsIo {
  getuid(): number
  stat(path: string): { uid: number; gid: number; isDirectory(): boolean }
  lstat(path: string): { uid: number; gid: number; isDirectory(): boolean; isSymbolicLink(): boolean }
  readdir(path: string): string[]
  mkdir(path: string): void
  chown(path: string, uid: number, gid: number): void
  lchown(path: string, uid: number, gid: number): void
  chmod(path: string, mode: number): void
  writable(path: string): boolean
  switchTo(user: RunAs): void
}

export const systemIo: RunAsIo = {
  getuid: () => process.getuid?.() ?? -1,
  stat: (p) => statSync(p),
  lstat: (p) => lstatSync(p),
  readdir: (p) => readdirSync(p),
  mkdir: (p) => { mkdirSync(p, { recursive: true, mode: 0o700 }) },
  chown: (p, u, g) => chownSync(p, u, g),
  lchown: (p, u, g) => lchownSync(p, u, g),
  chmod: (p, m) => chmodSync(p, m),
  writable: (p) => { try { accessSync(p, constants.W_OK); return true } catch { return false } },
  switchTo: ({ uid, gid }) => { process.setgroups!([gid]); process.setgid!(gid); process.setuid!(uid) },
}

export interface RunAsResult {
  /** Entries whose owner was changed (0: the data directory already belonged to the user). */
  fixed: number
  /** The process now runs as the user. */
  switched: boolean
  /** Something did not work, but the server can still start. */
  warning?: string
}

export class RunAsError extends Error {
  hint: string
  constructor(message: string, hint: string) { super(message); this.hint = hint }
}

/**
 * Give `dir` and everything in it to `user` (only entries that belong to someone else; symbolic links are changed
 * themselves and never followed). Returns the number of entries changed.
 */
export function giveTree(dir: string, user: RunAs, io: RunAsIo = systemIo): number {
  let n = 0
  const top = io.stat(dir)
  if (top.uid !== user.uid || top.gid !== user.gid) { io.chown(dir, user.uid, user.gid); n++ }
  const stack = top.isDirectory() ? io.readdir(dir).map((name) => join(dir, name)) : []
  while (stack.length) {
    const p = stack.pop()!
    const st = io.lstat(p)
    if (st.uid !== user.uid || st.gid !== user.gid) { io.lchown(p, user.uid, user.gid); n++ }
    if (st.isDirectory() && !st.isSymbolicLink()) for (const name of io.readdir(p)) stack.push(join(p, name))
  }
  return n
}

/**
 * Root only: make `dataDir` the user's when it belongs to someone else (a volume the platform mounted as root), then
 * switch to the user. A data directory that already belongs to the user is not walked, so a normal start costs one
 * stat. Throws RunAsError when the server could not write its data afterwards.
 */
export function runAsUser(dataDir: string, user: RunAs, io: RunAsIo = systemIo): RunAsResult {
  const result: RunAsResult = { fixed: 0, switched: false }
  const owner = (() => { try { return io.stat(dataDir).uid } catch { return null } })()
  try {
    if (owner === null) { io.mkdir(dataDir); io.chown(dataDir, user.uid, user.gid); result.fixed = 1 }
    else if (owner !== user.uid) { result.fixed = giveTree(dataDir, user, io); io.chmod(dataDir, 0o700) }
  } catch (e) {
    result.warning = `could not give ${dataDir} to ${user.uid}:${user.gid} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`
  }
  try { io.switchTo(user); result.switched = true } catch (e) {
    // No SETUID/SETGID capability (e.g. --cap-drop ALL without --user). Never fall back to running the server as root:
    // the image did not run as root before TES-529, and a root server is what this module exists to avoid.
    throw new RunAsError(`started as root, but cannot switch to ${user.uid}:${user.gid} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`,
      `Start the container as that user (docker run --user ${user.uid}:${user.gid}, or user: "${user.uid}:${user.gid}" in Compose), or keep the capabilities SETUID, SETGID and CHOWN`)
  }
  if (!io.writable(dataDir)) {
    throw new RunAsError(`${dataDir} is not writable by uid ${user.uid}${result.warning ? `: ${result.warning}` : ''}`,
      `Give the volume to ${user.uid}:${user.gid} (chown -R ${user.uid}:${user.gid} on the host or in the platform's shell), or mount a writable volume at ${dataDir}`)
  }
  return result
}

/** The data directory a non-root server cannot write to (`serve` checks it before it starts), or null. */
export function unwritableDataDir(dataDir: string, io: Pick<RunAsIo, 'stat' | 'writable'> = systemIo): string | null {
  try { io.stat(dataDir) } catch { return null } // created on start
  return io.writable(dataDir) ? null : dataDir
}

// ------------------------------------------------------------------------------------------------ on import (src/cli.ts)
if (systemIo.getuid() === 0 && env.isSet('SEPARE_RUN_AS')) {
  const user = parseRunAs(env.raw('SEPARE_RUN_AS'))
  const stop = (message: string, hint: string) => { console.error(`\n  Separe cannot start: ${message}\n  Fix: ${hint}\n`); process.exit(1) }
  if (!user) stop(`SEPARE_RUN_AS is "${env.raw('SEPARE_RUN_AS')}"`, 'Set it to uid:gid of an unprivileged user, such as 1000:1000, or unset it')
  else {
    const dataDir = resolve(env.str('SEPARE_DATA_DIR')!)
    try {
      const r = runAsUser(dataDir, user)
      if (r.fixed) console.error(`  ${dataDir} belonged to another user: gave ${r.fixed} entr${r.fixed === 1 ? 'y' : 'ies'} to ${user.uid}:${user.gid}`)
      if (r.warning) console.error(`  Warning: ${r.warning}`)
    } catch (e) {
      const err = e as RunAsError
      stop(err.message, err.hint ?? 'Check the owner of the data directory')
    }
  }
}
