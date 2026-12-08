// How a client IP is stored by the activity log and the analytics request log (each sets its mode in its settings;
// the instance's logging limits cap both: src/activity/limits.ts).
import { createHmac } from 'node:crypto'

/** truncate: IPv4 /24, IPv6 /48; hash: a keyed hash that rotates daily; full: as is; none: nothing. */
export type IpMode = 'truncate' | 'hash' | 'full' | 'none'

/**
 * A client IP as stored under `mode`. `day` (UTC, YYYY-MM-DD) keys the hash with `secret`, so it rotates daily.
 * The secret must be one only this server knows (TES-666): IPv4 has few enough addresses to try them all against a
 * hash made with a known key. Without a secret the hash mode stores nothing.
 */
export function privateIp(ip: string | null, mode: IpMode, secret: string | null, day = new Date().toISOString().slice(0, 10)): string | null {
  if (!ip || mode === 'none') return null
  if (mode === 'full' || ip === 'local') return ip
  if (mode === 'hash' && !secret) return null
  if (mode === 'hash') return 'h:' + createHmac('sha256', `${secret}:${day}`).update(ip).digest('base64url').slice(0, 12)
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.\d+$/i.exec(ip)
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0`
  if (ip.includes(':')) {
    const head = ip.split('::')[0].split(':').filter(Boolean).slice(0, 3)
    while (head.length < 3) head.push('0')
    return `${head.join(':')}::`
  }
  return null
}
