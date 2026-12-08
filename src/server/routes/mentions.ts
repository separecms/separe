// TES-482 (N3): who may be mentioned in a document's text (the Studio's "@" picker; MCP list_mentionable_people).
//   GET /p/:pid/:ver/mentions/:dataset/people?documentId=<id>[&type=<type>][&q=<words>][&limit=]
//   GET /p/:pid/:ver/mentions/:dataset/names?ids=<user id>,…   (content:read: the names of mentioned people, for chips)
// Core, not part of the comments module: mentions are content. Needs content:write in the dataset and write access to
// the document's type; the document must be readable by the caller (404 otherwise). Rules: src/comments/mentions.ts.
import { Hono } from 'hono'
import type { App } from '../context.ts'
import { mentionablePeople, mentionNames, MAX_MENTIONABLE } from '../../comments/mentions.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'

export function registerMentions(http: Http, app: App, h: Helpers) {
  const r = new Hono<Env>()
  r.get('/mentions/:dataset/people', (c) => {
    const ctx = h.pctx(c)
    c.header('Cache-Control', 'private, no-store')
    const q = c.req.query()
    return c.json({ people: mentionablePeople(app, ctx, { documentId: q.documentId, type: q.type, query: q.q, limit: queryInt(q.limit, { def: MAX_MENTIONABLE, max: MAX_MENTIONABLE }) }) })
  })
  // The names of people mentioned in a document's text, for its readers (the Studio's mention chips).
  r.get('/mentions/:dataset/names', (c) => {
    const ctx = h.pctx(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ people: mentionNames(app, ctx, c.req.query('ids')) })
  })
  http.route('/p/:pid/:ver', r)
}
