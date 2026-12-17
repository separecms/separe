// TES-775 (step 2): how the updater runs the host command (`separe-server` in /usr/local/bin, written by the install
// script): the same `upgrade`, `upgrade --rollback` and `doctor` a person runs with sudo, so there is one upgrade path.
//
// docker: the updater runs in a container with the Docker socket. Each step is a short-lived helper container from the
//   updater's own image: privileged, in the host's PID namespace, entering the namespaces of the host's PID 1 with
//   nsenter, so the host command runs exactly as on the host (its paths, its Docker CLI, its network). The helper is
//   not part of the Compose project, so the installer's `docker compose up -d --remove-orphans` (which replaces the
//   updater's own container with the new image) does not stop it; the new updater finds the helper by its name and
//   follows it to the end (`resume`).
// local: a child process (tests, and an updater that runs on the host itself).
//
// The command and its arguments are fixed by the updater (src/updater/daemon.ts); nothing comes from the request but a
// version that matched x.y.z.
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { hostname } from 'node:os'

export interface RunResult { code: number; stdout: string }
export interface Runner {
  kind: 'docker' | 'local'
  /** Run `<host command> ...args`; stderr lines go to `onLine` as they come, stdout is returned. `name`: the step's unique name (resume finds it by it). */
  run(name: string, args: string[], onLine: (line: string) => void): Promise<RunResult>
  /**
   * Follow a step started by an earlier updater process to its end; null when it is not there (never started, or already
   * removed). `since` (ISO time): the last line the job has logged, so the lines the earlier process passed on already
   * are not repeated.
   */
  resume(name: string, onLine: (line: string) => void, since?: string | null): Promise<RunResult | null>
}

export const HOST_COMMAND = '/usr/local/bin/separe-server'
const MAX_STDOUT = 2 * 1024 * 1024

/** Splits a stream of chunks into lines. */
function lineSplitter(onLine: (line: string) => void) {
  let rest = ''
  return {
    push(chunk: string) { rest += chunk; let i; while ((i = rest.indexOf('\n')) >= 0) { const l = rest.slice(0, i).replace(/\r$/, ''); rest = rest.slice(i + 1); if (l.trim()) onLine(stripAnsi(l)) } },
    end() { if (rest.trim()) onLine(stripAnsi(rest)); rest = '' },
  }
}
// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').slice(0, 2000)

export function localRunner(command = HOST_COMMAND): Runner {
  return {
    kind: 'local',
    run(_name, args, onLine) {
      return new Promise((resolve) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        const err = lineSplitter(onLine)
        child.stdout.setEncoding('utf8').on('data', (d: string) => { if (stdout.length < MAX_STDOUT) stdout += d })
        child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d))
        child.on('error', (e) => { err.end(); onLine(`could not run ${command}: ${e.message}`); resolve({ code: 127, stdout }) })
        child.on('close', (code) => { err.end(); resolve({ code: code ?? 1, stdout }) })
      })
    },
    async resume() { return null },
  }
}

// ------------------------------------------------------------------------------------------------ Docker Engine API

// No version prefix: the daemon answers in its own API version. A pinned one breaks when Docker raises its minimum
// (Docker 29 refuses anything below 1.44); the calls used here (create, logs, wait, inspect, delete) are stable.
const API = ''

interface DockerOpts { socket?: string; command?: string; image?: string }

function docker(socket: string, method: string, path: string, body?: unknown, opts: { raw?: boolean; onData?: (b: Buffer) => void } = {}): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = request({ socketPath: socket, method, path: `${API}${path}`, headers: { host: 'docker', ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (b: Buffer) => { if (opts.onData) opts.onData(b); else chunks.push(b) })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let data: any = text
        if (!opts.raw && text) { try { data = JSON.parse(text) } catch { /* plain text */ } }
        resolve({ status: res.statusCode ?? 0, data })
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

/** Docker's multiplexed log stream (8-byte frames: stream, 0, 0, 0, size) → stdout and stderr text. */
export function demux(onOut: (s: string) => void, onErr: (s: string) => void) {
  let buf = Buffer.alloc(0)
  return (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4)
      if (buf.length < 8 + size) break
      const text = buf.subarray(8, 8 + size).toString('utf8')
      if (buf[0] === 2) onErr(text); else onOut(text)
      buf = buf.subarray(8 + size)
    }
  }
}

/**
 * The `since` parameter of Docker's logs for a resumed step: the helper's lines after the job's last logged line
 * (seconds.nanoseconds, as Docker reads it). Without it a resumed step would repeat the whole log from the start.
 */
