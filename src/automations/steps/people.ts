// TES-857: steps that tell people: Notify people in the Studio (the Inbox, plus email or chat as each person's
// notification settings say), Post to a channel (the notifications module's channels) and Add a comment.
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { baseOf } from '../../lib/names.ts'
import type { User } from '../../store/types.ts'
import { namedMembers } from '../../inbox/events.ts'
import { notify } from '../../inbox/notify.ts'
import { projectUrl } from '../../email/notices.ts'
import { notifications } from '../../notifications/service.ts'
import { comments } from '../../comments/service.ts'
import { assertNoSecrets } from '../expr.ts'
import { defineStepRunner, type StepContext } from './index.ts'

/** A list from a value: arrays (flattened once), comma-separated text, or one value; empty entries dropped. */
export function listOf(v: unknown): string[] {
  const flat = (Array.isArray(v) ? v : [v]).flatMap((x) => (Array.isArray(x) ? x : [x]))
  return flat.flatMap((x) => {
    if (x === null || x === undefined) return []
    if (isObj(x)) { const id = x.id ?? x._ref ?? x.email; return typeof id === 'string' ? [id] : [] }
    return String(x).split(',')
  }).map((x) => x.trim().replace(/^user:/, '')).filter(Boolean)
}

/** The members a { roles, users } value names (users: ids or member email addresses). */
export function membersOf(ctx: StepContext, who: unknown): User[] {
  if (!isObj(who)) return []
  return namedMembers(ctx.app, ctx.ctx.project.id, { roles: listOf(who.roles), users: listOf(who.users) })
}

/** The document a step is about: its `document` value, else the trigger's document. */
function documentOf(ctx: StepContext, v: unknown): { id: string; type: string; title: string } | null {
  const trig = isObj(ctx.scope.trigger) ? ctx.scope.trigger : {}
  const id = typeof v === 'string' && v ? baseOf(v) : typeof trig.documentId === 'string' ? trig.documentId : null
  if (!id) return null
  const raw = ctx.app.store.load(ctx.ctx.ds)
  const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
  if (!doc) return null
  const title = typeof doc.title === 'string' ? doc.title : typeof doc.name === 'string' ? doc.name : id
  return { id, type: doc._type, title }
}

const docPath = (d: { id: string; type: string }) => `content/${encodeURIComponent(d.type)}/${encodeURIComponent(d.id)}`
const oneLine = (v: unknown, max: number) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max)

defineStepRunner('notify', (ctx, input) => {
  assertNoSecrets(input, 'notify')
  const title = oneLine(input.title, 200)
  if (!title) throw new SepareError(422, 'invalid_input', 'notify needs a title', { hint: 'Write the line people see in their Inbox' })
  const people = membersOf(ctx, input.to)
  const doc = documentOf(ctx, input.document)
  if (!people.length) throw new SepareError(422, 'no_recipients', 'Nobody to notify: no active member has these roles or is one of these people', { details: { to: input.to ?? null }, hint: 'Pick roles that have members, or members of this project (Settings › Members)' })
  const text = typeof input.message === 'string' ? input.message.slice(0, 2000) : undefined
  const path = doc ? docPath(doc) : `automations/${encodeURIComponent(ctx.run.automationId)}`
  const rows = ctx.dryRun ? [] : notify(ctx.app, people, {
    kind: 'automations.message', projectId: ctx.ctx.project.id, dataset: ctx.ctx.ds.name, key: `automation:${ctx.stableKey}`,
    subject: { title, ...(text ? { text } : {}), path, ...(doc ? { documentId: doc.id, type: doc.type } : {}), automationId: ctx.run.automationId, runId: ctx.run.id },
    actor: { kind: 'automation', id: ctx.run.automationId, label: ctx.def.title },
  })
  const notified = ctx.dryRun ? people : people.filter((u) => rows.some((r) => r.userId === u.id))
  return { notified: notified.length, people: notified.map((u) => ({ id: u.id, name: u.name || u.email })), ...(ctx.dryRun ? { dryRun: true } : {}) }
}, { mock: (input, ctx) => { const people = membersOf(ctx, input.to); return { notified: people.length, people: people.map((u) => ({ id: u.id, name: u.name || u.email })), dryRun: true } } })

defineStepRunner('channel.post', (ctx, input) => {
  assertNoSecrets(input, 'channel.post')
  const channel = typeof input.channel === 'string' ? input.channel.trim() : ''
  if (!channel) throw new SepareError(422, 'invalid_input', 'channel.post needs a channel', { hint: 'Pick a channel set up in Settings › Notifications › Channels' })
  const title = String(input.title ?? '').trim().slice(0, 300)
  if (!title) throw new SepareError(422, 'invalid_input', 'channel.post needs a message')
  const doc = documentOf(ctx, null)
  const link = typeof input.link === 'string' && /^https?:\/\//.test(input.link) ? input.link : doc ? projectUrl(ctx.app, ctx.ctx.project.id, ctx.ctx.ds.name, docPath(doc)) : null
  const r = notifications(ctx.app).postFromAutomation(ctx.ctx.project.id, channel, { title, text: typeof input.text === 'string' ? input.text : null, url: link, automation: ctx.def.title }, ctx.stableKey)
  return { channel: r.channel, deliveryId: r.deliveryId }
}, { mock: (input) => ({ channel: input.channel ?? null, deliveryId: null, mocked: true }) })

defineStepRunner('comment.add', (ctx, input) => {
  assertNoSecrets(input, 'comment.add')
  const text = String(input.text ?? '').trim()
  if (!text) throw new SepareError(422, 'invalid_input', 'comment.add needs the comment text')
  const doc = documentOf(ctx, input.document)
  if (!doc) throw new SepareError(404, 'not_found', 'The document to comment on was not found', { details: { document: input.document ?? null }, hint: 'Pick a document, or use a trigger that has one' })
  const r = comments(ctx.app).add(ctx.ctx, { documentId: doc.id, body: text.slice(0, 4000) }, { dryRun: ctx.dryRun })
  return { commentId: ctx.dryRun ? null : r.comment.id, documentId: doc.id, ...(ctx.dryRun ? { dryRun: true } : {}) }
})
