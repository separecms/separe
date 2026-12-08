// TES-587: plugin file sources (definePlugin({ fileSources: [...] }), docs/reference/plugin-api/routes-and-tools.md#file-sources). Each
// becomes a FileSource with the id `<plugin>.<name>` in the projects where the plugin is on. What a plugin returns is
// checked and cut to size here: ids, names and types are cleaned, a type that is not a plain MIME type becomes
// application/octet-stream, uploader ids must be user ids. The plugin runs with the caller's context (ctx.can), and a
// plugin that throws is recorded in its health and shows no files instead of breaking the list.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Project } from '../store/types.ts'
import type { LoadedPlugin } from '../plugins/runtime.ts'
import { setPluginFileSources, FILE_STATES, type FileSource, type SourceFile, type FileState } from './registry.ts'
import { SepareError } from '../lib/errors.ts'

/** Files one plugin source lists per dataset, and bytes of one file it may hand over. */
export const PLUGIN_FILE_LIMITS = { files: 10_000, bytes: 50 * 1024 * 1024 } as const

interface PluginFileSourceDef {
  name: string; label: string; description?: string; deleteRule?: string
  list(ctx: unknown): unknown
  read(ctx: unknown, id: string): unknown
  delete?(ctx: unknown, ids: string[]): unknown
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '')

function fileOf(v: unknown): SourceFile | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const id = typeof o.id === 'string' && o.id && o.id.length <= 200 && !/[\u0000-\u001f]/.test(o.id) ? o.id : null
  if (!id) return null
  const mime = typeof o.mimeType === 'string' && /^[a-z]+\/[a-z0-9][a-z0-9.+-]{0,100}$/i.test(o.mimeType) ? o.mimeType.toLowerCase() : 'application/octet-stream'
  const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size >= 0 ? Math.floor(o.size) : 0
  const created = typeof o.createdAt === 'string' && Number.isFinite(Date.parse(o.createdAt)) ? new Date(Date.parse(o.createdAt)).toISOString() : ''
  const state = (FILE_STATES as readonly string[]).includes(String(o.state)) ? o.state as FileState : 'live'
  const by = typeof o.uploadedBy === 'string' && /^usr_[A-Za-z0-9]{1,40}$/.test(o.uploadedBy) ? o.uploadedBy : null
  const uses = Array.isArray(o.usedIn) ? o.usedIn.slice(0, 20) : []
  const subjects = Array.isArray(o.subjects) ? o.subjects.filter((s): s is string => typeof s === 'string' && s.includes('@') && s.length <= 320).map((s) => s.trim().toLowerCase()).slice(0, 20) : []
  return {
    id, name: clean(o.name, 300) || id.slice(0, 120), mimeType: mime, size, createdAt: created, state, private: true,
    uploadedBy: by ? { kind: 'user', id: by } : null,
    usedIn: uses.filter((u): u is Record<string, unknown> => !!u && typeof u === 'object').map((u, i) => ({
      kind: 'other' as const, id: clean(u.documentId, 200) || `use-${i}`, label: clean(u.label, 200) || null,
      ...(typeof u.documentId === 'string' && typeof u.documentType === 'string' ? { kind: 'document' as const, documentId: clean(u.documentId, 200), documentType: clean(u.documentType, 100) } : {}),
    })),
    ...(subjects.length ? { subjects } : {}),
  }
}

function adapt(app: App, lp: LoadedPlugin, def: PluginFileSourceDef): FileSource {
  const id = `${lp.name}.${def.name}`
  const pctx = (ctx: Ctx) => app.plugins.context(lp, ctx.project, ctx.ds, ctx.access)
  const list = async (ctx: Ctx): Promise<SourceFile[]> => {
    try {
      const r = await def.list(pctx(ctx))
      if (!Array.isArray(r)) throw new Error('list must return an array of files')
      const seen = new Set<string>()
      const out: SourceFile[] = []
      for (const x of r.slice(0, PLUGIN_FILE_LIMITS.files)) { const f = fileOf(x); if (f && !seen.has(f.id)) { seen.add(f.id); out.push(f) } }
      return out
    } catch (e) { app.plugins.recordFailure(lp, `fileSources.${def.name}.list`, ctx.project.id, e); return [] }
  }
  return {
    id, plugin: lp.name, label: clean(def.label, 80) || id, description: clean(def.description, 300) || `Files of the ${lp.name} plugin.`,
    ...(typeof def.delete === 'function' ? { deleteRule: clean(def.deleteRule, 300) || 'The plugin deletes the file.' } : {}),
    list: (_app, ctx) => list(ctx),
    async get(_app, ctx, fid) { return (await list(ctx)).find((f) => f.id === fid) },
    async open(_app, ctx, file) {
      let r: unknown
      try { r = await def.read(pctx(ctx), file.id) } catch (e) { app.plugins.recordFailure(lp, `fileSources.${def.name}.read`, ctx.project.id, e); return null }
      if (r === null || r === undefined) return null
      const bytes = r instanceof Uint8Array ? r : r instanceof ArrayBuffer ? new Uint8Array(r) : null
      if (!bytes) { app.plugins.recordFailure(lp, `fileSources.${def.name}.read`, ctx.project.id, new Error('read must return a Uint8Array, an ArrayBuffer or null')); return null }
      if (bytes.byteLength > PLUGIN_FILE_LIMITS.bytes) throw new SepareError(413, 'too_large', `A plugin file is at most ${PLUGIN_FILE_LIMITS.bytes / 1048576} MB here`, { hint: 'Download it through the plugin' })
      return { bytes }
    },
    ...(typeof def.delete === 'function' ? {
      async delete(_app: App, ctx: Ctx, files: SourceFile[], o: { dryRun: boolean }) {
        const ids = files.map((f) => f.id)
        if (o.dryRun) return { deleted: ids, skipped: [] }
        let r: unknown
        try { r = await def.delete!(pctx(ctx), ids) } catch (e) {
          app.plugins.recordFailure(lp, `fileSources.${def.name}.delete`, ctx.project.id, e)
          return { deleted: [], skipped: ids.map((x) => ({ id: x, code: 'plugin_failed', reason: 'The plugin could not delete it' })) }
        }
        const done = new Set(Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [])
        return { deleted: ids.filter((x) => done.has(x)), skipped: ids.filter((x) => !done.has(x)).map((x) => ({ id: x, code: 'plugin_refused', reason: 'The plugin kept it' })) }
      },
    } : {}),
  }
}

setPluginFileSources((app: App, project: Project) => {
  const out: FileSource[] = []
  for (const lp of app.plugins.enabledFor(project)) {
    const defs = (lp.def as { fileSources?: unknown }).fileSources
    if (!Array.isArray(defs)) continue
    for (const d of defs) {
      if (!d || typeof d !== 'object' || typeof (d as PluginFileSourceDef).list !== 'function' || typeof (d as PluginFileSourceDef).read !== 'function') continue
      if (typeof (d as PluginFileSourceDef).name !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test((d as PluginFileSourceDef).name)) continue
      out.push(adapt(app, lp, d as PluginFileSourceDef))
    }
  }
  return out
})
