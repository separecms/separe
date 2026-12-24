// TES-982: does a call of an agent make private files public? Judged by its effect, not by its arguments: a move out of a
// private folder and the deletion of one count like `visibility: "public"`. The agent policy asks here before the call
// (policyFor of the media tools and of call_api), with the plan of the change itself, so the two cannot disagree. The
// change checks its permission again when it runs. Sharing private files with a preview link counts too: they stay private,
// but whoever has the link opens them.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Obj } from '../lib/json.ts'
import { PUBLIC_MEDIA } from '../mcp/policy.ts'
import { mediaLibrary } from './library.ts'
import { assetFolders } from './folders.ts'
import { can } from '../auth/permissions.ts'
import { previewLinks } from '../preview-links/service.ts'
import { newFileVisibility } from './settings.ts'
import type { VisibilityEffect } from './visibility-plan.ts'

export type MediaChange =
  | { kind: 'files'; ids: unknown; folder?: unknown; visibility?: unknown }
  | { kind: 'folder'; folder: string; parent?: unknown; visibility?: unknown }
  | { kind: 'delete-folder'; folder: string; moveTo?: unknown }
  | { kind: 'upload'; visibility?: unknown }
  | { kind: 'share'; files: unknown }
  | { kind: 'reshare'; link: string; patch: Obj }

type Counted = Pick<VisibilityEffect, 'allowed'> & { toPublic: number }

function effectOf(app: App, ctx: Ctx, c: MediaChange): Counted | null {
  if (c.kind === 'files') {
    if (c.visibility !== 'public' && c.folder === undefined) return null
    const e = mediaLibrary(app).effect(ctx, c)
    return e && { allowed: e.allowed, toPublic: e.toPublic.length }
  }
  if (c.kind === 'folder') {
    if (c.visibility !== 'public' && c.parent === undefined) return null
    return assetFolders(app).update(ctx, c.folder, { parent: c.parent, visibility: c.visibility, dryRun: true }).effect
  }
  if (c.kind === 'share' || c.kind === 'reshare') {
    const links = previewLinks(app)
    if (c.kind === 'reshare') return { allowed: true, toPublic: links.privateFilesWidened(ctx.project, ctx.access, c.link, c.patch) }
    return { allowed: can(ctx.access, 'preview:share', ctx.ds.name) && !links.shareRefusal(ctx.project, ctx.access), toPublic: links.privateFilesOf(ctx, { files: c.files }) }
  }
  if (c.kind === 'delete-folder') return assetFolders(app).deletion(ctx, c.folder, { moveTo: c.moveTo, dryRun: true }).effect
  // A new file asked to be public where the project keeps new files private.
  return c.visibility === 'public' && newFileVisibility(ctx.project.settings.media) === 'private' ? { allowed: true, toPublic: 1 } : null
}

/**
 * How many private files the change makes public or hands to anyone with a link; 0 when it opens none, when the caller may not (the change refuses it at
 * once, no person is asked) and when it is not valid (the change says why).
 */
export function opens(app: App, ctx: () => Ctx, c: MediaChange): number {
  try { const e = effectOf(app, ctx(), c); return e?.allowed ? e.toPublic : 0 } catch { return 0 }
}

/** The groups a media call counts as besides "media": opening files is publishing, and asks on its own. */
export const opensGroups = (app: App, ctx: () => Ctx, c: MediaChange): string[] => (opens(app, ctx, c) ? ['content.publish', PUBLIC_MEDIA] : [])

const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {})
const text = (v: string) => { try { return decodeURIComponent(v) } catch { return v } }

/** The media change an HTTP call makes (`rest`: the path after /p/<project>/<version>), with its dataset (undefined: the default); null for other calls. */
export function mediaChangeOf(method: string, rest: string, query: unknown, body: unknown): { dataset?: string; change: MediaChange } | null {
  const q = obj(query), b = obj(body)
  if (rest === '/preview-links') return method === 'POST' && b.files !== undefined ? { dataset: typeof b.dataset === 'string' && b.dataset ? b.dataset : undefined, change: { kind: 'share', files: b.files } } : null
  const link = /^\/preview-links\/([^/]+)$/.exec(rest)
  if (link) return method === 'PATCH' ? { change: { kind: 'reshare', link: text(link[1]), patch: b } } : null
  let m = /^\/assets\/(images|files|import)\/([^/]+)$/.exec(rest)
  if (m) return method === 'POST' ? { dataset: text(m[2]), change: { kind: 'upload', visibility: m[1] === 'import' ? b.visibility : q.visibility } } : null
  m = /^\/assets\/([^/]+)\/bulk$/.exec(rest)
  if (m) return method === 'POST' && b.action === 'update' ? { dataset: text(m[1]), change: { kind: 'files', ids: b.ids, folder: b.folder, visibility: b.visibility } } : null
  m = /^\/assets\/([^/]+)\/folders\/([^/]+)$/.exec(rest)
  if (!m) return null
  const dataset = text(m[1]), folder = text(m[2])
  if (method === 'PATCH') return { dataset, change: { kind: 'folder', folder, parent: b.parent, visibility: b.visibility } }
  return method === 'DELETE' ? { dataset, change: { kind: 'delete-folder', folder, moveTo: q.moveTo } } : null
}
