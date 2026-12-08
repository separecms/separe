// WS-I: the keyed hash of a submitter's IP. The instance secret and its sub-keys are src/lib/keys.ts.
import { createHmac } from 'node:crypto'
import { subKey } from '../lib/keys.ts'

/** Salted hash of a client IP: HMAC-SHA256 keyed with SEPARE_SECRET_KEY, scoped per project. Not reversible without the key. */
export function hashIp(ip: string | null | undefined, projectId: string, fallbackFile?: string): string | null {
  if (!ip) return null
  return createHmac('sha256', subKey('ip-hash', fallbackFile)).update(`${projectId}\n${ip}`).digest('hex').slice(0, 32)
}
