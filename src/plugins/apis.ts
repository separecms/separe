// 0.18 (TES-323): the plugin API v2 context services. They replace `unstable_core` and `api.unstable_app` (removed):
//   ctx.routes     the route index: resolve a path, a document's URLs, the route list, sitemap rows, the sites
//   ctx.assets     upload (bytes or URL), read, get, update and (TES-547) replace assets through the media pipeline as the caller
//   ctx.llm        text and vision through the core LLM provider, rate limited like AI actions, with usage and cost
//   ctx.fetch      fetch() through the core outbound guard, pinned to the hosts the manifest declares
//   ctx.audit      an audit log entry for the acting principal ("plugin.<name>.<action>")
//   ctx.cache      a per plugin and project cache with a TTL, emptied when content is published
//   ctx.configure  update the plugin's own project options (callers with admin), validated like Settings › Modules & plugins
//   ctx.can        does the caller hold a permission (in this dataset, or in another dataset or for one document type)?
//   ctx.plugins    which other plugins are on in this project; callTool runs another plugin's MCP tool as the caller (0.20);
//                  call runs another plugin's route as the caller, for the plugins it declares in `calls` (0.30, TES-327)
//   ctx.schema     the project schema as the caller may see it (0.20); TES-569: authorsOf(doc) and authorship(type), the
//                  one reader of who wrote a document (src/schema/byline.ts)
//   ctx.llm.action a core AI action (src/agent/actions.ts) as the caller, with proposals to apply or discard (0.20)
// Every service acts with the caller's access: a plugin can never do more than the principal that triggered it.
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Access } from '../auth/permissions.ts'
import { can, assertCan } from '../auth/permissions.ts'
import type { Dataset, Permission, Project } from '../store/types.ts'
import { SepareError, unauthorized } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'
import { visibleIndex } from '../i18n/routeIndex.ts'
import { resolve as resolveRoute, docUrls, listRoutes, sitemapRows } from '../i18n/resolver.ts'
import { ASSET_EDITABLE, ASSET_TYPES } from '../schema/builtins.ts'
import { authorsOf, authorshipField, authorshipTargets, bylineRoles } from '../schema/byline.ts' // TES-569
import { titleField } from '../schema/title.ts'
import { blobLocalPath } from '../media/media.ts'
import { mediaLibrary } from '../media/library.ts' // TES-547: ctx.assets.replace
import { privateBlobKey } from '../forms/signed.ts'
import { agents } from '../agent/index.ts'
import { AGENT_ACTIONS, type AgentActionRequest } from '../agent/actions.ts'
import type { LlmProvider } from '../ai/provider.ts'
import { documentsInScope, hasWriteScope, versionsOf } from '../content/write-scope.ts' // TES-583
import { canReadPrivate, isPrivateDoc, isPrivateLibraryFile, privacyOf, publicSchema } from '../content/visibility.ts'
import { conditionFields, evaluateCondition } from '../schema/fields/shared/conditions.ts'
import { safeRegexTest } from '../lib/safe-regex.ts'
import { parseVisibility } from '../media/visibility.ts' // TES-982
import { moduleStates } from '../modules.ts'
import { allowedHosts, hostAllowed, type PluginManifest } from './manifest.ts'
import { purger } from '../cache/index.ts'
import { pluginCustomTag } from '../cache/tags.ts'
import type { PluginCache, CacheSetOptions } from './cache.ts'
import type { PluginDataStore } from './store.ts'
import { aiProvider, aiStatus, projectAiSettings } from '../ai/access.ts' // 0.37 (TES-372)
import { overBudget } from '../ai/budget.ts'
import { recordAiUsage } from '../ai/log.ts' // TES-517 (C5): ctx.llm.record
import { compile, singleShot } from '../ai/compiler.ts' // TES-551: the plugin surface

const MB = 1024 * 1024

/** What the services need from the runtime. */
export interface ApiHost {
  app: App
  data: PluginDataStore
  cache: PluginCache
  /** Run a content write as the plugin (its own onPublish hook is skipped for it), awaited work included. */
  asPlugin<T>(name: string, fn: () => T, opts?: { /** false: do not refuse inside beforeWrite (an upload commits later, outside the transaction) */ guard?: boolean }): T
  configure(projectId: string, name: string, patch: { options?: Obj }): unknown
  isEnabled(project: Project, name: string): boolean
  pluginNames(): string[]
  /** 0.20: run an enabled plugin's MCP tool as the caller (permission checked, errors as PluginError/SepareError). */
  callTool(project: Project, ctx: Ctx, from: string, tool: string, args: Obj): Promise<unknown>
  /** 0.30 (TES-327): run a route of a plugin the caller declares in `calls`, in-process with the caller's access. */
  callRoute(project: Project, ds: Dataset | null, access: Access, from: string, target: string, req: { method?: string; path: string; query?: Record<string, unknown>; body?: unknown }): Promise<{ status: number; headers: Record<string, string>; data: unknown }>
}

