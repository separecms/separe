// TES-775 (step 2): the server's side of the updater socket (src/updater/protocol.ts). The server sends only what the
// protocol allows: a status read, and "update to version X" (with dryRun). Errors come back as SepareErrors with the
// updater's code and hint, so routes and MCP pass them on unchanged.
import { request } from 'node:http'
import { SepareError } from '../lib/errors.ts'
import { UPDATER_PATHS, type UpdateJob, type UpdatePlan, type UpdaterStatus } from './protocol.ts'

export interface UpdaterEndpoint { socket: string; secret: string }

const STATUS_TIMEOUT_MS = 4000
/** An update request waits for the release checks (a few requests to npm, GitHub and separe.dev). */
const UPDATE_TIMEOUT_MS = 90_000

function call<T>(ep: UpdaterEndpoint, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    let req: ReturnType<typeof request>
    try { req = request({ socketPath: ep.socket, method, path, timeout: timeoutMs, headers: { host: 'updater', authorization: `Bearer ${ep.secret}`, ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (b: Buffer) => chunks.push(b))
      res.on('end', () => {
        let data: any = null
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* not JSON */ }
        const status = res.statusCode ?? 0
        if (status >= 200 && status < 300 && data) return resolve(data as T)
        const e = data?.error
        reject(new SepareError(status >= 400 && status < 600 ? status : 502, typeof e?.code === 'string' ? e.code : 'updater_error', typeof e?.message === 'string' ? e.message : `The updater answered HTTP ${status}`,
          { hint: typeof e?.hint === 'string' ? e.hint : undefined, details: e?.details && typeof e.details === 'object' ? e.details : undefined }))
      })
    }) } catch (e) { reject(unreachable(ep, e as NodeJS.ErrnoException)); return } // a socket path the system refuses (too long)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (err: NodeJS.ErrnoException) => reject(unreachable(ep, err)))
    if (payload) req.write(payload)
    req.end()
  })
}

/** 503 updater_unreachable: the socket is missing or nobody answers on it. */
export function unreachable(ep: UpdaterEndpoint, err: NodeJS.ErrnoException): SepareError {
  const why = err.code === 'ENOENT' ? `no socket at ${ep.socket}` : err.code === 'ECONNREFUSED' ? `nothing listens on ${ep.socket}` : err.code === 'EACCES' ? `no permission to use ${ep.socket}` : err.message === 'timeout' ? 'it did not answer in time' : err.message
  return new SepareError(503, 'updater_unreachable', `The updater does not answer: ${why}`, {
    hint: 'On the server: cd <install folder> && sudo docker compose ps updater, then sudo docker compose logs updater; start it with sudo docker compose up -d updater (docs/self-hosting/updater.md#troubleshooting)',
  })
}

export const updaterStatus = (ep: UpdaterEndpoint) => call<UpdaterStatus>(ep, 'GET', UPDATER_PATHS.status, undefined, STATUS_TIMEOUT_MS)
export const updaterUpdate = (ep: UpdaterEndpoint, body: { version: string; dryRun?: boolean; requestedBy?: string | null }) =>
  call<UpdatePlan | { job: UpdateJob }>(ep, 'POST', UPDATER_PATHS.update, body, UPDATE_TIMEOUT_MS)
