// Child processes for CLI-backed targets (rclone, git). Always execFile with an argument array:
// no shell, no string interpolation. stdin can carry data.
import { execFile } from 'node:child_process'
import { env, processEnvironment } from '../../config.ts'

export interface RunResult { code: number; stdout: Buffer; stderr: string }

export interface RunOptions { input?: string | Buffer; timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv; maxBuffer?: number }

/** Every invocation is recorded here when SEPARE_EXEC_LOG is set (tests assert on argv). */
export const execLog: { bin: string; args: string[] }[] = []

export function run(bin: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  if (env.isSet('SEPARE_EXEC_LOG')) execLog.push({ bin, args: [...args] })
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, {
      encoding: 'buffer', timeout: opts.timeoutMs ?? 300_000, maxBuffer: opts.maxBuffer ?? 512 * 1024 * 1024, cwd: opts.cwd,
      env: opts.env ?? processEnvironment(), windowsHide: true,
    }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null
      if (e && e.code === 'ENOENT') { reject(new Error(`${bin} is not installed or not on PATH`)); return }
      if (e && e.killed) { reject(new Error(`${bin} timed out`)); return }
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: stdout as Buffer, stderr: (stderr as Buffer).toString('utf8') })
    })
    if (opts.input !== undefined) child.stdin?.end(opts.input)
    else child.stdin?.end()
  })
}

/**
 * WS-S (TES-245): hide credentials embedded in URLs (`https://user:token@host/…` → `https://***@host/…`) in text
 * that can reach errors, logs or the Studio (git and rclone stderr echo remote URLs).
 */
export function redactCredentials(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, '$1***@')
}
