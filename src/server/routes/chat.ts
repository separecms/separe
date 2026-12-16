// TES-833: chat channels (the `chat` module, src/chat/).
//
//   GET    /v1/projects/:pid/chat-connections              { connections } (project admins)
//   POST   /v1/projects/:pid/chat-connections              create { platform, name, dataset, projectNumber, serviceAccountKey, enabled, sharedSpaces } (?dryRun)
//   PATCH  /v1/projects/:pid/chat-connections/:id          change (absent fields keep their value; serviceAccountKey: null removes the key) (?dryRun)
//   DELETE /v1/projects/:pid/chat-connections/:id          delete (people's linked accounts stay; its threads go)
//   POST   /v1/projects/:pid/chat-connections/:id/test     check the credentials; { space } also posts a test message there
//   POST   /p/:pid/:ver/chat/:id/events                    the platform's events: no Separe credential, the platform's
//                                                          signed token (verified by the connection's adapter)
//   POST   /v1/auth/chat-link-codes                        a one-time code for the person's chat account (shown once)
//   GET    /v1/auth/chat-links                             the person's linked chat accounts (core: always reachable)
//   DELETE /v1/auth/chat-links/:id                         unlink one (core)
//
// The module gate: the project routes, the events route and the link codes are gated in src/modules.ts (404
// module_disabled); a person's links are core, so anyone can always see and remove them.
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'
import { dryRunOf, objectBody } from './shared.ts'
import { SepareError } from '../../lib/errors.ts'
import { chat, MAX_EVENT_BYTES } from '../../chat/service.ts'

export function registerChat(http: Http, app: App, h: Helpers) {
  const svc = () => chat(app)
  const admin = (c: Parameters<Helpers['userOf']>[0]) => { const a = h.access(c, c.req.param('pid')!); h.need(a, 'admin'); return a }

  http.get('/v1/projects/:pid/chat-connections', (c) => { const a = admin(c); return c.json({ connections: svc().connections(a.projectId) }) })
  http.post('/v1/projects/:pid/chat-connections', async (c) => {
    const a = admin(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    return c.json(svc().upsert(a, null, rest, dry), dry ? 200 : 201)
  })
  http.patch('/v1/projects/:pid/chat-connections/:id', async (c) => {
    const a = admin(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    return c.json(svc().upsert(a, c.req.param('id')!, rest, dry))
  })
  http.delete('/v1/projects/:pid/chat-connections/:id', (c) => { const a = admin(c); return c.json(svc().remove(a, c.req.param('id')!)) })
  http.post('/v1/projects/:pid/chat-connections/:id/test', async (c) => { const a = admin(c); return c.json(await svc().test(a, c.req.param('id')!, await objectBody(h, c))) })

  // The platform's events. Authorization carries the platform's token, not a Separe credential (src/server/http.ts
  // lets it through for this path only); the connection's adapter verifies it before the body is used.
  http.post('/p/:pid/:ver/chat/:id/events', async (c) => {
    const pid = c.req.param('pid')!
    app.project(pid)
    const len = Number(c.req.header('content-length') ?? 0)
    if (len > MAX_EVENT_BYTES) throw new SepareError(413, 'payload_too_large', 'The event is too large', { hint: `At most ${MAX_EVENT_BYTES} bytes` })
    const buf = Buffer.from(await c.req.arrayBuffer())
    if (buf.length > MAX_EVENT_BYTES) throw new SepareError(413, 'payload_too_large', 'The event is too large', { hint: `At most ${MAX_EVENT_BYTES} bytes` })
    const answer = await svc().receive(pid, c.req.param('id')!, { authorization: c.req.header('authorization'), raw: buf.toString('utf8') })
    c.header('Cache-Control', 'no-store')
    return c.json(answer ?? {})
  })

  // A person's chat accounts. A code proves the person when they send it to the app from their chat account.
  const person = (c: Parameters<Helpers['userOf']>[0]) => {
    const p = c.get('principal')
    if (p.kind === 'user' && p.seeAs) throw new SepareError(403, 'forbidden', 'Not while you see the Studio as someone else', { hint: 'Leave "see as" first' })
    return h.userOf(c)
  }
  http.post('/v1/auth/chat-link-codes', (c) => c.json(svc().linkCode(person(c)), 201))
  http.get('/v1/auth/chat-links', (c) => c.json({ links: svc().links(person(c)) }))
  http.delete('/v1/auth/chat-links/:id', (c) => c.json(svc().unlink(person(c), c.req.param('id')!)))
}
