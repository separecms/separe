// TES-746: browsers keep cookies per host name, not per port. Two Separe servers on one machine (localhost:4400 and
// localhost:4501, a demo next to a project) would overwrite each other's session: signing in to one signed the browser
// out of the other. On a loopback host with a port, every cookie of the server carries the port in its name
// (separe_session_4501); a real host name keeps the plain name. The name follows the Host the browser sent, so a server
// reached as 127.0.0.1:4501 and as localhost:4501 has one name, and a container behind a mapped port gets the port the
// browser sees.
import type { Context } from 'hono'

const LOOPBACK = /^(localhost|[\w-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/

/** `_<port>` for a loopback host with a port ("localhost:4501"), else "". */
export function cookieSuffix(host: string | undefined | null): string {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec((host ?? '').trim().toLowerCase())
  return m && m[2] && LOOPBACK.test(m[1]) ? `_${m[2]}` : ''
}

/** The name of a Separe cookie (separe_session, separe_signin, separe_device, separe_stepup) for this request's host. */
export function cookieName(c: Context, base: string): string {
  return base + cookieSuffix(c.req.header('host') ?? new URL(c.req.url).host) // the Node server builds the URL from Host
}

/** Whether a Cookie header carries a session cookie of a server on this host (the firewall's "credentialed" test). */
export const hasSessionCookie = (cookie: string | undefined | null): boolean => /(?:^|;\s*)separe_session(?:_\d+)?=/.test(cookie ?? '')
