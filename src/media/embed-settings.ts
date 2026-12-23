// TES-388 (0.40): the Meta app token for Instagram and Facebook embeds. Meta's oEmbed answers without a token since
// June 2026, at lower rate limits; a token from an app with oEmbed Read ("<app id>|<client token>") lifts them.
//
// Where the token comes from, first match wins:
//   1. the project's own token (Settings › Media › Embeds and maps; PATCH /v1/projects/:pid/embed/settings)
//   2. the instance default (Server admin › Site address › Social embeds; PATCH /v1/instance/embed/settings, instance admins)
//   3. none: Meta is asked without a token
//
// Tokens are sealed with SEPARE_SECRET_KEY (AES-256-GCM, src/lib/secrets.ts), write-only (reads show whether one is
// set and its last four characters) and kept in the admin database's `meta` table (`instance.embeds`,
// `project.<id>.embeds`), never in project settings (which settings files and exports carry).
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { decryptSecret, isEncrypted } from '../lib/secrets.ts'
import { sealSecrets, secretState, type SecretState, type StoredSecrets } from '../lib/secrets.ts'

const INSTANCE_KEY = 'instance.embeds'
const projectKey = (pid: string) => `project.${pid}.embeds`

export type TokenSource = 'project' | 'instance' | 'none'
export type TokenState = SecretState

function read(app: App, key: string): StoredSecrets {
  const v = app.admin.settings.get(key)
  return isObj(v) ? { ...v } as StoredSecrets : {}
}
const write = (app: App, key: string, v: StoredSecrets) => app.admin.settings.set(key, Object.keys(v).length ? v : null)
const state = (s: StoredSecrets): TokenState => secretState(s, 'metaToken')
const open = (s: StoredSecrets): string | null => {
  const v = s.metaToken?.value
  if (!v) return null
  return isEncrypted(v) ? decryptSecret(v) : null
}

/** The token Instagram and Facebook embeds of a project use, and where it comes from. */
export function metaToken(app: App, projectId: string): { token: string | null; source: TokenSource } {
  const own = open(read(app, projectKey(projectId)))
  if (own) return { token: own, source: 'project' }
  const inst = open(read(app, INSTANCE_KEY))
  return inst ? { token: inst, source: 'instance' } : { token: null, source: 'none' }
}

/** A token as typed: "<app id>|<client token>" or an access token; no whitespace, 10–512 characters. */
function checkToken(v: unknown): string | null {
  if (v === null || v === '') return null
  if (typeof v !== 'string' || !/^\S{10,512}$/.test(v.trim())) {
    throw new SepareError(422, 'invalid_embed_settings', 'metaToken must be a string of 10 to 512 characters without spaces, or null to remove it', {
      details: { field: 'metaToken' }, hint: 'Use "<app id>|<client token>" from your Meta app (App settings › Advanced › Client token), or null to remove the token',
    })
  }
  return v.trim()
}

/** The settings as the API shows them (never the token). `instance` is shown to everyone who may read the project's. */
export function describeEmbedSettings(app: App, projectId: string) {
  return {
    meta: {
      project: state(read(app, projectKey(projectId))),
      instance: state(read(app, INSTANCE_KEY)),
      effective: metaSource(app, projectId),
      providers: ['instagram', 'facebook'],
    },
  }
}
const metaSource = (app: App, pid: string): TokenSource => {
  if (read(app, projectKey(pid)).metaToken) return 'project'
  return read(app, INSTANCE_KEY).metaToken ? 'instance' : 'none'
}

/** Sets or removes (null) the project's token. `dryRun` validates without saving. */
export function setProjectEmbedSettings(app: App, projectId: string, body: unknown, dryRun = false) {
  const token = parseBody(body)
  if (token !== undefined) {
    const next = sealSecrets(read(app, projectKey(projectId)), { metaToken: token })
    if (!dryRun) write(app, projectKey(projectId), next)
  }
  return { ...describeEmbedSettings(app, projectId), ...(dryRun ? { dryRun: true } : {}) }
}

export function describeInstanceEmbedSettings(app: App) {
  return { meta: { instance: state(read(app, INSTANCE_KEY)) } }
}

/** Sets or removes (null) the instance default token. */
export function setInstanceEmbedSettings(app: App, body: unknown, dryRun = false) {
  const token = parseBody(body)
  if (token !== undefined) {
    const next = sealSecrets(read(app, INSTANCE_KEY), { metaToken: token })
    if (!dryRun) write(app, INSTANCE_KEY, next)
  }
  return { ...describeInstanceEmbedSettings(app), ...(dryRun ? { dryRun: true } : {}) }
}

/** Forget a deleted project's token. */
export function dropProjectEmbedSettings(app: App, projectId: string) {
  try { write(app, projectKey(projectId), {}) } catch { /* nothing stored */ }
}

function parseBody(body: unknown): string | null | undefined {
  if (!isObj(body)) throw new SepareError(400, 'bad_request', 'Send { "metaToken": "<app id>|<client token>" } or { "metaToken": null }')
  const extra = Object.keys(body).filter((k) => k !== 'metaToken' && k !== 'dryRun')
  if (extra.length) throw new SepareError(422, 'invalid_embed_settings', `Unknown setting ${extra.join(', ')}`, { details: { field: extra[0] }, hint: 'The only setting is metaToken' })
  return 'metaToken' in body ? checkToken(body.metaToken) : undefined
}
