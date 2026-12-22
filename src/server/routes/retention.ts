// TES-517 (B14): data retention of a project in one place. Every log and store that deletes by age, with how long it
// keeps data, where the value is stored and how to change it. The values stay where they were (settings.activity,
// settings.analytics, settings.history, the email settings, the AI settings, and (TES-823) the project's client details
// and preview link settings); this route reads them through their own
// routes and writes through them too, so each keeps its validation, limits, permissions and activity record.
// It is the only way to change a log's retention: the areas' own settings routes (and PATCH /v1/projects/:pid) keep the
// value in effect and refuse another one with a hint here (guardRetention); only this route's writes pass.
//   GET   /v1/projects/:pid/retention   the list, and revision history's settings and last clean-up (history)   (admin)
//   PATCH /v1/projects/:pid/retention   { activity?, analytics?, email?, ai?, clientDetails?, previewLinks?: days, history?: days | null (keep everything), historyKeepLast? }
//                                       ?dryRun=true checks the values without saving   (admin; ai: instance admins)
//   (history: the days of revision history and the Trash; historyKeepLast: the newest revisions per document that always stay)
// MCP: get_settings / update_settings { section: "retention" } · Studio: Settings › Data retention
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { SepareError } from '../../lib/errors.ts'
import { callApi, retentionWrite } from '../../mcp/dispatch.ts'
import { DELIVERY_RETENTION_DAYS } from '../../webhooks/worker.ts'
import { moduleEnabled } from '../../modules.ts'
import { comments } from '../../comments/service.ts' // TES-521
import { discussions } from '../../discussions/service.ts' // TES-585
import { historySettings, normalizeHistorySettings, retentionStatus } from '../../content/retention.ts'
import { isObj } from '../../lib/json.ts'

const RETENTION_KEYS = ['activity', 'analytics', 'email', 'ai', 'clientDetails', 'previewLinks', 'history', 'historyKeepLast'] as const
type Key = Exclude<(typeof RETENTION_KEYS)[number], 'historyKeepLast'>
/** TES-527: the newest revisions per document that always stay (settings.history.keepLast), set with the history days. */
const KEEP_LAST = { min: 1, max: 100000 }