export function logsSince(since?: string | null): string {
  const ms = since ? Date.parse(since) : NaN
  if (!Number.isFinite(ms)) return ''
  return `&since=${Math.floor(ms / 1000)}.${String((ms % 1000) * 1e6).padStart(9, '0')}`
}

/** The helper container's name for a step (`separe-update-<job>-<step>`), safe for Docker. */
export const helperName = (name: string) => `separe-update-${name.replace(/[^a-zA-Z0-9_.-]/g, '-')}`.slice(0, 120)

export function dockerRunner(o: DockerOpts = {}): Runner {
  const socket = o.socket ?? '/var/run/docker.sock'
  const command = o.command ?? HOST_COMMAND
  /**
   * The updater's own image for a helper (its container is named by the hostname Docker gives it): the image ID it runs,
   * then its image's name (separe:local) as the fallback. Read for every step, not once: an upgrade that rebuilds the
   * same release (after a rollback) leaves this container running while Docker drops the ID it was started from (with
   * the containerd image store the ID is the manifest list, which a rebuild replaces), and the name then still works.
   */
  const ownImages = async (): Promise<string[]> => {
    if (o.image) return [o.image]
    const r = await docker(socket, 'GET', `/containers/${encodeURIComponent(hostname())}/json`)
    if (r.status !== 200 || typeof r.data?.Image !== 'string') throw new Error(`could not read the updater's own container from Docker (HTTP ${r.status})`)
    const name = typeof r.data.Config?.Image === 'string' && r.data.Config.Image !== r.data.Image ? r.data.Config.Image as string : null
    return [r.data.Image as string, ...(name ? [name] : [])]
  }
  /** Follow a started helper: its logs, its exit code; then remove it. */
  const follow = async (id: string, onLine: (line: string) => void, since?: string | null): Promise<RunResult> => {
    let stdout = ''
    const err = lineSplitter(onLine)
    await docker(socket, 'GET', `/containers/${id}/logs?follow=1&stdout=1&stderr=1${logsSince(since)}`, undefined, { raw: true, onData: demux((s) => { if (stdout.length < MAX_STDOUT) stdout += s }, (s) => err.push(s)) })
    err.end()
    const w = await docker(socket, 'POST', `/containers/${id}/wait`)
    const code = typeof w.data?.StatusCode === 'number' ? w.data.StatusCode : 1
    await docker(socket, 'DELETE', `/containers/${id}?force=1`).catch(() => undefined)
    return { code, stdout }
  }
  return {
    kind: 'docker',
    async run(name, args, onLine) {
      const n = helperName(name)
      await docker(socket, 'DELETE', `/containers/${n}?force=1`).catch(() => undefined) // a leftover of an earlier try
      const images = await ownImages()
      const spec = (image: string) => ({
        Image: image,
        // The host's namespaces (mount, UTS, IPC, network, PID) of PID 1: the host command sees the host as `sudo` would.
        Entrypoint: ['nsenter', '--target', '1', '--mount', '--uts', '--ipc', '--net', '--pid', '--'],
        Cmd: [command, ...args],
        User: '0:0',
        Env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'HOME=/root'],
        Labels: { 'separe.updater.step': name },
        Healthcheck: { Test: ['NONE'] }, // the image's check is the server's; a helper is not one
        HostConfig: { Privileged: true, PidMode: 'host', NetworkMode: 'host', AutoRemove: false, RestartPolicy: { Name: 'no' } },
      })
      let created = await docker(socket, 'POST', `/containers/create?name=${encodeURIComponent(n)}`, spec(images[0]))
      // 404: the image ID is gone (see ownImages); the image's name still names the updater's image.
      if (created.status === 404 && images[1]) created = await docker(socket, 'POST', `/containers/create?name=${encodeURIComponent(n)}`, spec(images[1]))
      if (created.status !== 201 || typeof created.data?.Id !== 'string') { onLine(`Docker could not create the helper container: ${typeof created.data === 'object' ? created.data?.message : created.data}`); return { code: 125, stdout: '' } }
      const started = await docker(socket, 'POST', `/containers/${created.data.Id}/start`)
      if (started.status !== 204 && started.status !== 304) { onLine(`Docker could not start the helper container: ${started.data?.message ?? started.status}`); return { code: 125, stdout: '' } }
      return follow(created.data.Id, onLine)
    },
    async resume(name, onLine, since) {
      const r = await docker(socket, 'GET', `/containers/${helperName(name)}/json`)
      if (r.status !== 200 || typeof r.data?.Id !== 'string') return null
      return follow(r.data.Id, onLine, since)
    },
  }
}
