// TES-819 (workstream 5): a project digest's channel targets (./audience.ts has their shape). Besides people, a digest
// can go to notification channels of the project (the notifications module: a chat's incoming webhook, typed-in
// addresses, SMS numbers, signed JSON, a chat app channel) and to spaces of its chat connections (the chat module).
//
//   - A target's copy has no person. It is rendered as the digest's audience role (viewer by default; the built-in
//     roles below admin): a read-only credential of that role for the digest's dataset, which reads no private types
//     (a token reads private content only of the types it names), never a private dataset, and no form submissions.
//   - It goes out as a message of the notifications module (title, the AI summary or its plain line, one line per item,
//     the Markdown rendering for the formats that show Markdown) through the channel's own send path: a channel's
//     delivery log has it, and a failed attempt is retried there. A chat target posts the same card as the app.
//   - Each target is one delivery row of the run (recipient `channel:<id>` or `chat:<connection>:<space>`), so the
//     digest's history shows what went out and why a target failed, and its period runs from its last sent copy.
//   - Targets need the notifications module (channels) or the chat module (chat spaces) on for the project, with
//     digests. Adding, changing or removing them is Studio only (src/auth/agent-boundaries.ts).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { TOKEN_TYPES, tokenRolePermissions } from '../auth/permissions.ts'
import type { ApiToken } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts'
import type { DashboardPlace } from '../dashboards/service.ts'
import { notifications } from '../notifications/service.ts'
import { LEASE_MS } from '../notifications/store.ts'
import { webhookPayload } from '../notifications/render.ts'
import { channelView } from '../notifications/channels.ts'
import type { Message } from '../notifications/types.ts'
import { chat } from '../chat/service.ts'
import { changeText, countText, digestMarkdown, textParas, type DigestSectionView } from './blocks.ts'
import { AUDIENCE_ROLES, audienceOf, targetKey, targetsOf, type AudienceRole, type DigestTarget } from './audience.ts'
import type { DigestDefinition } from './definition.ts'
import type { StoredDigest } from './store.ts'

/** Sources a target's copy never shows: personal data stays in the Studio. */
export const NOT_FOR_TARGETS: ReadonlySet<string> = new Set(['submissions'])
/** The most lines a channel's message lists (each item of the sections); the rest are counted. */
const MAX_LINES = 25

const invalid = (message: string, hint: string, details: Record<string, unknown> = {}) => new SepareError(400, 'bad_request', message, { details: { field: 'targets', ...details }, hint })

/** What the Studio and agents can pick: the project's channels and chat spaces, and whether each module is on. */
export function targetChoices(app: App, projectId: string) {
  const notificationsOn = moduleEnabled(app, 'notifications', projectId)
  const chatOn = moduleEnabled(app, 'chat', projectId)
  const owner = { organizationId: null, projectId }
  return {
    notifications: notificationsOn, chat: chatOn, audienceRoles: [...AUDIENCE_ROLES],
    channels: notificationsOn ? notifications(app).store.channels(owner).map((c) => { const v = channelView(c); return { id: c.id, name: c.name, kind: c.kind, format: c.config.format ?? null, target: v.target, state: v.state } }) : [],
    chatConnections: chatOn ? chat(app).store.connections(projectId).map((c) => ({ id: c.id, name: c.name, platform: c.platform, state: chat(app).stateOf(c) })) : [],
  }
}

/**
 * The targets a definition adds (those `prev` did not have) exist in the project and their module is on; a digest of a
 * private dataset has none. Targets kept from before are not checked again: a channel deleted since then shows as a
 * failed delivery in the history, and the editor names it.
 */
