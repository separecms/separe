// TES-430: server backups (Server admin › Services › Backups). Instance admins only. TES-441: Restore from the Studio (review, then a restore the
// server applies at its next start); the CLI keeps `separe-server backup server restore` for new servers and disasters.
// MCP: src/mcp/tools/backups.ts. Guide: docs/self-hosting/server-backups.md.
import { deleteKept, keptView } from '../../backups/kept.ts'
import { assertPerson, keptRequest } from './organization-backups.ts'
import { Readable } from 'node:stream'
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { instancePermissions } from '../../auth/permissions.ts'
import { serverBackups } from '../../backups/service.ts'
import { studioRestore } from '../../backups/studio-restore.ts'
import { requireStepUp } from '../../auth/step-up.ts' // TES-537
import { secretKeyMaterial } from '../../lib/secrets.ts'
import { historyPaging, type RunKind, type RunStatus } from '../../backups/store.ts'

const KINDS = ['server', 'project']
const STATUSES = ['running', 'ok', 'error', 'skipped']

/** Fields of the backup views that name a person (an email, a user id or a name). */
const PERSON_KEYS = new Set(['actor', 'actorName', 'by', 'requestedBy', 'confirmedBy', 'startedBy', 'updatedBy', 'createdBy'])
/** TES-528: a copy without the people: their fields become null at any depth. */
function withoutPeople(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(withoutPeople)
  if (!x || typeof x !== 'object') return x
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, PERSON_KEYS.has(k) ? null : withoutPeople(v)]))
}

/** The query of a backup history (kind, project, status, source, from, to and the paging), checked: the server's and an organization's (TES-925). */
export function historyFilter(q: Record<string, string | undefined>): Parameters<ReturnType<typeof serverBackups>['history']>[0] {
  if (q.kind && !KINDS.includes(q.kind)) throw new SepareError(400, 'bad_request', `kind must be ${KINDS.join(' or ')}`)
  if (q.status && !STATUSES.includes(q.status)) throw new SepareError(400, 'bad_request', `status must be one of ${STATUSES.join(', ')}`)
  for (const k of ['from', 'to'] as const) if (q[k] && Number.isNaN(Date.parse(q[k]))) throw new SepareError(400, 'bad_request', `${k} must be a date (2026-11-01 or an ISO time)`)
  const paging = historyPaging(q) // TES-539
  return { kind: q.kind as RunKind | undefined, projectId: q.project || undefined, status: q.status as RunStatus | undefined, source: q.source || undefined,
    from: q.from ? new Date(q.from).toISOString() : undefined, to: q.to ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(q.to) ? `${q.to}T23:59:59.999Z` : q.to).toISOString() : undefined, paging }
}

