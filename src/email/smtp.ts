// Minimal SMTP client over node:net / node:tls (RFC 5321): implicit TLS (smtps, 465) or STARTTLS (587/25),
// AUTH PLAIN / LOGIN, multi-line replies, dot-stuffing, timeouts. One connection per message.
import { connect as netConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from 'node:tls'
import { hostname } from 'node:os'
import { hideCredentials } from '../lib/redact.ts'

export interface SmtpOptions {
  host: string
  port?: number
  /** Implicit TLS from the first byte (smtps, usually port 465). */
  secure?: boolean
  /** Upgrade with STARTTLS when offered (default true). */
  starttls?: boolean
  /** Fail if the connection cannot be encrypted (default: true when credentials are given). */
  requireTls?: boolean
  user?: string
  pass?: string
  /** Preferred mechanism; default PLAIN, falling back to LOGIN when PLAIN is not offered. */
  authMethod?: 'PLAIN' | 'LOGIN'
  /** EHLO name (default: os hostname). */
  name?: string
  timeoutMs?: number
  tls?: ConnectionOptions
  /** WS-N: redacted conversation lines (debug mode, test sends). AUTH arguments and the message are never traced. */
  trace?: (line: string) => void
  /** WS-N: DNS lookup for the connection (project SMTP hosts use the SSRF guard, src/lib/outbound.ts guardedLookup). */
  lookup?: (hostname: string, options: any, callback: (err: Error | null, address?: any, family?: number) => void) => void
  /** TES-692: filled in as the conversation goes; the connection check and test emails turn it into named steps (src/email/check.ts). */
  progress?: SmtpProgress
}

/** TES-692: the parts of an SMTP conversation, in order; `done` once the server said goodbye (or took the message). */
export type SmtpStage = 'connect' | 'greeting' | 'tls' | 'auth' | 'sender' | 'recipients' | 'message' | 'done'
/** How far a conversation got: the stage it is in (or failed in), and what the server offered on the way. */
export interface SmtpProgress { stage: SmtpStage; encrypted: boolean; tls: string | null; auth: string | null; greeting: string | null; reply: string | null }
export const newSmtpProgress = (): SmtpProgress => ({ stage: 'connect', encrypted: false, tls: null, auth: null, greeting: null, reply: null })

interface SmtpEnvelope { from: string; to: string[] }

export class SmtpError extends Error {
  code: number
  constructor(message: string, code = 0) { super(message); this.name = 'SmtpError'; this.code = code }
}

const base64 = (s: string) => Buffer.from(s).toString('base64')
/** The argument of AUTH PLAIN. */
const plainLogin = (o: Pick<SmtpOptions, 'user' | 'pass'>) => base64(`\0${o.user ?? ''}\0${o.pass ?? ''}`)

interface Reply { code: number; lines: string[] }

/** Line-oriented reader for SMTP replies on a (replaceable) socket. */
class Conn {
  socket: Socket | TLSSocket
  #buf = ''
  #lines: string[] = []
  #waiters: ((l: string | Error) => void)[] = []
  #error: Error | null = null
  timeoutMs: number
  trace?: (line: string) => void
  #credentials: string[]

  /** `credentials`: what a reply must not repeat in an error or a trace (TES-1017). */
  constructor(socket: Socket | TLSSocket, timeoutMs: number, trace: ((line: string) => void) | undefined, credentials: string[]) {
    this.#credentials = credentials
    this.timeoutMs = timeoutMs
    this.trace = trace
    this.socket = socket
    this.#attach(socket)
  }
  #attach(s: Socket | TLSSocket) {
    s.setEncoding('utf8')
    s.on('data', (chunk: string) => {
      this.#buf += chunk
      let i: number
      while ((i = this.#buf.indexOf('\n')) >= 0) {
        const line = this.#buf.slice(0, i).replace(/\r$/, '')
        this.#buf = this.#buf.slice(i + 1)
        const w = this.#waiters.shift()
        if (w) w(line)
        else this.#lines.push(line)
      }
    })
    const fail = (e: Error) => { this.#error = e; for (const w of this.#waiters.splice(0)) w(e) }
    s.on('error', fail)
    s.on('close', () => fail(new SmtpError('SMTP connection closed')))
  }
  /** Stop reading the plaintext socket before the TLS handshake takes it over (STARTTLS). */
  detach(): Socket {
    this.socket.removeAllListeners('data'); this.socket.removeAllListeners('close'); this.socket.removeAllListeners('error')
    this.#buf = ''; this.#lines = []; this.#error = null
    return this.socket as Socket
  }
  upgrade(s: TLSSocket) {
    this.socket = s
    this.#attach(s)
  }
  #line(): Promise<string> {
    const queued = this.#lines.shift()
    if (queued !== undefined) return Promise.resolve(queued)
    if (this.#error) return Promise.reject(this.#error)
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.#waiters = this.#waiters.filter((x) => x !== w); reject(new SmtpError('SMTP timeout')) }, this.timeoutMs)
      const w = (l: string | Error) => { clearTimeout(t); l instanceof Error ? reject(l) : resolve(l) }
      this.#waiters.push(w)
    })
  }
  async read(): Promise<Reply> {
    const lines: string[] = []
    for (;;) {
      const l = hideCredentials(await this.#line(), this.#credentials)
      const m = /^(\d{3})([ -])(.*)$/.exec(l)
      if (!m) throw new SmtpError(`Malformed SMTP reply: ${l.slice(0, 100)}`)
      lines.push(m[3])
      this.trace?.(`S: ${l.slice(0, 300)}`)
      if (m[2] === ' ') return { code: Number(m[1]), lines }
    }
  }
  write(s: string) { this.socket.write(s) }
  async cmd(line: string, expect: number | number[], redact = false): Promise<Reply> {
    this.trace?.(`C: ${redact ? `${line.split(' ').slice(0, line.startsWith('AUTH') ? 2 : 0).join(' ')} <redacted>`.trim() : line}`)
    this.write(line + '\r\n')
    const r = await this.read()
    const ok = Array.isArray(expect) ? expect.includes(r.code) : r.code === expect
    if (!ok) throw new SmtpError(`SMTP ${redact ? 'AUTH' : line.split(' ').slice(0, 2).join(' ')} failed: ${r.code} ${r.lines.join(' ')}`, r.code)
    return r
  }
}

const open = (o: SmtpOptions, port: number): Promise<Socket | TLSSocket> => new Promise((resolve, reject) => {
  const lookup = o.lookup ? { lookup: o.lookup } : {}
  const p = o.progress
  const s = o.secure
    ? tlsConnect({ host: o.host, port, ...sni(o.host), ...lookup, ...o.tls }, () => { if (p) { p.encrypted = true; p.tls = (s as TLSSocket).getProtocol() ?? null } resolve(s) })
    : netConnect({ host: o.host, port, ...lookup }, () => resolve(s))
  // TES-692: implicit TLS: the TCP connection stands, what fails from here on is the handshake.
  if (o.secure && p) s.once('connect', () => { p.stage = 'tls' })
  s.once('error', reject)
  s.setTimeout(o.timeoutMs ?? 15_000, () => s.destroy(new SmtpError('SMTP connect timeout')))
})

/** SNI names a host; an IP address is not sent (RFC 6066). */
const sni = (host: string) => (isIP(host.replace(/^\[|\]$/g, '')) ? {} : { servername: host })

/** TES-692: note the stage the conversation enters (a no-op without `progress`). */
const at = (o: SmtpOptions, stage: SmtpStage) => { if (o.progress) o.progress.stage = stage }

/** Reject CR/LF and angle brackets in envelope addresses (command injection). */
function addr(a: string): string {
  if (/[\r\n]/.test(a)) throw new SmtpError(`Invalid email address: ${JSON.stringify(a)}`)
  const m = /<([^<>]+)>\s*$/.exec(a)
  const v = (m ? m[1] : a).trim()
  if (!/^[^\s<>\r\n@]+@[^\s<>\r\n@]+$/.test(v)) throw new SmtpError(`Invalid email address: ${JSON.stringify(a)}`)
  return v
}

/** Dot-stuffing and CRLF normalisation (RFC 5321 §4.5.2). */
export function dotStuff(data: string): string {
  return data.replace(/\r?\n/g, '\r\n').split('\r\n').map((l) => (l.startsWith('.') ? '.' + l : l)).join('\r\n')
}

/**
 * Connect, read the greeting, EHLO, STARTTLS (when offered and wanted) and AUTH: the part smtpSend and smtpVerify share.
 * TES-692: `o.progress` follows each stage, so a failure names the step it happened in.
 */
async function openSession(o: SmtpOptions): Promise<{ c: Conn; encrypted: boolean; auth: string | null; greeting: string }> {
  const port = o.port ?? (o.secure ? 465 : 587)
  // WS-S (TES-219): reset and invitation links are bearer secrets, so mail is never sent in clear text by default
  // (a network attacker can strip STARTTLS). Loopback relays (Mailpit, a local MTA) are exempt; opt out with
  // requireTls: false in Server admin › Email (or smtp.requireTls: false in a project's settings).
  const requireTls = defaultRequireTls(o)
  at(o, 'connect')
  o.trace?.(`connect ${o.host}:${port}${o.secure ? ' (TLS)' : ''}`)
  const socket = await open(o, port)
  socket.setTimeout(0)
  const c = new Conn(socket, o.timeoutMs ?? 15_000, o.trace, o.pass ? [o.pass, base64(o.pass), plainLogin(o)] : []) // 0.19 (WS-Q): Server admin › Email shows the conversation
  const name = o.name ?? (hostname() || 'localhost')
  let encrypted = !!o.secure
  try {
    at(o, 'greeting')
    const greet = await c.read()
    if (greet.code !== 220) throw new SmtpError(`SMTP greeting: ${greet.code} ${greet.lines.join(' ')}`, greet.code)
    const greeting = greet.lines.join(' ').slice(0, 200)
    if (o.progress) o.progress.greeting = greeting
    let ehlo = await c.cmd(`EHLO ${name}`, 250)
    const caps = () => ehlo.lines.slice(1).map((l) => l.toUpperCase())
    at(o, 'tls')
    if (!encrypted && o.starttls !== false && caps().some((l) => l.startsWith('STARTTLS'))) {
      await c.cmd('STARTTLS', 220)
      const tlsSock = await new Promise<TLSSocket>((resolve, reject) => {
        const t = tlsConnect({ socket: c.detach(), ...sni(o.host), ...o.tls }, () => resolve(t))
        t.once('error', reject)
      })
      c.upgrade(tlsSock)
      encrypted = true
      if (o.progress) { o.progress.encrypted = true; o.progress.tls = tlsSock.getProtocol() ?? null }
      o.trace?.(`TLS ${tlsSock.getProtocol() ?? ''} established`.replace('  ', ' '))
      ehlo = await c.cmd(`EHLO ${name}`, 250)
    }
    if (requireTls && !encrypted) throw new SmtpError('SMTP server does not offer STARTTLS; refusing to send in clear text (allow it with requireTls: false in the email settings)')
    let auth: string | null = null
    if (o.user || o.pass) {
      at(o, 'auth')
      const authLine = caps().find((l) => l.startsWith('AUTH')) ?? ''
      const offered = new Set(authLine.replace(/^AUTH[ =]/, '').split(/\s+/))
      const method = o.authMethod && offered.has(o.authMethod) ? o.authMethod : offered.has('PLAIN') ? 'PLAIN' : offered.has('LOGIN') ? 'LOGIN' : null
      if (!method) throw new SmtpError(`SMTP server offers no supported AUTH mechanism (${authLine || 'none'})`)
      if (method === 'PLAIN') await c.cmd(`AUTH PLAIN ${plainLogin(o)}`, 235, true)
      else { await c.cmd('AUTH LOGIN', 334, true); await c.cmd(base64(o.user ?? ''), 334, true); await c.cmd(base64(o.pass ?? ''), 235, true) }
      auth = method
      if (o.progress) o.progress.auth = method
    }
    return { c, encrypted, auth, greeting }
  } catch (e) {
    c.socket.destroy()
    throw e
  }
}

/** Send one RFC 5322 message. Returns the server's final reply text (often contains the queue id). */
export async function smtpSend(o: SmtpOptions, env: SmtpEnvelope, message: string): Promise<string> {
  const { c } = await openSession(o)
  try {
    at(o, 'sender')
    await c.cmd(`MAIL FROM:<${addr(env.from)}>`, 250)
    at(o, 'recipients')
    for (const to of env.to) await c.cmd(`RCPT TO:<${addr(to)}>`, [250, 251])
    at(o, 'message')
    await c.cmd('DATA', 354)
    const body = dotStuff(message)
    o.trace?.(`C: <message, ${Buffer.byteLength(body)} bytes>`)
    c.write(body + (body.endsWith('\r\n') ? '' : '\r\n') + '.\r\n')
    const done = await c.read()
    if (done.code !== 250) throw new SmtpError(`SMTP message rejected: ${done.code} ${done.lines.join(' ')}`, done.code)
    const reply = done.lines.join(' ')
    if (o.progress) o.progress.reply = reply.slice(0, 200)
    at(o, 'done')
    try { await c.cmd('QUIT', 221) } catch { /* server may close first */ }
    return reply
  } finally {
    c.socket.destroy()
  }
}

/** Must the connection be encrypted before any command after EHLO? */
export function defaultRequireTls(o: Pick<SmtpOptions, 'requireTls' | 'user' | 'pass' | 'host'>): boolean {
  return o.requireTls ?? (!!(o.user || o.pass) || !isLoopbackHost(o.host))
}
function isLoopbackHost(host: string | undefined): boolean {
  const h = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h)
}

/**
 * WS-O (`separe doctor`, `separe init`): connect, EHLO, STARTTLS and AUTH like smtpSend, then QUIT without sending.
 * Resolves with what the server offered; throws SmtpError when the connection, TLS or the login fails.
 */
export async function smtpVerify(o: SmtpOptions): Promise<{ encrypted: boolean; auth: string | null; greeting: string }> {
  const { c, encrypted, auth, greeting } = await openSession(o)
  try {
    at(o, 'done')
    try { await c.cmd('QUIT', 221) } catch { /* server may close first */ }
    return { encrypted, auth, greeting }
  } finally {
    c.socket.destroy()
  }
}
