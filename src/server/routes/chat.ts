// TES-833: the chat app of the notifications module (src/chat/).
//
//   GET    /v1/projects/:pid/chat-connections              { connections } (project admins)
//   POST   /v1/projects/:pid/chat-connections              create { platform, name, dataset, enabled, sharedSpaces, + the platform's fields } (?dryRun)
//   PATCH  /v1/projects/:pid/chat-connections/:id          change (absent fields keep their value; null removes a credential) (?dryRun)
//   DELETE /v1/projects/:pid/chat-connections/:id          delete (people's linked accounts stay; its threads go)
//   POST   /v1/projects/:pid/chat-connections/:id/test     check the credentials; { space } also posts a test message there
//   POST   /p/:pid/:ver/chat/:id/events                    the platform's events: no Separe credential, the platform's
//                                                          signature (verified by the connection's adapter)
//   POST   /v1/auth/chat-link-codes                        a one-time code for the person's chat account (shown once); { connectionId }: for that app
//   GET    /v1/auth/chat-links                             the person's linked chat accounts, and the apps they can link to (core: always reachable)
//   DELETE /v1/auth/chat-links/:id                         unlink one (core)
//
// The module gate (404 module_disabled) covers the project routes, the events route and the link codes; the last two
// also need the AI module, and are refused while the chat app is paused (409 notifications_paused). A person's links are
// core, so anyone can always see and remove them.
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'
import { dryRunOf, objectBody } from './shared.ts'
import { SepareError } from '../../lib/errors.ts'
import { chat, MAX_EVENT_BYTES } from '../../chat/service.ts'
import { requireChat } from '../../notifications/pause.ts'

export function registerChat(http: Http, app: App, h: Helpers) {
  const svc = () => chat(app)
  const admin = (c: Parameters<Helpers['userOf']>[0]) => { const a = h.access(c, c.req.param('pid')!); h.need(a, 'admin'); return a }

  http.get('/v1/projects/:pid/chat-connections', (c) => { const a = admin(c); return c.json({ connections: svc().connections(a.projectId) }) })
  http.post('/v1/projects/:pid/chat-connections', { dryRun: true }, async (c) => {
    const a = admin(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    return c.json(await svc().upsert(a, null, rest, dry), dry ? 200 : 201)
  })
  http.patch('/v1/projects/:pid/chat-connections/:id', { dryRun: true }, async (c) => {
    const a = admin(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    return c.json(await svc().upsert(a, c.req.param('id')!, rest, dry))
  })
  http.delete('/v1/projects/:pid/chat-connections/:id', (c) => { const a = admin(c); return c.json(svc().remove(a, c.req.param('id')!)) })
  http.post('/v1/projects/:pid/chat-connections/:id/test', async (c) => { const a = admin(c); return c.json(await svc().test(a, c.req.param('id')!, await objectBody(h, c))) })

  // The platform's events. Authorization carries the platform's token, not a Separe credential (src/server/http.ts
  // lets it through for this path only); the connection's adapter verifies it before the body is used.
  http.post('/p/:pid/:ver/chat/:id/events', { ownCredential: true }, async (c) => {
    const pid = c.req.param('pid')!
    app.project(pid)
    requireChat(app, pid)
    // TES-915: the size is refused after the platform is verified, so the answer does not tell a real project from an unknown one.
    let tooLarge = Number(c.req.header('content-length') ?? 0) > MAX_EVENT_BYTES
    // Read no more than the limit, whatever the request says about its size.
    const chunks: Uint8Array[] = []
    let size = 0
    if (!tooLarge && c.req.raw.body) for await (const chunk of c.req.raw.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      if ((tooLarge = size > MAX_EVENT_BYTES)) break
      chunks.push(chunk)
    }
    const headers = Object.fromEntries(['x-slack-request-timestamp', 'x-slack-signature'].map((k) => [k, c.req.header(k)]))
    const answer = await svc().receive(pid, c.req.param('id')!, { authorization: c.req.header('authorization'), raw: tooLarge ? '' : Buffer.concat(chunks).toString('utf8'), tooLarge, headers })
    c.header('Cache-Control', 'no-store')
    return c.json(answer ?? {})
  })

  // A person's chat accounts. A code proves the person when they send it to the app from their chat account.
  const person = (c: Parameters<Helpers['userOf']>[0]) => {
    const p = c.get('principal')
    if (p.kind === 'user' && p.seeAs) throw new SepareError(403, 'forbidden', 'Not while you see the Studio as someone else', { hint: 'Leave "see as" first' })
    return h.userOf(c)
  }
  http.post('/v1/auth/chat-link-codes', async (c) => { const user = person(c); requireChat(app, null)
    const b = await objectBody(h, c)
    if (b.connectionId !== undefined && b.connectionId !== null && typeof b.connectionId !== 'string') throw new SepareError(400, 'bad_request', 'connectionId is the id of a chat app', { details: { field: 'connectionId' }, hint: 'GET /v1/auth/chat-links lists the chat apps of your projects (apps)' })
    return c.json(svc().linkCode(user, (b.connectionId as string | null | undefined) || null), 201)
  })
  http.get('/v1/auth/chat-links', { module: 'core' }, (c) => { const user = person(c); return c.json({ links: svc().links(user), apps: svc().appsOf(user) }) })
  http.delete('/v1/auth/chat-links/:id', { module: 'core' }, (c) => c.json(svc().unlink(person(c), c.req.param('id')!)))
}