export function registerBackups(http: Http, app: App, h: Helpers) {
  const B = '/v1/instance/backups'
  const svc = () => serverBackups(app)
  const admin = (c: Parameters<Helpers['instanceAdmin']>[0]) => { const u = h.instanceAdmin(c); c.header('Cache-Control', 'no-store'); return u }
  /**
   * TES-475: status and lists (no download, verify, restore or settings): also `ops` instance tokens. TES-528 (TES-498):
   * they see no personal data, so `out` drops who ran, verified or turned off a backup for them.
   */
  const ops = (c: Parameters<Helpers['instanceAdmin']>[0]) => {
    const people = instancePermissions(h.instanceOps(c)).has('instance:admin')
    c.header('Cache-Control', 'no-store')
    return <T>(x: T): T => (people ? x : withoutPeople(x) as T)
  }

  http.get(B, (c) => c.json(ops(c)(svc().view())))

  // TES-537 (second review): where the secret key goes is a person's decision. Encryption and including the key, the
  // targets of archives that carry it, and a manual run that sends it off the server need a step-up confirmation;
  // agents may change the rest (their MCP tools), and targets and runs while no archive carries the key.
  const carriesKey = () => { const s = svc().settings(); return s.encrypt && s.includeSecretKey && !!secretKeyMaterial() }
  const KEY_SETTINGS = ['encrypt', 'encryption', 'includeSecretKey']
  const PROOF = ['currentPassword', 'code', 'recoveryCode']
  const withoutProof = (b: Record<string, unknown>) => Object.fromEntries(Object.entries(b).filter(([k]) => !PROOF.includes(k)))
  http.patch(`${B}/settings`, async (c) => { // TES-517: PATCH merges (only the fields given change)
    const u = admin(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (KEY_SETTINGS.some((k) => k in b)) await requireStepUp(c, app, h, u, b, { always: true }) // TES-693: where the secret key goes always asks
    const r = svc().updateSettings(withoutProof(b), u.email)
    return c.json(r)
  })
  // What a retention would keep and delete at the next prune (before saving it).
  http.post(`${B}/settings/preview`, { reads: true }, async (c) => {
    admin(c)
    const b = await h.body<{ retention?: unknown }>(c)
    const retention = b.retention === undefined ? undefined : (await import('../../backups/service.ts')).normalizeSettings({}, { retention: b.retention }).retention
    return c.json(svc().prunePlan(retention, true))
  })

  // ---------------------------------------------------------------- targets
  http.get(`${B}/targets`, (c) => { admin(c); return c.json({ targets: svc().publicTargets() }) })
  http.post(`${B}/targets`, async (c) => {
    const u = admin(c)
    const b = await h.body<Record<string, unknown>>(c)
    await requireStepUp(c, app, h, u, b, { agents: carriesKey() ? 'refuse' : 'allow', always: carriesKey() }) // TES-693: a target that receives the secret key always asks
    const target = svc().createTarget(withoutProof(b))
    app.activity.record({ action: 'backups.target.create', actor: c.get('principal'), details: { id: target.id, kind: target.kind, by: u.email } })
    return c.json({ target }, 201)
  })
  http.patch(`${B}/targets/:id`, async (c) => {
    const u = admin(c)
    const b = await h.body<Record<string, unknown>>(c)
    await requireStepUp(c, app, h, u, b, { agents: carriesKey() ? 'refuse' : 'allow', always: carriesKey() }) // TES-693: a target that receives the secret key always asks
    const target = svc().updateTarget(c.req.param('id'), withoutProof(b))
    app.activity.record({ action: 'backups.target.update', actor: c.get('principal'), details: { id: c.req.param('id') } })
    return c.json({ target })
  })
  http.delete(`${B}/targets/:id`, (c) => {
    admin(c)
    svc().deleteTarget(c.req.param('id'))
    app.activity.record({ action: 'backups.target.delete', actor: c.get('principal'), details: { id: c.req.param('id') } })
    return c.json({ ok: true })
  })
  http.post(`${B}/targets/:id/test`, async (c) => { admin(c); return c.json(await svc().testTarget(c.req.param('id'))) })

  // ---------------------------------------------------------------- run, archives
  http.post(`${B}/run`, async (c) => {
    const u = admin(c)
    if (carriesKey() && svc().settings().targets.some((t) => t.enabled)) await requireStepUp(c, app, h, u, await h.body<Record<string, unknown>>(c))
    const { run } = await svc().run({ source: 'manual', actor: u.email })
    return c.json({ run: { id: run.id, status: run.status, startedAt: run.startedAt }, progress: svc().progress }, 202)
  })
  http.get(`${B}/archives`, (c) => c.json(ops(c)({ archives: svc().archives() })))
  http.post(`${B}/archives/:id/verify`, async (c) => { const u = admin(c); return c.json(await svc().verify(c.req.param('id'), u.email)) })
  http.delete(`${B}/archives/:id`, async (c) => {
    admin(c)
    const r = await svc().delete(c.req.param('id'))
    app.activity.record({ action: 'backups.server.delete', actor: c.get('principal'), details: { id: r.id } })
    return c.json(r)
  })
  // A one-time download link (5 minutes). TES-537: an archive with the secret key needs a step-up confirmation by a
  // person (the same as a restore; `password` is still read as currentPassword).
  http.post(`${B}/archives/:id/download`, async (c) => {
    const u = admin(c)
    const id = c.req.param('id')
    const b = await h.body<Record<string, unknown>>(c)
    if (svc().containsSecretKey(id)) await requireStepUp(c, app, h, u, { ...b, currentPassword: b.currentPassword ?? b.password }, { always: true }) // TES-693: always asks
    const t = svc().downloadTicket(id, u.id)
    app.activity.record({ action: 'backups.server.download', actor: c.get('principal'), details: { id, secretKey: svc().containsSecretKey(id) } })
    return c.json(t)
  })
  http.get(`${B}/archives/:id/file`, async (c) => {
    const u = admin(c)
    const d = await svc().download(c.req.param('id'), c.req.query('ticket') ?? '', u.id)
    const stream = d.stream
    stream.on('close', d.cleanup)
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(d.bytes), 'content-disposition': `attachment; filename="${d.file}"`, 'cache-control': 'no-store' } })
  })

  // ---------------------------------------------------------------- TES-441: restore from the Studio
  // Starting, cancelling and confirming a restore is for a person signed in to the Studio: never an API token, an agent
  // credential or an MCP tool (call_api dispatches in-process). The status is readable by every instance admin
  // principal (MCP get_server_backups { part: "restore" }). Design: src/backups/studio-restore.ts.
  const person = (c: Parameters<Helpers['instanceAdmin']>[0]) => {
    const u = admin(c)
    const p = c.get('principal')
    if (c.get('internal') || p.kind !== 'user' || p.agent) {
      throw new SepareError(403, 'people_only', 'Restoring a server backup is for a person signed in to the Studio', { hint: 'Restore in the Studio (Server admin › Backups, Restore… on an archive), or run `separe-server backup server restore` on the server. Agents can read GET /v1/instance/backups/restore' })
    }
    return u
  }
  http.get(`${B}/restore`, (c) => c.json(ops(c)(studioRestore(app).status())))
  http.post(`${B}/archives/:id/restore/review`, async (c) => {
    person(c)
    const b = await h.body<{ passphrase?: unknown }>(c)
    return c.json(await studioRestore(app).review(c.req.param('id'), b.passphrase))
  })
  http.post(`${B}/archives/:id/restore`, async (c) => {
    const u = person(c)
    const b = await h.body<Record<string, unknown>>(c)
    const r = studioRestore(app)
    const expected = r.confirmText
    if (typeof b.confirm !== 'string' || b.confirm.trim().toLowerCase() !== expected.toLowerCase()) {
      throw new SepareError(400, 'confirmation_required', `Type the server's address (${expected}) to confirm the restore`, { details: { expected }, hint: `Send confirm: "${expected}" with a step-up confirmation (currentPassword, code, or a confirmed session)` })
    }
    await requireStepUp(c, app, h, u, b, { always: true }) // TES-537: password, two-factor code, a confirmation link or a recent sign-in (TES-693: always asks)
    return c.json(r.start({ id: c.req.param('id'), user: u, passphrase: b.passphrase, mode: b.mode }), 202)
  })
  http.post(`${B}/restore/cancel`, (c) => { const u = person(c); return c.json(studioRestore(app).cancel(u)) })
  http.post(`${B}/restore/confirm`, (c) => { const u = person(c); return c.json(studioRestore(app).confirm(u)) })

  // ---------------------------------------------------------------- the hub
  http.get(`${B}/overview`, (c) => c.json(ops(c)(svc().overview())))
  http.put(`${B}/projects/:pid`, async (c) => {
    const u = admin(c)
    const b = await h.body<{ enabled?: unknown; reason?: unknown }>(c)
    if (typeof b.enabled !== 'boolean') throw new SepareError(400, 'bad_request', 'enabled must be true or false', { hint: '{ "enabled": false, "reason": "Archived client" }' })
    if (b.reason !== undefined && typeof b.reason !== 'string') throw new SepareError(400, 'bad_request', 'reason must be a string')
    return c.json(svc().setProjectBackups(c.req.param('pid'), b.enabled, b.reason as string | undefined, u.email))
  })
  http.get(`${B}/history`, (c) => {
    const out = ops(c)
    const q = c.req.query()
    return c.json(out(svc().history(historyFilter(q))))
  })
  // TES-925: the snapshots projects left when they were deleted for good, of every organization. The delete here is for
  // those no organization of the server has; an organization's go through its own route.
  http.get(`${B}/kept`, (c) => c.json(ops(c)(keptView(app))))
  http.delete(`${B}/kept/:projectId`, { dryRun: true }, async (c) => {
    admin(c)
    assertPerson(c)
    return c.json(await deleteKept(app, keptRequest(c, h, null)))
  })
  http.get(`${B}/usage`, (c) => c.json(ops(c)(svc().usage())))
}
