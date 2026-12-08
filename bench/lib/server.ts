// Start a Separe server as a child process on a copy of a generated data dir and sample its resources with `ps`
// (works for any server version, so a baseline checkout can be measured the same way).
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { cpSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export interface ServerHandle { url: string; pid: number; child: ChildProcess; startupMs: number; dir: string; stop(): Promise<void>; log: string[] }

export interface ProcSample { rssMb: number; cpuSec: number }

/** RSS (MB) and cumulative CPU seconds of a process (macOS + Linux `ps`). */
export function sample(pid: number): ProcSample {
  const out = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  const [rss, time] = out.split(/\s+/)
  // time: [[dd-]hh:]mm:ss[.cc]
  let cpu = 0
  const [dPart, rest] = time.includes('-') ? time.split('-') : ['0', time]
  const parts = rest.split(':').map(Number)
  for (const p of parts) cpu = cpu * 60 + p
  cpu += Number(dPart) * 86400
  return { rssMb: Math.round(Number(rss) / 1024), cpuSec: cpu }
}

export async function startServer(opts: { root: string; dataDir: string; port: number; env?: Record<string, string>; workDir: string }): Promise<ServerHandle> {
  // Work on a copy so write scenarios never change the cached generated data.
  const dir = join(opts.workDir, `run-${opts.port}-${Date.now()}`)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(opts.workDir, { recursive: true })
  cpSync(opts.dataDir, dir, { recursive: true })
  const url = `http://127.0.0.1:${opts.port}`
  const args = ['--disable-warning=ExperimentalWarning', join(opts.root, 'src/cli.ts')]
  args.push('serve')
  const env = {
    ...process.env, SEPARE_DATA_DIR: dir, SEPARE_PORT: String(opts.port), SEPARE_HOST: '127.0.0.1', SEPARE_PUBLIC_URL: url,
    SEPARE_METRICS_TOKEN: 'bench-metrics',
    // TES-601: the load generator sends anonymous queries as many visitors (X-Forwarded-For, bench/scenarios.ts).
    SEPARE_TRUSTED_PROXIES: 'loopback',
    // The server starts in the checkout, where the CLI would read ./.env: a development .env with SEPARE_DATABASE_URL
    // (npm run dev:pg) would put the benchmark server on the development database instead of its generated data.
    SEPARE_ENV_FILE: 'none', SEPARE_DATABASE_URL: 'sqlite:', ...opts.env,
  }
  const t0 = performance.now()
  const child = spawn(process.execPath, args, { cwd: opts.root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const log: string[] = []
  child.stdout!.on('data', (d) => { log.push(String(d)); if (log.length > 200) log.shift() })
  child.stderr!.on('data', (d) => { log.push(String(d)); if (log.length > 200) log.shift() })
  let exited = false
  child.on('exit', () => { exited = true })
  child.on('error', (e) => { exited = true; log.push(`spawn error: ${e.message}`) })
  while (true) {
    if (exited) throw new Error(`server exited during startup:\n${log.join('')}`)
    try { const r = await fetch(`${url}/healthz`); if (r.ok) break } catch { /* not up yet */ }
    if (performance.now() - t0 > 60_000) { child.kill('SIGKILL'); throw new Error(`server did not start:\n${log.join('')}`) }
    await new Promise((r) => setTimeout(r, 25))
  }
  const startupMs = Math.round(performance.now() - t0)
  return {
    url, pid: child.pid!, child, startupMs, dir, log,
    async stop() {
      if (!exited) {
        child.kill('SIGTERM')
        await new Promise<void>((r) => { const t = setTimeout(() => { child.kill('SIGKILL'); r() }, 5000); child.on('exit', () => { clearTimeout(t); r() }) })
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
