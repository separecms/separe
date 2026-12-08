// TES-281: project secrets for automation steps. Values are encrypted with SEPARE_SECRET_KEY (AES-256-GCM, the
// dataops credential scheme), write-only (the API lists names, hints and dates), and only the runner decrypts them.
// TES-450: each secret has a list of hosts it may be sent to (http.request, webhook.send, the alert webhook). A request
// to any other host fails with secret_host_not_allowed. A secret whose value is an http(s) URL may always go to that
// URL's own host. Setting the hosts needs the value (whoever knows it can use it anyway) or project admin.
import { SepareError } from '../lib/errors.ts'
import { encryptSecret, decryptSecret, isEncrypted, secretKeyMaterial, missingKey } from '../lib/secrets.ts'
import type { AutomationStore } from './store.ts'

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const MAX_VALUE = 8192
const MAX_HOSTS = 20
/** A host name or IPv4 address, or "*.example.com" for every subdomain of example.com. */
const HOST = /^(?:\*\.)?(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

/** Validate and normalize a hosts list ("Hooks.Slack.com" → "hooks.slack.com"; duplicates dropped). */
export function checkSecretHosts(v: unknown): string[] {
  const example = { hosts: ['hooks.slack.com', '*.example.com'] }
  if (!Array.isArray(v)) throw new SepareError(422, 'invalid_secret_hosts', 'hosts must be an array of host names', { details: example, hint: 'Host names only: no scheme, port or path. "*.example.com" allows every subdomain' })
  if (v.length > MAX_HOSTS) throw new SepareError(422, 'invalid_secret_hosts', `A secret allows at most ${MAX_HOSTS} hosts`, { details: example })
  const out = new Set<string>()
  for (const h of v) {
    const s = typeof h === 'string' ? h.trim().toLowerCase().replace(/\.$/, '') : ''
    if (!HOST.test(s)) throw new SepareError(422, 'invalid_secret_hosts', `${JSON.stringify(h)} is not a host name`, { details: example, hint: 'Host names only: no scheme, port or path. "*.example.com" allows every subdomain' })
    out.add(s)
  }
  return [...out]
}

/** The host of an http(s) URL value (lower case), else null. */
export function urlHost(value: string): string | null {
  if (!/^https?:\/\//i.test(value)) return null
  try { return new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, '') } catch { return null }
}

/** May a secret with these hosts (and this value) be sent to `host`? */
export function secretHostAllowed(hosts: readonly string[], value: string, host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (urlHost(value) === h) return true
  return hosts.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) && h.length > p.length - 1 : p === h))
}

/** Fail when a secret of the step would leave for a host it is not allowed to reach. */
export function assertSecretHosts(secrets: readonly { name: string; value: string; hosts?: readonly string[] }[], url: string, stepType: string): void {
  let host: string
  try { host = new URL(url).hostname } catch { return }
  for (const s of secrets) {
    if (secretHostAllowed(s.hosts ?? [], s.value, host)) continue
    throw new SepareError(422, 'secret_host_not_allowed', `${stepType}: the secret ${s.name} may not be sent to ${host.toLowerCase()}`, {
      details: { secret: s.name, host: host.toLowerCase(), allowed: s.hosts ?? [] },
      hint: `Add ${host.toLowerCase()} to the hosts of ${s.name} (Automations › Secrets, or PUT …/automation-secrets/${s.name} { "hosts": [...] }; needs the value or project admin), or call a host the secret allows`,
    })
  }
}

function checkSecretName(name: unknown): string {
  if (typeof name !== 'string' || !SECRET_NAME.test(name)) {
    throw new SepareError(422, 'invalid_secret_name', 'Secret names are upper case: letters, digits and "_", starting with a letter (max 64)', { details: { name: name ?? null }, hint: 'e.g. SLACK_WEBHOOK_URL' })
  }
  return name
}

export class AutomationSecrets {
  store: AutomationStore
  constructor(store: AutomationStore) { this.store = store }

  list(projectId: string) { return this.store.secrets(projectId) }

  put(projectId: string, name: string, value: unknown, by: string, hosts?: string[]): 'created' | 'updated' {
    checkSecretName(name)
    if (typeof value !== 'string' || !value) throw new SepareError(422, 'invalid_secret_value', 'value must be a non-empty string', { hint: '{ "value": "https://hooks.slack.com/…" }' })
    if (value.length > MAX_VALUE) throw new SepareError(422, 'invalid_secret_value', `Secret values are limited to ${MAX_VALUE} characters`)
    if (!secretKeyMaterial()) throw missingKey()
    // The last characters help people tell secrets apart (most are URLs, whose first characters say nothing); short values get none.
    const hint = value.length >= 16 ? `…${value.slice(-4)}` : null
    const r = this.store.putSecret(projectId, name, encryptSecret(value), hint, by)
    if (hosts) this.store.setSecretHosts(projectId, name, hosts)
    return r
  }

  /** TES-450: replace the hosts of an existing secret (false when it does not exist). */
  setHosts(projectId: string, name: string, hosts: string[]): boolean { return this.store.setSecretHosts(projectId, checkSecretName(name), hosts) }

  /** TES-450: the hosts a secret may be sent to ([] when none are set or the secret does not exist). */
  hosts(projectId: string, name: string): string[] { return this.store.secretHosts(projectId, name) ?? [] }

  remove(projectId: string, name: string): boolean { return this.store.deleteSecret(projectId, checkSecretName(name)) }

  has(projectId: string, name: string): boolean { return this.store.secretValue(projectId, name) !== undefined }

  /** The plain value (runner only). */
  reveal(projectId: string, name: string): string {
    const stored = this.store.secretValue(projectId, name)
    if (stored === undefined) throw new SepareError(422, 'secret_missing', `Secret ${name} is not set in this project`, { hint: `Set it: PUT /v1/projects/${projectId}/automation-secrets/${name} { "value": "…" } (Automations → Secrets in the Studio)` })
    if (!isEncrypted(stored)) return stored
    try { return decryptSecret(stored) } catch {
      throw new SepareError(500, 'secret_unreadable', `Secret ${name} cannot be decrypted (was SEPARE_SECRET_KEY changed or removed?)`, { hint: `Set it again: PUT /v1/projects/${projectId}/automation-secrets/${name}` })
    }
  }
}

/** Every secret name a definition references ({ "secret": "NAME" } anywhere in step values). */
export function secretNames(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) secretNames(x, out)
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (typeof o.secret === 'string' && Object.keys(o).length === 1) out.add(o.secret)
    else for (const x of Object.values(o)) secretNames(x, out)
  }
  return out
}
