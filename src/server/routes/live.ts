// TES-008: Live content API. `GET /p/:pid/v1/data/live/:dataset` is a Server-Sent Events stream of change events
// (cache tags and document ids, never content). Auth is the query endpoint's: anonymous callers get the published
// perspective of public datasets; drafts/raw need content:read. Events are filtered per subscriber (private types,
// read scopes); see src/live/index.ts for the event and docs/reference/http-api/querying.md#live-content for the contract.
//
// The stream itself (frames, slot, maximum age, slow readers, heartbeat) is src/server/sse.ts. Analytics records the
// request once, when the stream opens; the firewall evaluates it like any other request.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import type { Principal } from '../../auth/permissions.ts'
import type { Ctx } from '../../content/service.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { live, eventFor, liveAccess, liveCapKey, liveSignature, type LiveView, type LiveRecord, LIVE_LIMITS } from '../../live/index.ts'
import { clientIp } from '../../identity/request.ts'
import { networkKey } from '../../lib/rate-limit.ts' // TES-598: IPv6 by /64
import { projectTag } from '../../cache/tags.ts' // R-07
import { principalRecheck, sseStream } from '../sse.ts'
import { presence, presenceAccess, PRESENCE, type PresenceEntry } from '../../live/presence.ts' // TES-434
import { principalKey } from '../../auth/permissions.ts'
import { badRequest } from '../../lib/errors.ts'

/** Connection-cap key: the token, user or agent credential; anonymous callers by client IP (shared with wait_for_changes). */
const capKey = (c: Context<Env>, p: Principal): string => liveCapKey(p, p.kind === 'anonymous' ? networkKey(clientIp(c)) : null)

