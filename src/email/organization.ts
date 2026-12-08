// 0.22 (WS-GG, TES-333): an email transport per organization, between the server's (Server admin › Email, src/email/instance.ts)
// and each project's (Settings › Email, src/email/settings.ts). An agency sets SMTP or a provider once for all its projects.
//
// Precedence for a project's mail (src/email/service.ts resolve):
//   1. the project's own provider (anything but "inherit");
//   2. "inherit": the organization's transport, when the organization has one (and it is not locked, see below);
//   3. otherwise the server's transport.
// Account emails (password resets, email changes, security notices, project invitations) always use the server's
// transport. One exception: invitations to an organization go through the organization's transport and sender, so
// they come from the agency's own domain; an organization administrator who controls that transport can already
// invite anyone and copy invitation links, so seeing them on their own mail server gives them nothing new. A transport
// that cannot be built (missing module, undecryptable credential) falls back to the server's for invitations.
//
// Lock: Server admin › Email › Organization transports off (the instance setting email.organizations, TES-655) turns organization transports off for the whole server (409
// organization_email_locked; stored ones are not used): every organization then sends through Server admin › Email.
//
// SSRF: organization administrators are not instance admins. Their SMTP hosts follow the project rule: public
// addresses only (literal private addresses and localhost are refused when saved, and every connection goes through
// guardedLookup), unless SEPARE_ALLOW_PRIVATE_NETWORK allows private networks. Server admin › Email allows private relays.
import { isIP } from 'node:net'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { isObj } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'
import { allowPrivateNetwork, guardedLookup, isPrivateAddress } from '../lib/outbound.ts'
import { type EmailTransport, EmailSendError, API_TRANSPORTS, deliversVia } from './mailer.ts'
import { sealSecrets, type StoredSecrets } from '../lib/secrets.ts'
import { senderProvenAt } from './store.ts'
import {
  type InstanceEmailSettings, type NetOptions, type PutResult, applyInstancePatch, buildTransport, defaultSettings, describeInstanceSecrets,
  missingFor, plainSecrets, senderOf, verifyTransport, withInstanceDefaults, INSTANCE_SECRET_FIELDS, KIND_LABEL,
} from './instance.ts'

const ORGANIZATION_KINDS = ['smtp', ...API_TRANSPORTS] as const
type OrganizationKind = (typeof ORGANIZATION_KINDS)[number]
const WHERE = 'Organization settings › Email'

// ------------------------------------------------------------------------------------------------ lock
/** TES-655: the instance setting (Server admin › Email): false turns organization transports off. */
export const ORGANIZATION_TRANSPORTS_KEY = 'email.organizations'
/** May organizations send through their own transport? (default yes) */
export const organizationTransportsAllowed = (app: App): boolean => app.admin.settings.get<boolean>(ORGANIZATION_TRANSPORTS_KEY) !== false
/** Turn organization transports on or off for the whole server (only "off" is stored). */
export function setOrganizationTransports(app: App, allowed: boolean) { app.admin.settings.set(ORGANIZATION_TRANSPORTS_KEY, allowed ? null : false) }

/** Why organizations cannot have their own transport (null = they can): an instance admin turned them off. */
export function organizationEmailLock(app: App): { reason: 'off' } | null {
  return organizationTransportsAllowed(app) ? null : { reason: 'off' }
}

const organizationEmailLocked = () => new SepareError(409, 'organization_email_locked', 'Organization email transports are turned off on this server', {
  details: { reason: 'off' }, hint: 'Projects use the server\'s transport (or their own in Settings › Email). An instance admin can allow organization transports again in Server admin › Email (update_settings { scope: "instance", section: "email", value: { organizations: true } })',
})

// ------------------------------------------------------------------------------------------------ storage
interface StoredOrganizationEmail { settings: InstanceEmailSettings; secrets: StoredSecrets; updatedAt: string; updatedBy: string | null }

