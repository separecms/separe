// Another Separe instance as a backup target and the destination of "Copy to another server". Objects go to the remote
// project's built-in snapshot store through /v1/projects/:pid/backup/store/*; a copy then asks the remote to restore the snapshot
// (which takes its own safety snapshot first). Needs a remote API token with the "admin" permission.
// TES-313: requests go through the CLI's remote client (sdk/cli/remote.ts): one auth header and one reading of the
// server's error envelope; requests whose body can be re-sent are retried (fetchRetry).
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { encodePath } from './sigv4.ts'
import { fetchRetry, responseToFile, type FetchFn } from './http-util.ts'
import { remoteFetch, type Remote } from '../../../sdk/cli/remote.ts'
import { CliError } from '../../../sdk/cli/tty.ts'
import { checkKey, roundTripTest, MULTIPART_THRESHOLD, TargetError, type BackupTarget, type ListItem, type PutSource, type TestResult } from './types.ts'
import { PROJECT_ID } from '../../lib/names.ts'

export interface SepareConfig { url: string; projectId: string }

export class SepareTarget implements BackupTarget {
  readonly kind = 'separe'
  readonly listable = true
  base: string
  projectId: string
  #remote: Remote

  constructor(cfg: SepareConfig, token: string | undefined, opts: { fetch?: FetchFn } = {}) {
    if (!cfg.url || !/^https?:\/\//.test(cfg.url)) throw new TargetError('separe', 'url must be the remote server URL, e.g. https://cms.example.com')
    if (!cfg.projectId || !PROJECT_ID.test(cfg.projectId)) throw new TargetError('separe', 'projectId is required')
    if (!token) throw new TargetError('separe', 'an API token with the admin permission is required')
    this.base = cfg.url.replace(/\/+$/, '')
    this.projectId = cfg.projectId
    const f: FetchFn = opts.fetch ?? ((u, i) => fetch(u, i))
    // A streamed body cannot be sent twice: only the other requests are retried.
    const send = (u: string, i: RequestInit = {}) => (i.body instanceof ReadableStream ? f(u, i) : fetchRetry(f, u, i))
    this.#remote = { url: this.base, project: this.projectId, token, tokenFrom: 'the token of the separe target', fetch: send }
  }

  #store(key = '') { return `/v1/projects/${this.projectId}/backup/store${key ? `/${encodePath(checkKey(key))}` : ''}` }

  /** One request to a path of the remote server; a TargetError (502 target_error) when it answers with an error. */
  async call(method: string, path: string, init: { body?: unknown; raw?: { body: BodyInit; type: string }; headers?: Record<string, string>; query?: Record<string, string>; ok?: number[] } = {}): Promise<Response> {
    try {
      return await remoteFetch(this.#remote, method, path, { body: init.body, raw: init.raw, headers: init.headers, query: init.query, ok: init.ok })
    } catch (e) {
      if (!(e instanceof CliError)) throw e
      if (e.code === 'unreachable' && e.cause) throw e.cause // fetchRetry's own message, as before
      throw new TargetError('separe', `${method} ${path} failed: ${[e.status, e.code].filter(Boolean).join(' ')}${e.status || e.code ? ': ' : ''}${e.message}`, { status: e.status })
    }
  }

  async put(key: string, src: PutSource, meta: { contentType?: string } = {}) {
    const type = meta.contentType ?? 'application/octet-stream'
    let res: Response
    if (src instanceof Uint8Array) res = await this.call('PUT', this.#store(key), { raw: { body: src as BodyInit, type } })
    else if ((src.size ?? statSync(src.file).size) < MULTIPART_THRESHOLD) res = await this.call('PUT', this.#store(key), { raw: { body: new Uint8Array(readFileSync(src.file)) as BodyInit, type } })
    else res = await this.call('PUT', this.#store(key), { raw: { body: Readable.toWeb(createReadStream(src.file)) as ReadableStream, type }, headers: { 'content-length': String(statSync(src.file).size) } })
    await res.body?.cancel()
  }
  async get(key: string) {
    const r = await this.call('GET', this.#store(key), { ok: [404] })
    if (r.status === 404) { await r.body?.cancel(); return null }
    return new Uint8Array(await r.arrayBuffer())
  }
  async getFile(key: string, dest: string) {
    const r = await this.call('GET', this.#store(key), { ok: [404] })
    if (r.status === 404) { await r.body?.cancel(); return false }
    await responseToFile(r, dest)
    return true
  }
  async list(prefix: string): Promise<ListItem[]> {
    const r = await this.call('GET', this.#store(), { query: { prefix } })
    return ((await r.json()) as { items: ListItem[] }).items
  }
  async delete(key: string) { const r = await this.call('DELETE', this.#store(key), { ok: [404] }); await r.body?.cancel() }
  async exists(key: string) { const r = await this.call('HEAD', this.#store(key), { ok: [404] }); await r.body?.cancel(); return r.status !== 404 }

  async json<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.call(method, `/v1/projects/${this.projectId}${path}`, { body })
    return (await r.json()) as T
  }

  async test(): Promise<TestResult> {
    try {
      const info = await this.json<{ permissions: string[]; project: { name: string } }>('GET', '')
      if (!info.permissions?.includes('admin')) return { ok: false, message: 'The token works but lacks the admin permission needed to receive snapshots' }
      const rt = await roundTripTest(this)
      return rt.ok ? { ...rt, message: `Connected to "${info.project.name}" (${this.projectId}); ${rt.message}` } : rt
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  }
}