export interface ApiPlugin { name: string; manifest: PluginManifest | null; includePrivate: boolean; /** TES-327: plugins it may call. */ calls?: string[] }

const TEXT_SCHEMA = { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } }


const round6 = (n: number) => Math.round(n * 1e6) / 1e6
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

function needPrincipal(access: Access | null, what: string): Access {
  if (!access) throw new SepareError(403, 'plugin_no_principal', `${what} needs a caller; this plugin context has none (a schema-change hook)`, { hint: 'Call it from a route, an MCP tool or a write hook' })
  return access
}

export function buildApis(host: ApiHost, lp: ApiPlugin, project: Project, ds: Dataset | null, access: Access | null, options: Obj, run: { /** TES-549: a background job */ job?: boolean } = {}) {
  const { app } = host
  const name = lp.name
  const pid = project.id
  const ctx: Ctx | null = ds && access ? { project, ds, access } : null

  // ---------------------------------------------------------------- ctx.can
  // `scope` asks about another dataset or one document type (a token or role limited to some datasets or types): a
  // plugin that keeps records about documents (a deploy history) shows each caller only what its scope covers.
  // `id` asks about one document, or every document with '*': a role or token can be limited to some (write scopes).
  const reaches = (id: string, dataset: string | null) => {
    if (!access || !hasWriteScope(access)) return true
    if (!ctx || (dataset && dataset !== ctx.ds.name)) return false
    return documentsInScope(app.schemas.get(pid), ctx, id === '*' ? null : Object.values(versionsOf(app.content.store.load(ctx.ds), id)))
  }
  const canDo = (perm: Permission | string, scope?: { dataset?: string | null; type?: string | null; id?: string | null }) =>
    !!access && (!isObj(scope) || typeof scope.id !== 'string' || !scope.id || reaches(scope.id, typeof scope.dataset === 'string' ? scope.dataset : null)) && can(access, perm as Permission, (isObj(scope) && typeof scope.dataset === 'string' && scope.dataset) || ds?.name, isObj(scope) && typeof scope.type === 'string' && scope.type ? scope.type : undefined)

  // ---------------------------------------------------------------- ctx.routes
  const routes = ctx ? (() => {
    const indexFor = (perspective: 'published' | 'drafts' = 'published') => {
      const anonymous = ctx.access.principal.kind === 'anonymous'
      const open = perspective === 'published' && ctx.ds.visibility === 'public'
      if (!open) {
        if (anonymous) throw unauthorized(perspective === 'drafts' ? 'Draft routes need a caller with content:read' : `Dataset "${ctx.ds.name}" is private`)
        assertCan(ctx.access, 'content:read', ctx.ds.name)
      }
      if (perspective === 'published') app.routes.ensureSynced(project, ctx.ds)
      return visibleIndex(app.routes.index(project, ctx.ds, perspective), ctx.access, { ds: ctx.ds, perspective })
    }
    return {
      resolve(req: string | { path: string; host?: string; site?: string; lang?: string }, opts: { perspective?: 'published' | 'drafts' } = {}) {
        const r = typeof req === 'string' ? { path: req } : req
        if (!isObj(r) || typeof r.path !== 'string' || !r.path) throw new SepareError(400, 'bad_request', 'ctx.routes.resolve needs a path, e.g. "/en/blog/hello"')
        const perspective = opts.perspective === 'drafts' ? 'drafts' : 'published'
        return resolveRoute(indexFor(perspective), r, perspective === 'published' ? app.routes.previous(project, ctx.ds) : undefined, app.redirects.lookup(pid, ctx.ds.id))
      },
      docUrls(id: string, opts: { site?: string; perspective?: 'published' | 'drafts' } | string = {}) {
        const o = typeof opts === 'string' ? { site: opts } : opts
        return docUrls(indexFor(o.perspective), id, o.site)
      },
      list(opts: { site?: string; lang?: string; type?: string; offset?: number; limit?: number; perspective?: 'published' | 'drafts' } = {}) {
        return listRoutes(indexFor(opts.perspective), opts)
      },
      sitemapRows(opts: { site?: string; origin?: string } = {}) {
        return sitemapRows(indexFor('published'), { site: opts.site, fallbackOrigin: opts.origin })
      },
      sites() {
        return [...indexFor('published').configs.values()].map((c) => ({
          id: c.site, url: c.primaryOrigin, defaultLanguage: c.defaultLanguage, languages: c.languages.map((l) => l.id),
        }))
      },
      site(id?: string) {
        const all = this.sites()
        return (id ? all.find((s) => s.id === id) : all[0]) ?? null
      },
    }
  })() : null

  // ---------------------------------------------------------------- ctx.assets
  const makeAssets = (ctx: Ctx) => { const assetsApi = {
    async upload(input: Uint8Array | ArrayBuffer | string | { url: string }, opts: { kind?: 'image' | 'file'; filename?: string; title?: string; altText?: string; /** TES-982: a private file */ visibility?: 'private'; /** TES-982: the file these bytes were made from: the new one is private when that one is */ derivedFrom?: string } = {}) {
      const url = typeof input === 'string' ? input : isObj(input) && typeof (input as { url?: unknown }).url === 'string' ? (input as { url: string }).url : null
      // Read from the stored document, not with the caller's rules: a source the caller lost sight of is private.
      const from = typeof opts.derivedFrom === 'string' ? app.store.load(ctx.ds).get(opts.derivedFrom) : undefined
      const closed = parseVisibility(opts.visibility) === 'private' || (!!from && ASSET_TYPES.has(from._type) && (from.private === true || isPrivateLibraryFile(from)))
      const visibility = closed ? { visibility: 'private' as const } : {}
      // The upload is the plugin's write: the activity log names the plugin, and its own hooks are not run for it.
      if (url) return host.asPlugin(name, () => app.importAsset(ctx, url, { kind: opts.kind, filename: opts.filename, title: opts.title, altText: opts.altText, ...visibility }), { guard: false })
      const bytes = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : null
      if (!bytes) throw new SepareError(400, 'bad_request', 'ctx.assets.upload takes bytes (Uint8Array, Buffer, ArrayBuffer) or a URL')
      return host.asPlugin(name, () => app.uploadAsset(ctx, bytes, { kind: opts.kind ?? 'image', filename: opts.filename, title: opts.title, altText: opts.altText, ...visibility }), { guard: false })
    },
    get(id: string) {
      const d = app.content.documentsFor(ctx, [id])[0] ?? null
      if (!d || !ASSET_TYPES.has(d._type)) return null
      return isPrivateLibraryFile(d) ? { ...d, visibility: 'private' as const } : d // TES-982: so a plugin that sends files somewhere can tell
    },
    update(id: string, set: Obj) {
      if (!isObj(set)) throw new SepareError(400, 'bad_request', 'ctx.assets.update(id, set) needs an object of fields')
      const bad = Object.keys(set).filter((k) => !ASSET_EDITABLE.has(k))
      if (bad.length) throw new SepareError(400, 'bad_request', `Asset fields ${bad.join(', ')} cannot be changed`, { hint: `Editable: ${[...ASSET_EDITABLE].join(', ')}` })
      assertCan(ctx.access, 'assets:write', ctx.ds.name)
      const doc = assetsApi.get(id)
      if (!doc) throw new SepareError(404, 'not_found', `Asset ${id} not found`, { hint: 'Asset ids look like image-<sha1>-<w>x<h>-<ext>' })
      host.asPlugin(name, () => app.content.mutate(ctx, [{ patch: { id, set } }] as never, {}))
      return assetsApi.get(id)
    },
    /**
     * TES-547: save new bytes as the next version of a library file (the media library's replace: a new asset that
     * inherits the metadata, every reference repointed, the old file kept as an earlier version). scope "all" (the
     * default) also rewrites published documents and needs content:publish; dryRun returns the plan.
     */
    async replace(id: string, input: Uint8Array | ArrayBuffer | null | undefined, opts: { scope?: 'all' | 'drafts'; dryRun?: boolean; filename?: string } = {}) {
      if (opts.scope !== undefined && opts.scope !== 'all' && opts.scope !== 'drafts') throw new SepareError(400, 'bad_request', 'scope must be "all" or "drafts"')
      // A dry run without bytes: the documents, permissions and current version, before the new file exists.
      if ((input === null || input === undefined) && opts.dryRun === true) return mediaLibrary(app).planReplace(ctx, String(id), opts.scope ?? 'all')
      const bytes = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : null
      if (!bytes) throw new SepareError(400, 'bad_request', 'ctx.assets.replace takes bytes (Uint8Array, Buffer, ArrayBuffer), or null with dryRun: true')
      return host.asPlugin(name, () => mediaLibrary(app).replace(ctx, String(id), bytes, { scope: opts.scope ?? 'all', dryRun: opts.dryRun === true, filename: opts.filename }), { guard: false })
    },
    async read(id: string, opts: { maxBytes?: number; /** TES-982: the plugin has checked that a private library file may be used for this */ allowPrivate?: boolean } = {}) {
      const doc = assetsApi.get(id)
      if (!doc) throw new SepareError(404, 'not_found', `Asset ${id} not found`)
      if (isPrivateLibraryFile(doc) && !lp.includePrivate && opts.allowPrivate !== true) {
        throw new SepareError(403, 'plugin_private_asset', 'This file is private in the media library', { hint: 'Check asset.visibility before you use a file; ctx.assets.read(id, { allowPrivate: true }) reads a private one with the rights of the caller, when the plugin does not make it public' })
      }
      if (doc.private === true && !lp.includePrivate) throw new SepareError(403, 'plugin_private_asset', 'Private assets are not available to this plugin', { hint: 'An operator can grant it with includePrivate: true in the plugin\'s config entry' })
      const path = String(doc.path ?? '')
      const local = doc.private === true
        ? await blobLocalPath(app.privateBlobs, privateBlobKey(pid, path.replace(/^private\//, '')))
        : await blobLocalPath(app.blobs, app.blobKey(pid, path))
      if (!local) throw new SepareError(404, 'not_found', `The file of asset ${id} is missing`, { hint: 'Re-upload it in the media library' })
      const max = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : 100 * MB
      // The size is checked before the file is read: a file over the limit never enters memory.
      if (statSync(local).size > max) throw new SepareError(413, 'too_large', `Asset ${id} is larger than ${Math.round(max / MB)} MB`, { hint: 'Pass a larger maxBytes, or use a smaller file' })
      const bytes = readFileSync(local)
      return { bytes: new Uint8Array(bytes), mimeType: String(doc.mimeType ?? 'application/octet-stream'), document: doc }
    },
  }
  return assetsApi }
  const assets = ctx ? makeAssets(ctx) : null

  // ---------------------------------------------------------------- ctx.llm
  const svc = () => agents(app)
  // TES-549: a background job's AI calls use the project's job bucket (deferred when full), never the caller's slot.
  const slot = (a: Access) => (run.job ? svc().takeJobSlot(pid, name) : svc().takeActionSlot(a))
  const llmKey = `__llm:${name}`
  const recordLlm = (usage: { inputTokens?: number; outputTokens?: number } | undefined, costUsd: number | null) => {
    const day = nowIso().slice(0, 10)
    const prev = (host.data.get(pid, llmKey, `usage:${day}`) ?? {}) as Obj
    host.data.set(pid, llmKey, `usage:${day}`, {
      calls: Number(prev.calls ?? 0) + 1, inputTokens: Number(prev.inputTokens ?? 0) + (usage?.inputTokens ?? 0),
      outputTokens: Number(prev.outputTokens ?? 0) + (usage?.outputTokens ?? 0), costUsd: round6(Number(prev.costUsd ?? 0) + (costUsd ?? 0)),
    })
  }
  /**
   * TES-551: the system prompt of a plugin call: the plugin's own text first, then the project's locked and inherited
   * instructions for surface "plugin" (tone, house rules), unless the plugin passes instructions: "none" (a focal point
   * or a classification needs no tone rules).
   */
  const pluginSystem = (system: string, instructions: unknown) => {
    if (instructions === 'none') return { system }
    const project = app.admin.project(pid)
    return project ? singleShot(compile({ app, project, surface: 'plugin', dataset: ds?.name ?? null, platform: { text: system, source: { level: 'plugin', id: name } } })) : { system }
  }
  const complete = async (req: { system?: string; input?: string; prompt?: string; jsonSchema?: object; images?: { mediaType: string; data: string }[]; maxTokens?: number; /** TES-551: "none" leaves the project's instructions out */ instructions?: 'all' | 'none' }, kind: 'text' | 'vision') => {
    const a = needPrincipal(access, 'ctx.llm')
    if (a.principal.kind === 'anonymous') throw unauthorized('ctx.llm needs a signed-in caller (public plugin routes cannot spend LLM calls)')
    const input = typeof req?.input === 'string' ? req.input : typeof req?.prompt === 'string' ? req.prompt : ''
    if (!input.trim()) throw new SepareError(400, 'bad_request', 'ctx.llm needs input (the user message)')
    const images = Array.isArray(req.images) ? req.images : []
    if (kind === 'vision' && !images.length) throw new SepareError(400, 'bad_request', 'ctx.llm.vision needs images: [{ mediaType, data (base64) }]')
    if (images.some((im) => !isObj(im) || typeof im.mediaType !== 'string' || typeof im.data !== 'string')) throw new SepareError(400, 'bad_request', 'images must be [{ mediaType: "image/jpeg", data: "<base64>" }]')
    // 0.37 (TES-372): the project's model under its AI governance (the caller needs ai:use; the call lands in the AI log as plugin:<name>).
    const provider = aiProvider(app, a, 'plugin', { plugin: name, dataset: ds?.name ?? null, details: { kind, images: images.length } })
    slot(a) // the caller's agent-action budget (HTTP, MCP and plugins share it); a job's own bucket
    const text = !req.jsonSchema
    if (req.instructions !== undefined && req.instructions !== 'all' && req.instructions !== 'none') throw new SepareError(400, 'bad_request', 'ctx.llm instructions must be "all" (default) or "none"')
    const r = await provider.complete({ ...pluginSystem(req.system ?? '', req.instructions), input, jsonSchema: req.jsonSchema ?? TEXT_SCHEMA, images, maxTokens: req.maxTokens })
    const costUsd = costFor(r.usage)
    recordLlm(r.usage, costUsd)
    app.activity.record({ action: `plugin.${name}.llm`, projectId: pid, dataset: ds?.name ?? null, actor: a,
      details: { kind, model: r.model ?? provider.model, provider: r.provider ?? provider.name, usage: r.usage ?? null, costUsd, images: images.length, inputChars: input.length, inputSha256: sha(input) } })
    const out = { output: r.output, usage: r.usage ?? {}, model: r.model ?? provider.model, provider: r.provider ?? provider.name, costUsd }
    return text ? { ...out, text: isObj(r.output) && typeof r.output.text === 'string' ? r.output.text : String(r.output ?? '') } : out
  }
  // 0.20 (TES-328): core AI actions (generate, transform, translate, summarize, seo, altText) as the caller. The same
  // pipeline as POST …/agent/action and the run_agent_action MCP tool: schema-derived output, validation with one retry,
  // drafts only, proposals for dry runs. A plugin may pass its own model adapter (`provider`); usage and the audit entry
  // are recorded like ctx.llm.complete.
  const checkOverride = (p: unknown): LlmProvider | null => {
    if (p === undefined || p === null) return null
    const o = p as LlmProvider
    if (!isObj(p) || typeof o.complete !== 'function' || typeof o.name !== 'string' || typeof o.model !== 'string') throw new SepareError(400, 'bad_request', 'ctx.llm.action provider must be { name, model, complete(req) }')
    return o
  }
  const needCtx = (what: string): Ctx => {
    if (!ctx) throw new SepareError(400, 'bad_request', `${what} needs a dataset (call it from a route, an MCP tool or a write hook)`)
    return ctx
  }
  const action = async (req: AgentActionRequest, opts: { provider?: LlmProvider } = {}) => {
    const a = needPrincipal(access, 'ctx.llm.action')
    if (a.principal.kind === 'anonymous') throw unauthorized('ctx.llm.action needs a signed-in caller')
    const c = needCtx('ctx.llm.action')
    if (!isObj(req) || !AGENT_ACTIONS.includes(req.action)) throw new SepareError(400, 'bad_request', `ctx.llm.action needs { action } (one of ${AGENT_ACTIONS.join(', ')})`)
    const override = checkOverride(opts?.provider)
    slot(a)
    const via = a.agent?.via ?? (a.principal.kind === 'user' ? 'studio' : 'api')
    const r = await host.asPlugin(name, () => svc().actions.run(c, { ...req }, { via }, override, { feature: 'plugin', plugin: name }))
    const costUsd = costFor(r.usage)
    recordLlm(r.usage, costUsd)
    app.activity.record({ action: `plugin.${name}.llm`, projectId: pid, dataset: c.ds.name, actor: a,
      details: { kind: 'action', action: r.action, model: r.model, provider: r.provider, usage: r.usage ?? null, costUsd, dryRun: r.dryRun, documents: r.documents.map((d) => d.id), instructionChars: (req.instruction ?? '').length, instructionSha256: sha(req.instruction ?? '') } })
    return { ...r, costUsd }
  }
  const llm = {
    action,
    /** Apply a dry-run proposal of ctx.llm.action exactly as previewed (only the principal that previewed it). */
    applyProposal: (proposalId: string) => { const c = needCtx('ctx.llm.applyProposal'); needPrincipal(access, 'ctx.llm.applyProposal'); return host.asPlugin(name, () => svc().actions.apply(c, String(proposalId))) },
    /** Forget a dry-run proposal (only the principal that previewed it). */
    discardProposal: (proposalId: string) => { const c = needCtx('ctx.llm.discardProposal'); svc().actions.discard(c, String(proposalId)); return { ok: true } },
    /** 0.37 (TES-372): whether the caller may use the project's AI now (ai:use, the project's AI switch and budget). */
    get available() { return !!access && access.principal.kind !== 'anonymous' && aiStatus(app, access, 'plugin').canUse },
    /** 0.22: can the server's LLM see images? true, false (no model in Server admin › AI accepts them) or null (unknown). */
    get canSeeImages() { return access ? aiStatus(app, access, 'plugin').canSeeImages : false },
    get model() { return access ? aiStatus(app, access, 'plugin').model : null },
    /** TES-549: why the caller may not use the project's AI now ({ code, message, hint }: ai_forbidden, ai_budget_exceeded, …), or null. */
    get refusal() {
      if (!access || access.principal.kind === 'anonymous') return null
      const st = aiStatus(app, access, 'plugin')
      return st.canUse ? null : { code: st.reason, message: st.message, hint: st.hint }
    },
    get provider() { return access ? aiStatus(app, access, 'plugin').provider : null },
    /**
     * Why the project's AI budget allows no more spending now ({ code: 'ai_budget_exceeded', message, hint }), or null. For a
     * plugin that calls an AI service of its own (reported with record()): asked before the call, also on a server without
     * an LLM and for a caller without ai:use.
     */
    get budgetRefusal() {
      const err = overBudget(app, pid, projectAiSettings(app, pid).budget, null)
      return err ? { code: err.code, message: err.message, hint: err.hint ?? null } : null
    },
    complete: (req: Parameters<typeof complete>[0]) => complete(req, req?.images?.length ? 'vision' : 'text'),
    vision: (req: Parameters<typeof complete>[0]) => complete(req, 'vision'),
    /**
     * TES-517 (C5): report a call the plugin made to another AI service (an image provider) so the project's one AI log
     * and usage view (Settings › AI › Activity) and its AI budget include it. Never throws for a logging problem.
     */
    record(e: { kind?: string; provider?: string; model?: string; costUsd?: number | null; count?: number; status?: 'ok' | 'error'; errorCode?: string; latencyMs?: number; details?: Obj }) {
      const a = needPrincipal(access, 'ctx.llm.record')
      if (!isObj(e)) throw new SepareError(400, 'bad_request', 'ctx.llm.record needs { kind, provider, model, costUsd?, count?, status? }')
      const str = (v: unknown, n = 80) => (typeof v === 'string' && v ? v.slice(0, n) : null)
      const cost = typeof e.costUsd === 'number' && Number.isFinite(e.costUsd) && e.costUsd >= 0 ? round6(e.costUsd) : undefined
      const details: Obj = { ...(isObj(e.details) ? e.details : {}), kind: str(e.kind, 40) ?? 'external', ...(typeof e.count === 'number' && e.count >= 0 ? { count: Math.floor(e.count) } : {}) }
      if (cost !== undefined) recordLlm(undefined, cost)
      return { id: recordAiUsage(app, {
        projectId: pid, access: a, feature: 'plugin', plugin: name, dataset: ds?.name ?? null, provider: str(e.provider), modelRequested: str(e.model, 200), modelAnswered: str(e.model, 200),
        usage: cost !== undefined ? { costUsd: cost } : null, latencyMs: typeof e.latencyMs === 'number' ? Math.round(e.latencyMs) : null,
        status: e.status === 'error' ? 'error' : 'ok', errorCode: str(e.errorCode), details,
      }) }
    },
    /** Calls, tokens and cost per day for this plugin in this project (oldest first). */
    usage(days = 30) {
      const n = Math.max(1, Math.min(90, Math.floor(days)))
      const out = []
      for (let i = n - 1; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
        const u = (host.data.get(pid, llmKey, `usage:${d}`) ?? {}) as Obj
        out.push({ date: d, calls: Number(u.calls ?? 0), inputTokens: Number(u.inputTokens ?? 0), outputTokens: Number(u.outputTokens ?? 0), costUsd: round6(Number(u.costUsd ?? 0)) as number | null })
      }
      // Costs are known when a price is set in Server admin › AI or the provider reported them (OpenRouter).
      if (!out.some((x) => (x.costUsd ?? 0) > 0)) for (const x of out) x.costUsd = null
      return out
    },
  }
  /** The cost of one call: as reported (OpenRouter) or priced in Server admin › AI, else unknown. */
  function costFor(usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | undefined): number | null {
    return typeof usage?.costUsd === 'number' ? round6(usage.costUsd) : null
  }

  // ---------------------------------------------------------------- ctx.fetch
  const pluginFetch = async (url: string | URL, init: { method?: string; headers?: Record<string, string> | Headers; body?: string | Uint8Array | ArrayBuffer | null; timeoutMs?: number; maxBytes?: number; allowedHosts?: string[] } = {}): Promise<Response> => {
    let u: URL
    try { u = new URL(String(url)) } catch { throw new SepareError(400, 'invalid_url', `Invalid URL ${String(url).slice(0, 200)}`) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SepareError(400, 'invalid_url', 'ctx.fetch only fetches http(s) URLs')
    if (u.username || u.password) throw new SepareError(400, 'invalid_url', 'Refusing a URL with credentials in it')
    const sites = Array.isArray((project.settings as { sites?: unknown })?.sites) ? (project.settings as { sites: { url?: unknown }[] }).sites : []
    const declared = allowedHosts(lp.manifest, options, sites.map((x) => x?.url))
    const narrowed = Array.isArray(init.allowedHosts) ? init.allowedHosts.map((h) => String(h).toLowerCase()) : null
    const host = u.hostname.toLowerCase()
    if (!hostAllowed(host, declared) || (narrowed && !hostAllowed(host, narrowed))) {
      throw new SepareError(403, 'plugin_host_not_allowed', `Plugin "${name}" may not call ${host}`, {
        details: { plugin: name, host, allowed: narrowed ? declared.filter((h) => narrowed.includes(h)) : declared },
        hint: declared.length ? 'Only the hosts in the plugin manifest\'s network.hosts (and URL options in network.optionHosts, and with network.siteHosts the project\'s site URLs) are allowed' : 'Declare the hosts the plugin calls in its manifest: "network": { "outbound": true, "hosts": ["api.example.com"] }',
      })
    }
    const headers: Record<string, string> = {}
    if (init.headers instanceof Headers) init.headers.forEach((v, k) => { headers[k] = v })
    else if (isObj(init.headers)) for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v)
    const body = init.body == null ? undefined : typeof init.body === 'string' || init.body instanceof Uint8Array ? init.body : init.body instanceof ArrayBuffer ? new Uint8Array(init.body) : (() => { throw new SepareError(400, 'bad_request', 'ctx.fetch body must be a string or bytes') })()
    const timeoutMs = Math.min(Math.max(1000, init.timeoutMs ?? 30_000), 300_000)
    const maxBytes = Math.min(Math.max(1024, init.maxBytes ?? 5 * MB), 50 * MB)
    let res
    try {
      res = await outboundRequest(u.toString(), { method: init.method ?? 'GET', headers, body, timeoutMs, maxBytes, maxRedirects: 0, allowPrivate: allowPrivateNetwork(app.config.publicUrl) || undefined }) // the policy of webhooks and automation steps
    } catch (e) {
      if (e instanceof SepareError) throw e // invalid_url, private_address, too_large
      const timeout = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError'
      throw new SepareError(timeout ? 504 : 502, timeout ? 'plugin_fetch_timeout' : 'plugin_fetch_failed', timeout ? `${host} did not answer within ${Math.round(timeoutMs / 1000)} s` : `${host} is unreachable: ${(e as Error)?.message ?? e}`, { details: { plugin: name, host }, hint: 'Try again in a moment' })
    }
    const nullBody = res.status === 204 || res.status === 205 || res.status === 304
    return new Response(nullBody ? null : new Uint8Array(res.body), { status: res.status < 200 ? 502 : res.status, headers: res.headers })
  }

  // ---------------------------------------------------------------- ctx.audit
  const audit = (action: string, details?: Obj, target?: { type: string; id: string }) => {
    const a = String(action ?? '')
    const prefix = `plugin.${name}.`
    const full = a.startsWith(prefix) ? a : `${prefix}${a}`
    if (!/^plugin\.[a-z0-9-]+\.[a-zA-Z0-9_.-]{1,64}$/.test(full)) throw new SepareError(400, 'bad_request', 'ctx.audit(action): action must be 1-64 letters, digits, ".", "_" or "-"')
    app.activity.record({ action: full as `plugin.${string}`, projectId: pid, dataset: ds?.name ?? null, actor: access ?? undefined, target: target ? { type: String(target.type), id: String(target.id) } : undefined, details: isObj(details) ? details : undefined })
  }

  // ---------------------------------------------------------------- ctx.cache
  const cache = {
    get: <T = unknown>(key: string) => host.cache.get(pid, name, key) as T | undefined,
    set: (key: string, value: unknown, opts?: CacheSetOptions) => host.cache.set(pid, name, key, value, opts),
    delete: (key: string) => host.cache.delete(pid, name, key),
    invalidate: (opts?: { tag?: string }) => host.cache.invalidate(pid, name, opts),
    async wrap<T>(key: string, fn: () => T | Promise<T>, opts?: CacheSetOptions): Promise<T> {
      const hit = host.cache.get(pid, name, key)
      if (hit !== undefined) return hit as T
      const v = await fn()
      if (v !== undefined) host.cache.set(pid, name, key, v, opts)
      return v
    },
  }

  // ---------------------------------------------------------------- ctx.configure
  const configure = (patch: { options?: Obj }) => {
    const a = needPrincipal(access, 'ctx.configure')
    assertCan(a, 'admin')
    if (!isObj(patch) || !isObj(patch.options)) throw new SepareError(400, 'bad_request', 'ctx.configure({ options }) needs an options object to merge')
    const current = host.app.plugins.projectSettings(host.app.project(pid), name).options ?? {}
    const r = host.configure(pid, name, { options: { ...current, ...patch.options } }) as { options: Obj; secrets: Obj }
    host.cache.clearPlugin(name, pid)
    app.activity.record({ action: `plugin.${name}.configure`, projectId: pid, actor: a, details: { keys: Object.keys(patch.options) } })
    return { options: r.options, secrets: r.secrets }
  }

  // ---------------------------------------------------------------- ctx.purge
  // The CDN keeps public answers of the plugin's routes by tag, and a publish drops them. For what changes them without a
  // publish (new addresses of share cards). Quiet: without a purge target, or for a private dataset, nothing is sent.
  const purge = (tags: string[]) => {
    const a = needPrincipal(access, 'ctx.purge')
    if (a.principal.kind === 'anonymous') throw unauthorized('Emptying the CDN needs a session or a token')
    const settings = project.settings.cache?.purge
    const own = (Array.isArray(tags) ? tags : []).filter((t) => typeof t === 'string' && /^[\w:.-]{1,200}$/.test(t)).slice(0, 100).map((t) => pluginCustomTag(pid, t))
    if (!settings || !ds || ds.visibility !== 'public' || !own.length) return false
    purger(app).purgeAndAgain(pid, ds.name, settings, own)
    return true
  }

  // ---------------------------------------------------------------- ctx.plugins
  const plugins = {
    enabled: (other: string) => host.isEnabled(project, other),
    list: () => host.pluginNames().filter((n) => host.isEnabled(project, n)),
    /**
     * 0.20 (TES-328): run an MCP tool of another plugin enabled in this project as the caller: the tool's permission
     * is checked, its own audit and limits apply. AI Assist uses it to let another plugin's route check a document.
     */
    callTool: async (tool: string, args: Obj = {}) => {
      needPrincipal(access, 'ctx.plugins.callTool')
      const c = needCtx('ctx.plugins.callTool')
      if (typeof tool !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(tool)) throw new SepareError(400, 'bad_request', 'ctx.plugins.callTool needs a tool name, e.g. "seo_audit"')
      return host.callTool(project, c, name, tool, isObj(args) ? args : {})
    },
    /**
     * 0.30 (TES-327): run a route of another plugin enabled in this project, in-process and as the caller (anonymous
     * callers stay anonymous). Only plugins listed in the caller's `calls` may be called; the path is relative to the
     * target's routes (`/${ctx.project.id}/robots`) and the dataset of this context is passed on. Resolves with
     * `{ status, headers, data }` (JSON answers parsed); an error answer throws with the target's code and hint.
     */
    call: (target: string, method: string, path: string, opts: { query?: Record<string, unknown>; body?: unknown } = {}) => {
      const a = needPrincipal(access, 'ctx.plugins.call')
      return host.callRoute(project, ds, a, name, target, { method, path, query: isObj(opts) && isObj(opts.query) ? opts.query : undefined, body: isObj(opts) ? opts.body : undefined })
    },
  }

  // ---------------------------------------------------------------- ctx.schema
  // 0.20 (TES-328): the effective schema (plugin types included) as the caller may see it: callers without content:read
  // in the dataset get the public schema (no private types). Copies; changing them changes nothing.
  const schemaFor = () => {
    const idx = app.schemas.get(pid)
    // TES-816: without a dataset, content:read anywhere in the project (a credential with only analytics:read gets the public schema).
    return access && (ds ? canReadPrivate(access, ds.name) : access.perms.has('content:read')) && access.principal.kind !== 'anonymous' ? idx : publicSchema(idx)
  }
  const schema = {
    get version() { return app.schemas.get(pid).version },
    types: () => structuredClone(schemaFor().expanded.types),
    type: (typeName: string) => { const t = schemaFor().expanded.types.find((x) => x.name === typeName); return t ? structuredClone(t) : null },
    // The field that names documents of a type, by the core's one rule (src/schema/title.ts); null for a type without one.
    titleField: (typeName: string) => titleField(schemaFor().expanded.types.find((x) => x.name === typeName)) ?? null,
    // TES-569: who wrote a document, read like the core reads it (feeds, archives): the byline, else the single author field.
    authorship: (typeName: string, opts?: { fallback?: string }) => {
      const t = schemaFor().expanded.types.find((x) => x.name === typeName)
      const fallback = typeof opts?.fallback === 'string' ? opts.fallback : undefined
      const a = authorshipField(t, fallback)
      return a ? { field: a.field.name, kind: a.kind, to: authorshipTargets(t, fallback), roles: a.kind === 'byline' ? bylineRoles(a.field) : [{ value: 'author', title: 'Author' }] } : null
    },
    authorsOf: (doc: unknown, opts?: { fallback?: string }) => {
      if (!isObj(doc) || typeof doc._type !== 'string') return []
      return authorsOf(doc, schemaFor().expanded.types.find((x) => x.name === doc._type), { fallback: typeof opts?.fallback === 'string' ? opts.fallback : undefined })
    },
    // What a plugin may put in public (a share card), whoever asks: a person who sees private fields gets the same list
    // as an anonymous visitor. With a document, a field its `hidden` hides there is left out; a condition on a field the
    // public cannot see counts as hidden.
    publicFields: (typeName: string, doc?: unknown) => {
      const t = publicSchema(app.schemas.get(pid)).expanded.types.find((x) => x.name === typeName && x.type === 'document')
      if (!t) return []
      const names = new Set(t.fields.map((f) => f.name))
      const shows = (f: (typeof t.fields)[number]) => {
        if (!isObj(doc) || !f.hidden) return f.hidden !== true
        if (f.hidden === true || conditionFields(f.hidden).some((p) => !names.has(p.replace(/^\//, '').split('.')[0]))) return false
        return !evaluateCondition(f.hidden, { parents: [doc], root: doc, match: (pattern, value) => safeRegexTest(pattern, value) !== false })
      }
      return structuredClone(t.fields.filter(shows))
    },
    isPublic: (doc: unknown) => isObj(doc) && typeof doc._type === 'string' && !isPrivateDoc(doc as { _type: string }, privacyOf(app.schemas.get(pid))),
  }

  return { routes, assets, llm, fetch: pluginFetch, audit, cache, purge, configure, can: canDo, plugins, schema }
}

/** `ctx.project.modules`: which optional modules are on in the project (the SEO plugin reads whether the firewall is on). */
export function projectModules(app: App, projectId: string): Record<string, boolean> {
  return Object.fromEntries(moduleStates(app, projectId).map((m) => [m.name, m.enabled]))
}