export function registerLive(http: Http, app: App, h: Helpers) {
  http.get('/p/:pid/:ver/data/live/:dataset', (c) => {
    const ctx: Ctx = h.pctx(c)
    const { project, ds } = ctx
    const principal = c.get('principal')
    const q = c.req.query()
    const perspective = liveAccess(ctx, q.perspective ?? (h.bool(q.includeDrafts) ? 'drafts' : 'published'))
    // TES-434: `presence=1` adds presence events for the documents this tab is in; `presence=dataset` also the people in
    // every other document of the dataset the caller may read (document lists). `session` (the tab's presence session)
    // ends the tab's presence when its last stream closes. Both need a principal that may see presence (members and
    // agents with content:read). Checked before a connection slot is taken: a refused request must never hold one
    // (security review, W-E).
    const presenceMode = q.presence === 'dataset' ? 'dataset' : h.bool(q.presence) ? 'document' : null
    const withPresence = presenceMode !== null
    if (withPresence) presenceAccess(ctx)
    const session = withPresence && typeof q.session === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(q.session) ? q.session : null
    // The presence service listens for other processes' changes (Postgres) from its first use, with this dataset's
    // presence as the baseline.
    if (withPresence) presence(app).watch(project.id, ds.id)
    const hub = live(app)
    const key = capKey(c, principal)
    const slot = hub.admit(key)
    if (!slot) {
      throw new SepareError(429, 'too_many_connections', 'Too many open live connections for this client', {
        details: { limit: hub.options.maxPerClient }, hint: 'Share one connection per browser tab or server process, and close streams you no longer read', headers: { 'Retry-After': '10' },
      })
    }
    // Anything that throws before the stream owns the slot gives it back (release is safe to call twice).
    try {
    // Credentials are checked again on every ping: a revoked token or ended session closes the stream. Anonymous
    // readers have none to check.
    const current = principalRecheck(app, c, (p) => p)
    const view: LiveView = { ctx, perspective }
    const lastEventId = c.req.header('last-event-id') ?? q.lastEventId ?? null
    // TES-283: the project's preview secret signs change and restart events (read per event, so a rotated
    // secret applies at once), so a website's public revalidation action can check where the tags came from.
    const secret = () => app.admin.project(project.id)?.settings.preview?.secret || null
    return sseStream(c, {
      slot, maxAgeMs: hub.options.maxAgeMs,
      maxBacklogBytes: LIVE_LIMITS.maxBacklogKb * 1024, // WS-Y (Y-11)
      closeEvent: 'reconnect',
      check: () => {
        const pr = current()
        if (!pr) return false
        view.ctx = { project, ds, access: app.identity.access(pr, project.id) }
        try { liveAccess(view.ctx, perspective) } catch { return 'forbidden' }
        return true
      },
      open: (sink) => {
        const deliver = (r: LiveRecord) => {
          const ev = eventFor(app, view, r)
          if (!ev) return
          const sk = secret()
          if (sk) ev.sig = liveSignature(sk, ev)
          sink.send(null, ev, ev.id); hub.stats.delivered++
        }
        const owner = session ? principalKey(principal) : null
        // TES-434: presence events (`event: presence`) for streams that ask for them, filtered per document like a read.
        // A document this stream's tab is in (its session has a live row there): the whole list, paths and selections
        // included. With presence=dataset, any other document the caller may read: who is there (no paths, no
        // selections), and only when that changes (`scope: "dataset"`), for avatars in document lists.
        const listed = new Map<string, string>()
        const pres = withPresence ? {
          presence: (documentId: string, entries: (mine: string | undefined) => unknown[], sessions: ReadonlySet<string>) => {
            const inDoc = !!owner && !!session && sessions.has(`${owner}\0${session}`)
            if (!inDoc && presenceMode !== 'dataset') return
            try { presenceAccess(view.ctx) } catch { return }
            if (!presence(app).documentFor(view.ctx, documentId)) return
            const mine = principalKey(view.ctx.access.principal) ?? undefined
            const at = new Date().toISOString()
            if (inDoc) { sink.send('presence', { type: 'presence', documentId, presence: entries(mine), at }); return }
            const people = (entries(mine) as PresenceEntry[]).map((e) => ({ session: e.session, kind: e.kind, id: e.id, name: e.name, path: null, state: e.state, at: e.at, ...(e.self ? { self: true } : {}) }))
            // The same people again is no news; an empty list always is (the stream may have been seeded by a GET).
            const sig = people.map((e) => `${e.kind}:${e.id}:${e.session}`).sort().join('|')
            if (sig && listed.get(documentId) === sig) return
            if (sig) { if (listed.size >= 5000) listed.clear(); listed.set(documentId, sig) } else listed.delete(documentId)
            sink.send('presence', { type: 'presence', scope: 'dataset', documentId, presence: people, at })
          },
        } : {}
        const unsub = hub.subscribe({ datasetId: ds.id, projectId: project.id, dataset: ds.name, key, push: deliver, beat: sink.beat, close: sink.close, ...pres })
        if (owner && session) presence(app).streamOpened(owner, session)
        const unsubscribe = () => { unsub(); if (owner && session) presence(app).streamClosed(view.ctx, owner, session) }
        sink.send('welcome', { type: 'welcome', projectId: project.id, dataset: ds.name, perspective, lastEventId: hub.head(ds.id), at: new Date().toISOString(),
          pingSeconds: hub.options.pingMs / 1000 })
        const resume = hub.since(ds.id, lastEventId)
        if (resume.kind === 'restart') {
          const ev = { type: 'restart' as const, reason: resume.reason, lastEventId: hub.head(ds.id), at: new Date().toISOString(), tags: [projectTag(project.id)] } // R-07: the project's root tag
          const sk = secret()
          sink.send('restart', sk ? { ...ev, sig: liveSignature(sk, ev) } : ev)
        }
        else if (resume.kind === 'replay') for (const r of resume.records) deliver(r)
        return unsubscribe
      },
    })
    } catch (e) { slot.release(); throw e }
  })

  // TES-434: presence (src/live/presence.ts). POST announces the caller in a document (or leaves it), GET reads it.
  //   POST /p/:pid/v1/data/presence/:dataset  { session, documentId, path?, state?: "viewing" | "editing", selection? } → { documentId, presence, heartbeatSeconds, ttlSeconds }
  //   POST …                                  { session, leave: true, documentId? }                         → { left }
  //   GET  /p/:pid/v1/data/presence/:dataset?documentId=<id>&session=<tab>?                                → { documentId, presence }
  //   GET  /p/:pid/v1/data/presence/:dataset?session=<tab>?                                               → { documents: [{ documentId, type, presence }] }
  http.post('/p/:pid/:ver/data/presence/:dataset', { uncounted: true }, async (c) => {
    const ctx: Ctx = h.pctx(c)
    const b = await h.body(c)
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Body: { "session": "<tab id>", "documentId": "<id>", "path"?: "title", "state"?: "viewing" | "editing", "selection"?: { "anchor", "focus" } } or { "session", "leave": true, "documentId"? }')
    c.header('Cache-Control', 'private, no-store')
    if (b.leave === true) return c.json(presence(app).leave(ctx, b))
    return c.json({ ...presence(app).heartbeat(ctx, b), heartbeatSeconds: PRESENCE.heartbeatSeconds, ttlSeconds: PRESENCE.ttlSeconds })
  })
  http.get('/p/:pid/:ver/data/presence/:dataset', { uncounted: true }, (c) => {
    const ctx: Ctx = h.pctx(c)
    c.header('Cache-Control', 'private, no-store')
    // Paths and carets only where the caller's `session` is (as on the live stream); who is there everywhere.
    const id = c.req.query('documentId')
    const session = c.req.query('session')
    if (id) return c.json({ documentId: id.replace(/^drafts\./, ''), presence: presence(app).list(ctx, id, { session }) })
    return c.json({ documents: presence(app).listDataset(ctx, session) })
  })
}