function readOrganizationEmail(app: App, organizationId: string): StoredOrganizationEmail | null {
  const r = stmt(app.admin.db, 'SELECT settings, secrets, updated_at, updated_by FROM organization_email WHERE organization_id = ?').get(organizationId) as Record<string, any> | undefined
  if (!r) return null
  const parse = (v: unknown) => { try { return typeof v === 'string' && v ? JSON.parse(v) : null } catch { return null } }
  const secrets = parse(r.secrets)
  return { settings: withInstanceDefaults(parse(r.settings), 'smtp'), secrets: isObj(secrets) ? secrets as StoredSecrets : {}, updatedAt: String(r.updated_at), updatedBy: r.updated_by ?? null }
}
function writeOrganizationEmail(app: App, organizationId: string, v: StoredOrganizationEmail | null) {
  if (!v) { stmt(app.admin.db, 'DELETE FROM organization_email WHERE organization_id = ?').run(organizationId); return }
  stmt(app.admin.db, `INSERT INTO organization_email (organization_id, settings, secrets, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT (organization_id) DO UPDATE SET settings = excluded.settings, secrets = excluded.secrets, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(organizationId, JSON.stringify(v.settings), JSON.stringify(v.secrets), v.updatedBy, v.updatedAt)
}

// ------------------------------------------------------------------------------------------------ SSRF
const isLocalName = (h: string) => h === 'localhost' || h.endsWith('.localhost')
/** The DNS lookup organization SMTP connections use: the SSRF guard unless private networks are allowed. */
export function organizationNet(app: App): NetOptions & { allowPrivate: boolean } {
  const allowPrivate = allowPrivateNetwork(app.config.publicUrl)
  return { allowPrivate, ...(allowPrivate ? {} : { lookup: guardedLookup }) }
}
/** A literal private address or localhost (net.connect skips the lookup for IP literals, so they are checked here). */
function blockedSmtpHost(app: App, host: string | null): boolean {
  if (!host || organizationNet(app).allowPrivate) return false
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  return (isIP(bare) !== 0 && isPrivateAddress(bare)) || isLocalName(bare)
}
const hostBlocked = (host: string) => new SepareError(422, 'email_host_blocked', `The SMTP host ${host} is a private or loopback address`, {
  details: { field: 'smtp.host' }, hint: 'Organization transports send through public mail servers (like project transports). Self-hosted setups can allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1',
})

// ------------------------------------------------------------------------------------------------ resolution
/** An organization's transport as a send uses it. `problem` explains why it cannot send (the transport is then null). */
interface OrganizationTransport {
  organizationId: string
  organizationName: string
  kind: OrganizationKind
  host: string | null
  transport: EmailTransport | null
  problem?: EmailSendError
  from: string
  replyTo: string | null
}

/**
 * The organization's transport, or null when it has none (or organization transports are locked).
 */
export function organizationTransport(app: App, organizationId: string | null | undefined, o: { projectId?: string } = {}): OrganizationTransport | null {
  if (!organizationId || organizationEmailLock(app)) return null
  const stored = readOrganizationEmail(app, organizationId)
  if (!stored) return null
  const org = app.identity.orgs.get(organizationId)
  const s = stored.settings
  const base = { organizationId, organizationName: org?.name ?? organizationId, kind: s.kind as OrganizationKind, host: s.kind === 'smtp' ? s.smtp.host : null, from: senderOf(s), replyTo: s.replyTo }
  const fail = (problem: EmailSendError): OrganizationTransport => ({ ...base, transport: null, problem })
  if (s.kind === 'smtp' && blockedSmtpHost(app, s.smtp.host)) {
    return fail(new EmailSendError(`The organization's SMTP host ${s.smtp.host} is a private address`, { code: 'email_host_blocked', permanent: true, hint: 'Organization transports send through public mail servers. Self-hosted setups can allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1' }))
  }
  try {
    return { ...base, transport: buildTransport(s, plainSecrets(stored.secrets), organizationNet(app), WHERE) }
  } catch (e) {
    return fail(e instanceof EmailSendError ? e : new EmailSendError((e as Error).message, { code: 'email_not_configured', permanent: true }))
  }
}

/** "SMTP smtp.acme.com", "Resend", "Dev inbox". */
export function transportSummary(kind: string, host?: string | null): string {
  return `${KIND_LABEL[kind] ?? kind}${kind === 'smtp' && host ? ` ${host}` : ''}`
}