export interface RetentionItem {
  id: Key | 'trash' | 'comments' | 'discussions' | 'webhooks' | 'automations' | 'forms'
  title: string
  /** What is kept. */
  description: string
  /** Days the data is kept; null when it is kept until someone deletes it, or when it differs per item (see `kept`). */
  days: number | null
  /** The same for people: "90 days", "24 hours", "Per form". */
  kept: string
  /** What happens to older data, when it is not simply deleted. */
  after: string | null
  /** PATCH here changes it (for this caller). */
  editable: boolean
  /** Why not, or where else it is set. */
  note: string | null
  min: number | null
  max: number | null
  /** May be null: keep everything (history only). */
  nullable: boolean
  /** Where the value is stored. */
  setting: string
  /** History only (TES-527): the newest revisions per document that always stay, however old; PATCH key historyKeepLast. */
  keepLast?: { value: number; min: number; max: number }
  /** Studio path below /p/<pid>/<dataset>/ where the data is read; null when it has no screen of its own. */
  href: string | null
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`

const LOG_TITLE: Record<Exclude<Key, 'history'>, string> = { activity: 'the activity log', analytics: 'the analytics request log', email: 'the email log', ai: 'the AI log and conversations', clientDetails: 'client details', previewLinks: 'an ended preview link' }
/**
 * TES-517 (B14): a project's log retention changes only through PATCH …/retention. An area's own settings route may
 * repeat the value in effect (the Studio saves whole objects); a different value is 400 with the route to use.
 */
export function guardRetention(c: Context<Env>, pid: string, key: Exclude<Key, 'history'>, setting: string, sent: unknown, inEffect: number): void {
  if (sent === undefined || sent === inEffect || retentionWrite(c.env)) return
  const example = typeof sent === 'number' ? sent : inEffect
  throw new SepareError(400, 'bad_request', `How long ${LOG_TITLE[key]} is kept is set on Data retention, not here`, {
    details: { setting, key, inEffect, use: `PATCH /v1/projects/${pid}/retention` },
    hint: `PATCH /v1/projects/${pid}/retention { "${key}": ${example} } (MCP update_settings { section: "retention", value: { "${key}": ${example} } }; Studio: Settings › Data retention). Leave ${setting} out here, or send the value in effect (${inEffect})`,
  })
}

/**
 * TES-527: the same for revision history. settings.history.retention, days and keepLast change only through PATCH
 * …/retention; PATCH /v1/projects/:pid may repeat the values in effect (null resets a key to its default, so it counts
 * as that default) and still sets groupWindowMinutes, which is how the History panel groups edits, not retention.
 * Invalid values are refused first (400 invalid_history_settings), like every other settings patch.
 */
export function guardHistoryRetention(c: Context<Env>, pid: string, sent: unknown, current: unknown): void {
  if (sent === undefined || retentionWrite(c.env)) return
  if (sent !== null) normalizeHistorySettings(sent)
  const inEffect = historySettings({ history: current as never })
  const defaults = historySettings(undefined)
  const v = (sent ?? { retention: null, days: null, keepLast: null }) as Record<string, unknown>
  if (!isObj(v)) return
  const changed = (['retention', 'days', 'keepLast'] as const).filter((k) => k in v && (v[k] === null ? defaults[k] : v[k]) !== inEffect[k])
  if (!changed.length) return
  const days = changed.includes('retention') && (v.retention === false) ? null : typeof v.days === 'number' ? v.days : inEffect.days
  const body = [...(changed.some((k) => k !== 'keepLast') ? [`"history": ${days}`] : []), ...(changed.includes('keepLast') ? [`"historyKeepLast": ${typeof v.keepLast === 'number' ? v.keepLast : defaults.keepLast}`] : [])].join(', ')
  throw new SepareError(400, 'bad_request', 'How long revision history is kept is set on Data retention, not here', {
    details: { setting: `settings.history.${changed.join(', settings.history.')}`, key: 'history', inEffect: { retention: inEffect.retention, days: inEffect.days, keepLast: inEffect.keepLast }, use: `PATCH /v1/projects/${pid}/retention` },
    hint: `PATCH /v1/projects/${pid}/retention { ${body} } (MCP update_settings { section: "retention", value: { ${body} } }; Studio: Settings › Data retention; "history": null keeps every revision). Leave settings.history.retention, days and keepLast out here (groupWindowMinutes stays here), or send the values in effect`,
  })
}

export function registerRetention(http: Http, app: App, h: Helpers) {
  /** A settings route of the area, as the caller; null when the area is off or not theirs to read. */
  const read = async (c: Context<Env>, path: string): Promise<any | null> => {
    try { return await callApi(app, c.get('principal'), { method: 'GET', path }) } catch (e) {
      if (e instanceof SepareError && [401, 403, 404, 409].includes(e.status)) return null
      throw e
    }
  }

  const list = async (c: Context<Env>, pid: string): Promise<RetentionItem[]> => {
    const P = `/v1/projects/${encodeURIComponent(pid)}`
    const [activity, analytics, email, ai, client, preview] = await Promise.all([
      read(c, `${P}/activity/settings`), read(c, `${P}/analytics/settings`), read(c, `${P}/email`), read(c, `${P}/ai`),
      read(c, `${P}/client-details`), read(c, `${P}/preview-links/settings`), // TES-823: null when the caller may not read them
    ])
    const history = retentionStatus(app, app.project(pid)) // both routes need admin
    const items: RetentionItem[] = []
    const item = (i: Pick<RetentionItem, 'id' | 'title' | 'description' | 'days' | 'kept' | 'setting'> & Partial<RetentionItem>) =>
      items.push({ after: null, editable: false, note: null, min: null, max: null, nullable: false, href: null, ...i })
    if (activity?.settings) {
      const s = activity.settings
      item({ id: 'activity', title: 'Activity log', description: 'Who did what and when: content, media, schema, members, tokens and settings.', days: s.retentionDays, kept: days(s.retentionDays),
        after: s.archiveEnabled ? `Older events move to monthly archive files${s.archiveMonths > 0 ? `, kept for ${s.archiveMonths} months` : ', kept until you delete them'}` : null,
        editable: activity.canManage !== false, min: 7, max: Math.min(3650, Number(activity.limits?.maxRetentionDays) || 3650), setting: 'settings.activity.retentionDays', href: 'activity' })
    }
    if (analytics?.settings) {
      const s = analytics.settings
      item({ id: 'analytics', title: 'Analytics request log', description: 'Single API requests with their query, status and timing. The charts use rollups, which are kept longer.', days: s.retentionDays, kept: days(s.retentionDays),
        after: analytics.instance ? `Rollups stay: per minute for ${analytics.instance.minuteDays} days, per hour for ${Math.round(analytics.instance.hourDays / 30.4)} months` : null,
        editable: true, min: 1, max: Math.min(90, Number(analytics.limits?.maxRetentionDays) || 90), setting: 'settings.analytics.retentionDays', href: 'analytics' })
    }
    if (email?.settings?.log) {
      const s = email.settings.log
      item({ id: 'email', title: 'Email log', description: 'Every email the project sent, with its status and delivery events.', days: s.retentionDays, kept: days(s.retentionDays),
        after: s.storeBodies ? `Message bodies are dropped after ${days(s.bodyDays)}` : 'Message bodies are not stored',
        editable: true, min: 1, max: 365, setting: 'email settings: log.retentionDays', href: 'email' })
    }
    if (ai?.settings) {
      const admin = !!ai.effective?.canConfigureInstance
      item({ id: 'ai', title: 'AI log and conversations', description: 'Every AI call with its prompt and response, and the assistant\'s conversations.', days: ai.settings.logRetentionDays, kept: days(ai.settings.logRetentionDays),
        editable: admin, note: admin ? null : 'Set by instance admins', min: 7, max: 3650, setting: 'AI settings: logRetentionDays', href: 'settings/ai/calls?show=calls' })
    }
    // TES-823: client details (browser, device, country, IP of submissions, activity and token use), within the server's
    // cap; listed while an area records them here (TES-888).
    if (client?.effective && (client.effective.forms || client.effective.security)) {
      const d = client.effective.retentionDays as number
      const inherited = client.settings?.retentionDays === undefined
      item({ id: 'clientDetails', title: 'Client details', description: 'The browser, device, country and IP address kept with form submissions, activity and token use.', days: d, kept: days(d),
        editable: client.canManage !== false, note: inherited ? 'Follows the organization or server until you change it' : null, min: 1, max: Number(client.cap?.retentionDays) || 3650,
        setting: 'client details settings: retentionDays', href: 'settings/client-details' })
    }
    // TES-823: expired and revoked preview links stay in the lists this long, then they are deleted.
    if (preview?.effective) {
      const d = preview.effective.retentionDays as number
      item({ id: 'previewLinks', title: 'Ended preview links', description: 'Expired and revoked preview links, still listed with their status until they are deleted.', days: d, kept: days(d),
        editable: preview.canManage !== false, min: 1, max: 365, setting: 'settings.previewLinks.retentionDays', href: 'settings/preview-links' })
    }
    if (history?.settings) {
      const s = history.settings
      const on = !!s.retention
      item({ id: 'history', title: 'Revision history', description: 'Earlier versions of documents, for History and restore.', days: on ? s.days : null, kept: on ? days(s.days) : 'Everything',
        after: on ? `The newest ${s.keepLast} revisions of a document always stay` : null,
        editable: true, note: null, min: 1, max: 3650, nullable: true, setting: 'settings.history.days (settings.history.retention: false keeps everything)', href: null,
        keepLast: { value: s.keepLast, ...KEEP_LAST } })
      item({ id: 'trash', title: 'Trash', description: 'Deleted documents, until they are restored or removed for good.', days: on ? s.days : null, kept: on ? days(s.days) : 'Until emptied',
        note: 'Follows revision history', setting: 'settings.history.days', href: 'trash' })
      // TES-521: trashed comments follow the Trash, also while the comments part is off (listed when it is on or comments exist).
      if (moduleEnabled(app, 'workspace.comments', pid) || comments(app).hasAny(pid)) {
        item({ id: 'comments', title: 'Trashed comments', description: 'Comments moved to the Trash, until they are restored or removed for good. Live comments stay until someone trashes them or their document is deleted for good.',
          days: on ? s.days : null, kept: on ? days(s.days) : 'Until the Trash is emptied', note: 'Follows revision history', setting: 'settings.history.days', href: null })
      }
      // TES-585: trashed discussions and posts follow the Trash too (listed when the module is on or discussions exist).
      if (moduleEnabled(app, 'workspace.discussions', pid) || discussions(app).hasAny(pid)) {
        item({ id: 'discussions', title: 'Trashed discussions', description: 'Discussions and replies moved to the Trash, until they are restored or removed for good. Live discussions stay until someone trashes them.',
          days: on ? s.days : null, kept: on ? days(s.days) : 'Until the Trash is emptied', note: 'Follows revision history', setting: 'settings.history.days', href: 'discussions' })
      }
    }
    item({ id: 'webhooks', title: 'Webhook deliveries', description: 'Each delivery attempt with its response.', days: DELIVERY_RETENTION_DAYS, kept: days(DELIVERY_RETENTION_DAYS), note: 'Fixed', setting: 'fixed', href: 'settings/api/webhooks' })
    const off = (m: 'automations' | 'forms') => !moduleEnabled(app, m, pid)
    if (!off('automations')) {
      item({ id: 'automations', title: 'Automation runs', description: 'Finished runs with their steps and payloads.', days: null, kept: 'Per automation',
        note: '30 days, unless the automation\'s settings say otherwise (Keep runs)', setting: 'automation settings: keepRunsDays', href: 'automations' })
    }
    const forms = app.schemas.get(pid).def.types.filter((t) => t.form?.enabled)
    if (forms.length && !off('forms')) {
      const set = forms.map((t) => t.form?.retentionDays).filter((n): n is number => typeof n === 'number' && n > 0)
      item({ id: 'forms', title: 'Form submissions', description: 'What people sent through the website\'s forms (Submissions).', days: null,
        kept: 'Per form',
        note: `${set.length ? `${set.length} of ${forms.length} form${forms.length === 1 ? '' : 's'} delete after ${Math.min(...set) === Math.max(...set) ? days(set[0]) : `${Math.min(...set)} to ${days(Math.max(...set))}`}` : 'No form deletes by age'}; set in each form's settings`, setting: 'schema: form.retentionDays', href: 'submissions' })
    }
    return items
  }

  http.get('/v1/projects/:pid/retention', async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    c.header('Cache-Control', 'private, no-store')
    // TES-715 (HTTP-6): revision history's settings, defaults and last clean-up are here too (history).
    return c.json({ items: await list(c, a.projectId), keys: RETENTION_KEYS, history: retentionStatus(app, app.project(a.projectId)) })
  })

  http.patch('/v1/projects/:pid/retention', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const b = await h.body<Record<string, unknown>>(c)
    const dryRun = c.req.query('dryRun') === 'true' || b.dryRun === true
    const hint = `{ ${RETENTION_KEYS.map((k) => `"${k}": ${k === 'historyKeepLast' ? 50 : 90}`).join(', ')} }: days per log, only the ones to change; "history": null keeps every revision; historyKeepLast: the newest revisions per document that always stay`
    const keys = Object.keys(b).filter((k) => k !== 'dryRun')
    if (!keys.length) throw new SepareError(400, 'bad_request', 'Nothing to change', { hint })
    const current = await list(c, a.projectId)
    const changes: { key: Key; days: number | null }[] = []
    let keepLast: number | undefined
    for (const k of keys) {
      if (!(RETENTION_KEYS as readonly string[]).includes(k)) throw new SepareError(400, 'bad_request', `"${k}" has no retention to set here`, { details: { keys: RETENTION_KEYS }, hint })
      const it = current.find((i) => i.id === (k === 'historyKeepLast' ? 'history' : k))
      if (k === 'historyKeepLast' && it) {
        if (!it.editable) throw new SepareError(403, 'forbidden', 'You cannot change how many revisions are kept', { details: { key: k }, hint: it.note ?? 'Ask a project admin' })
        const v = b[k]
        if (typeof v !== 'number' || !Number.isInteger(v) || v < KEEP_LAST.min || v > KEEP_LAST.max) {
          throw new SepareError(422, 'invalid_retention', `Revision history: always keep between ${KEEP_LAST.min} and ${KEEP_LAST.max} newest revisions per document`, { details: { key: k, ...KEEP_LAST, value: v }, hint })
        }
        keepLast = v
        continue
      }
      if (!it) throw new SepareError(409, 'retention_unavailable', `The ${k} log is not available in this project`, { details: { key: k }, hint: 'Its module is off, or the project does not use it; GET the list to see what can be set' })
      if (!it.editable) throw new SepareError(403, 'forbidden', `You cannot change how long ${it.title.toLowerCase()} is kept`, { details: { key: k }, hint: it.note ?? 'Ask a project admin' })
      const v = b[k]
      if (v === null && it.nullable) { changes.push({ key: k as Key, days: null }); continue }
      if (typeof v !== 'number' || !Number.isInteger(v) || v < it.min! || v > it.max!) {
        throw new SepareError(422, 'invalid_retention', `${it.title}: keep between ${it.min} and ${it.max} days${it.nullable ? ', or null to keep everything' : ''}`, { details: { key: k, min: it.min, max: it.max, value: v }, hint })
      }
      changes.push({ key: k as Key, days: v })
    }
    if (!dryRun) {
      const P = `/v1/projects/${encodeURIComponent(a.projectId)}`
      const as = c.get('principal')
      for (const ch of changes) {
        const R = { retention: true } // the one write path (guardRetention lets these through)
        if (ch.key === 'activity') await callApi(app, as, { method: 'PATCH', path: `${P}/activity/settings`, body: { retentionDays: ch.days } }, R)
        else if (ch.key === 'analytics') await callApi(app, as, { method: 'PATCH', path: `${P}/analytics/settings`, body: { retentionDays: ch.days } }, R)
        else if (ch.key === 'email') await callApi(app, as, { method: 'PATCH', path: `${P}/email`, body: { log: { retentionDays: ch.days } } }, R)
        else if (ch.key === 'ai') await callApi(app, as, { method: 'PATCH', path: `${P}/ai`, body: { logRetentionDays: ch.days } }, R)
        else if (ch.key === 'clientDetails') await callApi(app, as, { method: 'PATCH', path: `${P}/client-details`, body: { retentionDays: ch.days } }, R)
        else if (ch.key === 'previewLinks') await callApi(app, as, { method: 'PATCH', path: `${P}/preview-links/settings`, body: { retentionDays: ch.days } }, R)
        else await callApi(app, as, { method: 'PATCH', path: P, body: { settings: { history: { retention: ch.days !== null, ...(ch.days !== null ? { days: ch.days } : {}), ...(keepLast !== undefined ? { keepLast } : {}) } } } }, R)
      }
      // TES-527: keepLast alone (with the history days it is saved in the same write above)
      if (keepLast !== undefined && !changes.some((ch) => ch.key === 'history')) {
        await callApi(app, as, { method: 'PATCH', path: P, body: { settings: { history: { keepLast } } } }, { retention: true })
      }
    }
    return c.json({ items: await list(c, a.projectId), keys: RETENTION_KEYS, changed: [...changes.map((x) => x.key as string), ...(keepLast !== undefined ? ['historyKeepLast'] : [])], dryRun })
  })
}
