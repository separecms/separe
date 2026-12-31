// 0.34 (N1, TES-365): wiring of the activity log into the App: the content commit listener, the IP privacy mode
// (TES-823: the client details policy of the event's level, src/client-details/settings.ts addressMode), and
// the plugin whose code is writing (via "plugin"). TES-485: which categories each level records (settings.activity
// .categories, bounded by the instance's logging limits).
import type { App } from '../server/context.ts'
import { onContentCommit } from './content.ts'
import { effectiveActivity, instanceActivitySettings } from './settings.ts'
import { loggingLimits } from './limits.ts'
import type { Category } from './types.ts'
import { subKey } from '../lib/keys.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { captureClient } from '../client-details/record.ts' // TES-700
import { addressMode } from '../client-details/settings.ts' // TES-823
import type { IpMode } from '../lib/ip-privacy.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121

export function installActivity(app: App) {
  const log = app.activity
  const limits = () => loggingLimits(app.admin.db)
  let instance: { s: ReturnType<typeof instanceActivitySettings>; at: number } | null = null
  const inst = () => {
    if (!instance || Date.now() - instance.at > 10_000) instance = { s: instanceActivitySettings(app.admin.db, limits()), at: Date.now() }
    return instance.s
  }
  // The policy per level, read again after 10 seconds or when it changes (PATCH …/client-details calls ipModeChanged).
  const modes = new Map<string, { m: IpMode; at: number }>()
  log.ipMode = (pid, oid) => {
    const project = pid && app.admin.project(pid) ? pid : ''
    const org = !project && oid && app.identity?.orgs.get(oid) ? oid : ''
    const key = project || (org ? `o:${org}` : '')
    const hit = modes.get(key)
    if (hit && Date.now() - hit.at < 10_000) return hit.m
    const m = addressMode(app, project ? { projectId: project } : org ? { organizationId: org } : {})
    if (modes.size > 1000) modes.clear()
    modes.set(key, { m, at: Date.now() })
    return m
  }
  log.ipModeChanged = () => { modes.clear(); instance = null }
  log.ipKey = () => subKey('ip-daily', secretKeyFile(app.config)).toString('base64url') // TES-666: keyed like the forms' IP hash
  log.categoryEnabled = (pid, oid, category: Category) => {
    let cats: Category[]
    if (pid && app.admin.project(pid)) cats = effectiveActivity(app.admin.project(pid)!.settings?.activity, limits()).categories
    else if (oid && !pid) cats = effectiveActivity((app.identity.orgs.get(oid)?.settings as { activity?: object } | undefined)?.activity, limits()).categories
    else cats = inst().categories
    return cats.includes(category)
  }
  log.pluginOrigin = () => app.plugins?.writingPlugin() ?? null
  log.userLabel = (id) => { const u = app.admin.userById(id); return u ? u.name || u.email : null } // 0.121 (H): onBehalfOf
  // TES-700: the device and country of every entry made in a request, while the security area of client details
  // is on at the entry's level. The address stays the activity log's own (its IP mode), so none is kept here.
  log.clientHook = (e) => {
    captureClient(app, { kind: 'activity', ref: e.id, area: 'security', projectId: e.projectId, organizationId: e.organizationId,
      userId: e.actor.kind === 'user' && e.actor.id && app.admin.userById(e.actor.id) ? e.actor.id : null, noIp: true })
  }
  app.redirects.activity = log
  app.dictionary.activity = log
  // Schema saves (HTTP, MCP, deploys and plugins alike): the schema service reports each real save.
  app.schemas.hooks.saved.add('activity', (projectId, r, opts) => {
    const types = [...new Set(r.changes.map((c) => c.path.split('.')[0].split('[')[0]))].slice(0, 50)
    log.record({
      action: 'schema.saved', projectId, actor: authorActor(app, projectId, opts.author), target: { type: 'schema', id: String(r.version) },
      details: { version: r.version, changes: r.changes.length, breaking: r.breaking, forced: !!opts.force, types },
    })
  })
  app.content.listen({ name: 'activity', drafts: true, inTransaction: false, run: (ctx, w) => onContentCommit(app, ctx, w) })
}

/** Schema saves only carry an author id (user or token id); resolve it to an actor. */
function authorActor(app: App, projectId: string, author: string) {
  if (author.startsWith('usr_')) {
    const u = app.admin.userById(author)
    return { kind: 'user' as const, id: author, label: u?.email ?? null }
  }
  if (author.startsWith('tok_') || author.startsWith('mst_') || author.startsWith('pat_')) return { kind: 'token' as const, id: author, label: authorLabels(app, projectId)(author).name } // 0.121: the one author resolver
  return { kind: 'system' as const, id: author || null, label: author || null }
}