// ------------------------------------------------------------------------------------------------ validation
function invalid(field: string, message: string, hint?: string) {
  return new SepareError(422, 'invalid_email_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? 'GET /v1/organizations/<id>/email shows the current settings; docs/self-hosting/email.md explains each field' })
}

/** applyInstancePatch with the organization rules: SMTP or an API provider, a sender address, public SMTP hosts. */
function applyOrganizationPatch(app: App, current: InstanceEmailSettings, body: unknown) {
  let r: ReturnType<typeof applyInstancePatch>
  try { r = applyInstancePatch(current, body) } catch (e) {
    if (e instanceof SepareError && e.hint?.includes('/v1/instance/email')) e.hint = e.hint.replace('GET /v1/instance/email', 'GET /v1/organizations/<id>/email')
    throw e
  }
  if (!(ORGANIZATION_KINDS as readonly string[]).includes(r.settings.kind)) throw invalid('kind', `must be one of ${ORGANIZATION_KINDS.join(', ')}`, 'Organizations send through SMTP or an API provider. To stop using the organization transport, remove it (DELETE /v1/organizations/<id>/email)')
  if (r.settings.kind === 'smtp' && r.settings.smtp.host && blockedSmtpHost(app, r.settings.smtp.host)) throw hostBlocked(r.settings.smtp.host)
  return r
}

// ------------------------------------------------------------------------------------------------ the API
export interface OrganizationEmailProject { id: string; name: string; provider: string; uses: 'organization' | 'project' | 'server' }

/** GET /v1/organizations/:oid/email (organization administrators). */
export function organizationEmailView(app: App, organizationId: string, o: { projects: OrganizationEmailProject[]; log: Record<string, number> }) {
  const org = app.identity.orgs.get(organizationId)
  const lock = organizationEmailLock(app)
  const stored = readOrganizationEmail(app, organizationId)
  const t = organizationTransport(app, organizationId)
  const mailer = app.identity.mailer
  const server = { transport: mailer.transport.name, label: transportSummary(mailer.transport.name), from: mailer.from, delivers: mailer.delivers, source: mailer.origin }
  const net = organizationNet(app)
  return {
    source: stored ? 'stored' as const : 'none' as const,
    locked: !!lock,
    lock,
    settings: stored?.settings ?? defaultSettings('smtp'),
    secrets: describeInstanceSecrets(stored?.secrets ?? {}),
    /** What the organization's projects on "inherit" (and its invitations) send through now. */
    effective: t
      ? { level: 'organization' as const, transport: t.kind, label: `Organization: ${t.organizationName} (${transportSummary(t.kind, t.host)})`, from: t.from, replyTo: t.replyTo, delivers: deliversVia(t.kind), ready: !t.problem }
      : { level: 'server' as const, transport: server.transport, label: `Server default (${server.label})`, from: server.from, replyTo: mailer.replyTo, delivers: server.delivers, ready: true },
    problem: t?.problem ? { code: t.problem.code, message: t.problem.message, hint: t.problem.hint ?? null } : null,
    server,
    /** Organization invitations use the organization's transport and sender when it has one; other account emails always use the server's. */
    invitations: { level: t && !t.problem ? 'organization' as const : 'server' as const },
    kinds: ORGANIZATION_KINDS.map((id) => ({ id, label: KIND_LABEL[id], api: API_TRANSPORTS.includes(id) })),
    privateNetwork: net.allowPrivate,
    projects: o.projects,
    log: o.log,
    suspended: !!org?.suspendedAt,
    updatedAt: stored?.updatedAt ?? null,
    updatedBy: stored?.updatedBy ?? null,
  }
}

/** Validate, optionally verify, and (unless dryRun) store a change. */
export async function putOrganizationEmail(app: App, organizationId: string, body: Record<string, unknown>, o: { dryRun: boolean; verify: boolean; by: string | null }): Promise<PutResult> {
  const lock = organizationEmailLock(app)
  if (lock) throw organizationEmailLocked()
  const stored = readOrganizationEmail(app, organizationId)
  const current = stored?.settings ?? defaultSettings('smtp')
  const { settings, secrets, fields } = applyOrganizationPatch(app, current, body)
  const kept = Object.fromEntries(Object.entries(stored?.secrets ?? {}).filter(([k]) => secrets[k] !== null && !(k in secrets)))
  let plain: Record<string, string>
  try { plain = plainSecrets(kept) } catch (e) { throw new SepareError(422, 'invalid_email_settings', (e as Error).message, { details: { field: 'secrets' }, hint: 'Enter the credential again (it was saved with another SEPARE_SECRET_KEY)' }) }
  for (const [k, v] of Object.entries(secrets)) if (typeof v === 'string') plain[k] = v
  const missing = missingFor(settings, plain)
  if (!settings.fromAddress && !missing.includes('fromAddress')) missing.push('fromAddress') // organizations always name their sender
  if (missing.length) throw new SepareError(422, 'invalid_email_settings', `The ${KIND_LABEL[settings.kind]} settings are incomplete: ${missing.join(', ')}`, { details: { field: missing[0], missing }, hint: `Set ${missing.join(', ')}; the organization's projects and invitations need a complete setting and a sender address` })
  const net = organizationNet(app)
  const transport = buildTransport(settings, plain, net, WHERE)
  const sealed = o.dryRun ? null : sealSecrets(stored?.secrets ?? {}, secrets, nowIso())
  const verify = o.verify ? await verifyTransport(settings, plain, net, (d) => senderProvenAt(app.admin.db, { level: 'organization', organizationId }, settings.kind, d)) : null
  if (sealed) {
    const used = new Set(INSTANCE_SECRET_FIELDS[settings.kind]?.map((f) => `${settings.kind}.${f}`) ?? [])
    writeOrganizationEmail(app, organizationId, { settings, secrets: Object.fromEntries(Object.entries(sealed).filter(([k]) => used.has(k))), updatedAt: nowIso(), updatedBy: o.by })
  }
  return { settings, secrets, fields, transport, from: senderOf(settings), replyTo: settings.replyTo, verify, saved: !!sealed }
}

/** DELETE /v1/organizations/:oid/email: the organization's projects go back to the server's transport. */
export function resetOrganizationEmail(app: App, organizationId: string): boolean {
  const had = !!readOrganizationEmail(app, organizationId)
  writeOrganizationEmail(app, organizationId, null)
  return had
}