export function checkTargets(app: App, projectId: string, def: DigestDefinition, prev: DigestDefinition | null) {
  const targets = targetsOf(def)
  if (!targets.length) return
  const project = app.admin.project(projectId)
  let dataset
  try { dataset = project ? app.dataset(project, def.dataset ?? undefined) : null } catch { dataset = null }
  if (dataset?.visibility === 'private') throw invalid(`The dataset "${dataset.name}" is private: its digest goes to people only`, 'Remove the targets, or make the digest read a public dataset')
  const before = new Set(targetsOf(prev).map(targetKey))
  for (const [i, t] of targets.entries()) {
    if (before.has(targetKey(t))) continue
    if ('channel' in t) {
      if (!moduleEnabled(app, 'notifications', projectId)) throw moduleDisabled('notifications', projectId)
      const c = notifications(app).store.channel(t.channel)
      if (!c || c.projectId !== projectId) throw invalid(`targets[${i}]: there is no notification channel "${t.channel}" in this project`, 'list_digest_sources lists the project\'s channels under targets.channels (Settings › Notifications adds one)', { channel: t.channel })
    } else {
      if (!moduleEnabled(app, 'chat', projectId)) throw moduleDisabled('chat', projectId)
      const c = chat(app).store.connection(t.chat)
      if (!c || c.projectId !== projectId) throw invalid(`targets[${i}]: there is no chat connection "${t.chat}" in this project`, 'list_digest_sources lists the project\'s chat connections under targets.chatConnections (Settings › AI › Chat channels adds one)', { chat: t.chat })
      try { chat(app).adapter(c.platform).spaceThread(t.space) } catch (e) { throw invalid(`targets[${i}].space: ${(e as Error).message}`, (e as SepareError).hint ?? 'Google Chat: spaces/<id>', { space: t.space }) }
    }
  }
}

/** The targets as the API shows them: with the channel's or connection's name and state (null name: it is gone). */
export function targetViews(app: App, projectId: string | null, def: Pick<DigestDefinition, 'targets'>) {
  const targets = targetsOf(def)
  if (!targets.length || !projectId) return []
  return targets.map((t) => {
    if ('channel' in t) {
      const c = notifications(app).store.channel(t.channel)
      const ok = !!c && c.projectId === projectId
      return { key: targetKey(t), kind: 'channel' as const, channel: t.channel, name: ok ? c!.name : null, detail: ok ? c!.kind : null, state: ok ? channelView(c!).state : 'missing' }
    }
    const c = chat(app).store.connection(t.chat)
    const ok = !!c && c.projectId === projectId
    return { key: targetKey(t), kind: 'chat' as const, chat: t.chat, space: t.space, name: ok ? c!.name : null, detail: t.space, state: ok ? chat(app).stateOf(c!) : 'missing' }
  })
}

/**
 * Where a target's copy renders: a read-only credential of the audience role for the digest's dataset, with no
 * private types (a token without `admin` reads private content only of the types it names, and this one names none).
 * Null when the dataset is private or gone.
 */
export function audiencePlace(app: App, d: StoredDigest, role: AudienceRole = audienceOf(d.definition)): DashboardPlace | null {
  if (d.level !== 'project' || !d.projectId) return null
  const project = app.admin.project(d.projectId)
  if (!project || project.archivedAt) return null
  let ds
  try { ds = app.dataset(project, d.definition.dataset ?? undefined) } catch { return null }
  if (ds.visibility === 'private') return null
  const token: ApiToken = {
    id: `digest_${d.id}`, projectId: project.id, label: `Digest “${d.definition.name}” (as ${role})`, prefix: '', role, permissions: tokenRolePermissions(role),
    datasets: [ds.name], createdBy: null, createdAt: d.createdAt, lastUsedAt: null, types: { read: TOKEN_TYPES.read, write: [] }, credential: 'project',
  }
  const principal: Principal = { kind: 'token', token, via: 'digest' }
  const access = app.identity.access(principal, project.id)
  return { scope: 'project', id: project.id, principal, person: null, superadmin: false, project, projectAccess: access, dataset: ds }
}

