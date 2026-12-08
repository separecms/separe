// Minimal closed-loop HTTP load generator (no dependencies): `concurrency` workers on keep-alive sockets, each
// sending the next request as soon as the previous one finished, for `durationMs`. Latencies in milliseconds.
import http from 'node:http'

export interface Req { method?: string; path: string; headers?: Record<string, string>; body?: string; expect?: number[] }
export interface LoadResult {
  requests: number; errors: number; rps: number; p50: number; p95: number; p99: number; max: number; mean: number
  statuses: Record<string, number>; bytes: number; errorSamples: string[]
}

export function percentile(sorted: Float64Array | number[], p: number): number {
  if (!sorted.length) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[i]
}

export function send(agent: http.Agent, base: URL, r: Req): Promise<{ status: number; bytes: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...r.headers }
    if (r.body !== undefined) { headers['content-type'] ??= 'application/json'; headers['content-length'] = String(Buffer.byteLength(r.body)) }
    const req = http.request({ agent, host: base.hostname, port: base.port, method: r.method ?? 'GET', path: r.path, headers }, (res) => {
      const chunks: Buffer[] = []
      let bytes = 0
      res.on('data', (c: Buffer) => { bytes += c.length; if (bytes < 4096) chunks.push(c) })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, bytes, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
      res.on('error', reject)
    })
    req.on('error', reject)
    if (r.body !== undefined) req.write(r.body)
    req.end()
  })
}

export async function runLoad(opts: { url: string; concurrency: number; durationMs: number; warmupMs?: number; next: (i: number, worker: number) => Req }): Promise<LoadResult> {
  const base = new URL(opts.url)
  const agent = new http.Agent({ keepAlive: true, maxSockets: opts.concurrency })
  const lat: number[] = []
  const statuses: Record<string, number> = {}
  const errorSamples: string[] = []
  let errors = 0, bytes = 0, seq = 0
  let measuring = !opts.warmupMs
  const start = performance.now()
  const warmEnd = start + (opts.warmupMs ?? 0)
  const end = warmEnd + opts.durationMs
  const worker = async (w: number) => {
    while (true) {
      const now = performance.now()
      if (now >= end) return
      if (!measuring && now >= warmEnd) measuring = true
      const r = opts.next(seq++, w)
      const t = performance.now()
      try {
        const res = await send(agent, base, r)
        const ms = performance.now() - t
        if (t >= warmEnd) {
          lat.push(ms); bytes += res.bytes
          statuses[res.status] = (statuses[res.status] ?? 0) + 1
          const ok = r.expect ? r.expect.includes(res.status) : res.status < 400
          if (!ok) { errors++; if (errorSamples.length < 3) errorSamples.push(`${res.status} ${r.method ?? 'GET'} ${r.path.slice(0, 120)} → ${res.body.slice(0, 200)}`) }
        }
      } catch (e) {
        if (t >= warmEnd) { errors++; statuses.ERR = (statuses.ERR ?? 0) + 1; if (errorSamples.length < 3) errorSamples.push(String((e as Error).message)) }
      }
    }
  }
  await Promise.all(Array.from({ length: opts.concurrency }, (_, w) => worker(w)))
  agent.destroy()
  const sorted = Float64Array.from(lat).sort()
  const secs = opts.durationMs / 1000
  const round = (n: number) => Math.round(n * 100) / 100
  return {
    requests: lat.length, errors, rps: round(lat.length / secs),
    p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), p99: round(percentile(sorted, 99)), max: round(sorted[sorted.length - 1] ?? 0),
    mean: round(lat.reduce((a, b) => a + b, 0) / (lat.length || 1)), statuses, bytes, errorSamples,
  }
}