/** A list item, a count, a row or a note as one line of a channel's message. */
function linesOf(views: DigestSectionView[]): { lines: Message['lines']; more: number; notes: string[] } {
  const lines: Message['lines'] = []
  const notes: string[] = []
  let more = 0
  const add = (text: string, url: string | null) => { if (lines.length < MAX_LINES) lines.push({ text: text.slice(0, 300), url }); else more++ }
  for (const v of views) {
    const head = v.title ? `${v.title}: ` : ''
    for (const b of v.blocks) {
      if (b.kind === 'list') { for (const i of b.items) add(`${head}${i.label ? `${i.label}: ` : ''}${i.text}`, i.url ?? null); more += b.more ?? 0 }
      else if (b.kind === 'counts') add(`${head}${b.counts.map((c) => `${countText(c.value)} ${c.label}${changeText(c.change) ? ` (${changeText(c.change)})` : ''}`).join(', ')}`, v.link?.url ?? null)
      else if (b.kind === 'rows') for (const r of b.rows) add(`${head}${r.label}: ${r.value}`, v.link?.url ?? null)
      else notes.push(textParas(b.markdown).map((p) => p.runs.map((r) => r.text).join('')).join(' '))
    }
  }
  return { lines, more, notes }
}

/** A target's message: the digest's name, its place and period, the summary (or its plain line), the items, the Markdown. */
export function targetMessage(o: { name: string; place: string; period: string; url: string; summary: string | null; views: DigestSectionView[] }): Message {
  const { lines, more, notes } = linesOf(o.views)
  const text = [o.summary ?? '', ...notes].map((s) => s.trim()).filter(Boolean).join('\n\n').slice(0, 1000)
  return {
    title: o.name.slice(0, 200), subtitle: `${o.place}, ${o.period}`.slice(0, 200), text, url: o.url, lines, more, facts: [], thread: null,
    markdown: digestMarkdown({ heading: o.name, intro: `${o.place}, ${o.period}.`, sections: o.summary ? [{ title: 'Summary', blocks: [{ kind: 'text', markdown: o.summary }] }, ...o.views] : o.views }).slice(0, 12_000),
    footer: `Sent by the digest “${o.name}” of ${o.place}. An administrator changes it in Settings › Digests.`,
  }
}

/** One attempt to deliver a target's message: the notification channel's send path (with its retries), or the chat app. */
export async function deliverToTarget(app: App, projectId: string, t: DigestTarget, message: Message): Promise<{ ok: boolean; error: string | null; ref: string | null }> {
  if ('channel' in t) {
    if (!moduleEnabled(app, 'notifications', projectId)) return { ok: false, error: 'The notifications module is off for this project', ref: null }
    const svc = notifications(app)
    const c = svc.store.channel(t.channel)
    if (!c || c.projectId !== projectId) return { ok: false, error: 'The notification channel was deleted', ref: null }
    if (!c.enabled) return { ok: false, error: `The channel “${c.name}” is turned off`, ref: null }
    if (c.pausedAt) return { ok: false, error: `The channel “${c.name}” is paused: ${c.pausedReason ?? 'resume it in Settings › Notifications'}`.slice(0, 300), ref: null }
    const now = Date.now()
    const id = svc.store.insertDelivery({ channelId: c.id, ruleId: null, status: 'pending', batchKey: null, events: [], eventCount: 0, message, nextAttemptAt: new Date(now).toISOString(), leaseUntil: now + LEASE_MS })
    const a = await svc.deliver(svc.store.delivery(id)!)
    const left = svc.store.delivery(id)
    return a.ok ? { ok: true, error: null, ref: id } : { ok: false, error: `${a.error ?? 'failed'}${left?.status === 'pending' ? ' (the notifications module tries again)' : ''}`.slice(0, 300), ref: id }
  }
  if (!moduleEnabled(app, 'chat', projectId)) return { ok: false, error: 'The chat module is off for this project', ref: null }
  const { thread: _t, ...raw } = webhookPayload('google_chat', message, { id: `digest_${targetKey(t)}`, test: false, channelId: t.chat, rule: null, count: 0, events: [] }) as Record<string, unknown>
  try {
    const id = await chat(app).sendToSpace(projectId, t.chat, t.space, { raw }, null)
    return { ok: true, error: null, ref: id || null }
  } catch (e) {
    const se = e instanceof SepareError ? e : null
    return { ok: false, error: `${se ? se.message : (e as Error).message ?? String(e)}${se?.hint ? ` (${se.hint})` : ''}`.slice(0, 300), ref: null }
  }
}
