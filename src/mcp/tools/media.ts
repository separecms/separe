// WS-P (TES-227): media library tools for agents. Same service as the Studio (src/media/library.ts): list and detail,
// metadata (update_assets: one asset or many, 0.121 FAM-2), the next version of a file (replace_asset: a new file, an
// earlier version or an image edit, 0.121 FAM-1), deletes, warming, near-duplicates, storage and folders (FAM-3).
import { registerToolProvider, toolHelpers, ANN, type ToolExplain } from '../registry.ts'
import { allowPrivateNetwork } from '../../lib/outbound.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import type { Ctx } from '../../content/service.ts'
import type { Obj } from '../../lib/json.ts'
import { fetchUrl } from '../../media/media.ts'
import { ASSET_KINDS } from '../../media/kinds.ts'
import { mediaLibrary, parseListQuery, SORTS, LIST_PAGE, type LibraryAsset } from '../../media/library.ts'
import { assetFolders, MAX_FOLDER_DEPTH } from '../../media/folders.ts' // TES-546
import { opens, opensGroups, type MediaChange } from '../../media/opens.ts' // TES-982
import type { VisibilityEffect } from '../../media/visibility-plan.ts'
import { pagingProps } from './_api.ts' // TES-539
import { mediaStats, parseStatsQuery, type LargestFile } from '../../media/stats.ts' // RR
import { signedAssetUrl } from '../../media/private.ts' // TES-452
import { editImage } from '../../media/edit.ts' // TES-547

const { obj, dataset, dryRun } = toolHelpers
/** Replace and restore with scope "all" (the default) rewrite published documents: they count as content.publish too. */
const publishingScope = (a: Obj) => ({ group: 'media', readOnly: a.dryRun === true, ...(a.scope === 'drafts' ? {} : { also: ['content.publish'] }) })
const strs = (description: string) => ({ type: 'array', items: { type: 'string' }, description })
/** Compact asset summary for agents (no LQIP data URIs, hashes or storage paths); upload_asset answers with it too. */
export function summary(a: LibraryAsset): Obj {
  const m = (a.metadata ?? {}) as Obj
  const out: Obj = {
    _id: a._id, kind: a.kind, mimeType: a.mimeType, filename: a.originalFilename ?? null, title: a.title || null, altText: a.altText || null,
    size: a.size, tags: a.tags ?? [], createdAt: a._createdAt, usageCount: a.usageCount, uploadedBy: a.uploadedBy?.name ?? null, url: a.url,
  }
  if (a.suggestedTags) out.suggestedTags = a.suggestedTags // TES-549
  if (m.dimensions) out.dimensions = m.dimensions
  if (m.duration !== undefined) out.duration = m.duration
  if (m.pages !== undefined) out.pages = m.pages
  if (a.creditLine) out.creditLine = a.creditLine
  if (a.license) out.license = a.license
  if (a.hotspot) out.hotspot = a.hotspot
  if (a.crop) out.crop = a.crop
  if (a.folder) out.folder = a.folder // TES-546: a folder id (list_asset_folders names it)
  // TES-982: only what differs from the usual public file.
  if (a.visibility === 'private') { out.visibility = 'private'; if (a.privateBecauseOf) out.privateBecauseOf = a.privateBecauseOf; if (a.publicCopies) out.publicCopies = a.publicCopies }
  return out
}

registerToolProvider((tc) => {
  const { app } = tc
  const lib = mediaLibrary(app)
  const folders = assetFolders(app)
  const folderArg = (what: string) => ({ type: 'string', description: `${what}: a folder id (fld_…), a path of names from the top level such as "Brand/Campaign" (case-insensitive), or "root" for the top level` })
  // TES-982: a change that makes private files public also counts as publishing and as "Make media public".
  const at = (a: Obj) => (): Ctx => ({ project: tc.project, ds: app.dataset(tc.project, typeof a.dataset === 'string' ? a.dataset : undefined), access: tc.access })
  const folderChange = (a: Obj): MediaChange | null => (a.action === 'delete' ? { kind: 'delete-folder', folder: String(a.folder), moveTo: a.moveTo }
    : a.action === 'create' || !a.folder ? null : { kind: 'folder', folder: String(a.folder), parent: a.action === 'move' ? a.parent : undefined, visibility: a.visibility })
  const filesChange = (a: Obj): MediaChange => ({ kind: 'files', ids: a.ids, folder: a.folder, visibility: a.visibility })
  const folderPolicy = (a: Obj) => { const c = folderChange(a); return { group: 'media', readOnly: a.dryRun === true, also: c ? opensGroups(app, at(a), c) : [] } }
  /** For the person who decides it: how many files the call opens, whatever its arguments say. */
  const opening = (a: Obj, c: MediaChange | null): ToolExplain | undefined => {
    const n = c ? opens(app, at(a), c) : 0
    return n ? { headline: `Make ${n === 1 ? '1 private file' : `${n} private files`} public`, consequence: 'Anyone with the address can open them, and public queries list them. Copies that browsers and other sites keep cannot be taken back.' } : undefined
  }
  const fields = {
    title: { type: 'string' }, altText: { type: 'string', description: 'Alt text in the default locale' },
    altTextI18n: { type: 'object', additionalProperties: { type: 'string' }, description: 'Alt text in other locales, e.g. { "de": "…" }' },
    description: { type: 'string' }, tags: strs('Replaces the tag list'), creditLine: { type: 'string', description: 'Credit, e.g. "Photo: Jane Doe"' },
    source: { type: 'object', properties: { name: { type: 'string' }, url: { type: 'string' }, id: { type: 'string' }, prompt: { type: 'string' }, model: { type: 'string' } }, additionalProperties: false, description: 'Where the file comes from; AI-generated images also carry prompt and model' },
    license: { type: 'string', description: 'Licence, e.g. "CC BY 4.0"' },
    // TES-230: image defaults used by image fields that set neither hotspot nor crop.
    hotspot: { type: ['object', 'null'], properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
      description: 'Images only: default focal point { x, y, width, height } as fractions 0–1 (x/y = centre). Used by image fields that set neither hotspot nor crop.' },
    crop: { type: ['object', 'null'], properties: { top: { type: 'number' }, bottom: { type: 'number' }, left: { type: 'number' }, right: { type: 'number' } },
      description: 'Images only: default crop { top, bottom, left, right }, the fraction cut from each side.' },
  }
  /** 0.121 (FAM-2): the fields that describe one file; the rest (credit, licence, source, tags, folder) apply to many. */
  const PER_FILE = ['title', 'altText', 'altTextI18n', 'description', 'tags', 'hotspot', 'crop']
  const updateAssets = async (ctx: Ctx, a: Obj) => {
    const ids = Array.isArray(a.ids) ? [...new Set(a.ids.map(String))] : []
    if (!ids.length) throw new SepareError(400, 'bad_request', 'ids is required (asset ids)', { hint: 'Find asset ids with list_assets' })
    const set = (a.set ?? {}) as Obj
    if (typeof set !== 'object' || Array.isArray(set)) throw badRequest('set must be an object of asset fields')
    const own = Object.keys(set).filter((k) => PER_FILE.includes(k))
    if (own.length && ids.length > 1) {
      throw new SepareError(400, 'invalid_asset_field', `${own.join(', ')} describe${own.length === 1 ? 's' : ''} one file: pass exactly one id`, { details: { fields: own },
        hint: 'Call update_assets once per file for these fields; creditLine, license, source, addTags, removeTags and folder apply to many ids' })
    }
    const dryRun = a.dryRun === true
    const changes = new Map<string, Set<string>>()
    const note = (id: string, fields: string[]) => { if (fields.length) { const c = changes.get(id) ?? new Set<string>(); for (const f of fields) c.add(f); changes.set(id, c) } }
    let transactionId: string | null = null, asset: LibraryAsset | null = null, versions: string[] | undefined, effect: VisibilityEffect | undefined
    // One file's own fields (and the shared ones and tag changes sent with them) are one write of that file.
    let tagsDone = false
    if (own.length) {
      const fileSet = { ...set }
      if (Array.isArray(a.addTags) || Array.isArray(a.removeTags)) {
        const base = (Array.isArray(set.tags) ? set.tags : (lib.get(ctx, ids[0]).tags as string[] | undefined) ?? []).map(String)
        const remove = new Set(((a.removeTags as unknown[]) ?? []).map((t) => String(t).toLowerCase()))
        const add = ((a.addTags as unknown[]) ?? []).map(String).filter((t) => !base.some((b) => b.toLowerCase() === t.toLowerCase()))
        fileSet.tags = [...base, ...add].filter((t) => !remove.has(t.toLowerCase()))
        tagsDone = true
      }
      const r = lib.update(ctx, ids[0], fileSet, { dryRun })
      note(ids[0], r.changed)
      transactionId = r.transactionId
      asset = r.asset
    }
    const shared: Obj = own.length ? {} : { ...set }
    for (const k of ['addTags', 'removeTags', 'folder', 'visibility'] as const) if (a[k] !== undefined && !(tagsDone && (k === 'addTags' || k === 'removeTags'))) shared[k] = a[k]
    if (!own.length || Object.keys(shared).length) {
      const r = await lib.bulk(ctx, { action: 'update', ids, dryRun, ...shared }) as { changes: { id: string; fields: string[] }[]; versions?: string[]; effect?: VisibilityEffect; transactionId: string | null }
      for (const c of r.changes) note(c.id, c.fields)
      transactionId = r.transactionId ?? transactionId
      versions = r.versions
      effect = r.effect
    }
    if (ids.length === 1 && !(dryRun && asset)) asset = lib.decorate(ctx, [lib.get(ctx, ids[0])])[0]
    return {
      updated: ids.filter((id) => changes.has(id)), unchanged: ids.filter((id) => !changes.has(id)),
      changes: [...changes].map(([id, f]) => ({ id, fields: [...f].sort() })), ...(versions?.length ? { versions } : {}),
      // TES-982: who may open the files after a move or a change of visibility.
      ...(effect && (a.visibility !== undefined || effect.toPrivate.length || effect.toPublic.length) ? { effect: { ...effect, toPrivate: effect.toPrivate.length, toPublic: effect.toPublic.length } } : {}),
      ...(asset ? { asset: summary(asset) } : {}), transactionId: dryRun ? null : transactionId, dryRun,
    }
  }
  return [
    {
      name: 'list_assets', toolset: 'media', title: 'List media assets', perm: 'content:read', group: 'content.read', annotations: { title: 'List media assets', ...ANN.read },
      description: 'Search and filter the media library (images, SVGs, PDFs, documents, video, audio, archives). Filters combine with AND; '
        + 'list values with OR. from/to filter the upload time (a YYYY-MM-DD date is the whole UTC day). '
        + 'Returns { assets, page, pageSize, total, pages, sort, order, facets }: one page (page from 1, pageSize default 20, max 200), sorted by created (upload time, the default), name or size. '
        + 'Use usage: "unused" to find files no document references. Put an image into a field as { "_type": "image", "asset": { "_type": "reference", "_ref": "<id>" } }.',
      inputSchema: obj({
        kind: { anyOf: [{ type: 'array', items: { type: 'string', enum: [...ASSET_KINDS] } }, { type: 'string' }], description: 'image (raster), vector (SVG), pdf, document (office, text), video, audio, archive, other. The string "image" matches both image and vector.' },
        mime: strs('MIME types, wildcards allowed: ["image/png", "video/*"]'), tags: strs('Any of these tags'),
        uploader: strs('Uploader ids (usr_… or tok_…) from facets.uploaders'), usage: { type: 'string', enum: ['used', 'unused', 'all'] },
        alt: { type: 'string', enum: ['missing', 'present', 'all'], description: 'Images with or without alt text in the default language (other kinds never match)' },
        from: { type: 'string', description: 'Uploaded on or after (YYYY-MM-DD or ISO timestamp)' }, to: { type: 'string', description: 'Uploaded on or before (YYYY-MM-DD or ISO timestamp)' },
        q: { type: 'string', description: 'Words matched against file name, title, alt text, description, tags and id' },
        accept: { type: 'string', description: 'A field accept list, e.g. "image/*,.pdf"' },
        visibility: { type: 'string', enum: ['public', 'private'] },
        folder: { type: 'string', description: 'Folder id, path or "root"' }, subfolders: { type: 'boolean', description: 'Also subfolders' },
        versions: { type: 'string', enum: ['current', 'all'], description: 'all: also earlier versions of replaced files (default current)' },
        ...pagingProps(SORTS, LIST_PAGE.defaultPageSize, LIST_PAGE.maxPageSize), dataset,
        suggested: { type: 'boolean', description: 'With AI tags waiting' },
      }),
      run: (a: Obj, ctx) => {
        if (a.kind === 'image') a = { ...a, kind: ['image', 'vector'] }
        const r = lib.list(ctx, parseListQuery(a))
        return { assets: r.assets.map(summary), page: r.page, pageSize: r.pageSize, total: r.total, pages: r.pages, sort: r.sort, order: r.order, facets: r.facets }
      },
    },
    {
      name: 'get_asset', toolset: 'media', title: 'Get media asset', perm: 'content:read', group: 'content.read', annotations: { title: 'Get media asset', ...ANN.read },
      description: 'One asset with everything an editor sees: metadata (EXIF, colours, duration, pages), the documents that use it, ready-made URLs (optimized, original, download, presets), '
        + 'optimization (canOptimize), history and versions (newest first; replace_asset { source: { version } } restores one). '
        + 'A private file (private-image-…, private-file-…) returns { asset, private: true, url, expiresAt }: a signed URL valid 5 minutes (images take transform parameters such as &w=800&auto=format).',
      inputSchema: obj({ id: { type: 'string', description: 'Asset id (image-…, file-…, or a private file\'s private-image-… / private-file-…); find ids with list_assets or in the documents that use them' }, delivery: { type: 'boolean', description: 'Images: also return what websites receive from the plain URL (format, bytes, dimensions of the optimized rendition)' }, dataset }, ['id']),
      run: async (a: Obj, ctx) => {
        // TES-452: private files are not in the media library; readers get their facts and a short-lived signed URL.
        if (String(a.id).startsWith('private-')) {
          const signed = signedAssetUrl(app, ctx, String(a.id))
          const d = app.content.viewFor(ctx, 'raw').byId(String(a.id)) as Obj
          const m = (d.metadata ?? {}) as Obj
          const asset: Obj = { _id: d._id, kind: d._type === 'separe.imageAsset' ? 'image' : 'file', mimeType: d.mimeType ?? null, filename: d.originalFilename ?? null, title: d.title || null, altText: d.altText || null, size: d.size ?? null, createdAt: d._createdAt ?? null }
          if (m.dimensions) asset.dimensions = m.dimensions
          return { asset, private: true, ...signed }
        }
        const d: Obj = await lib.detail(ctx, String(a.id))
        if (a.delivery && (d.optimization as Obj | undefined)?.delivery) d.delivered = await lib.rendition(ctx, String(a.id)) // QQ
        const { lqip: _l, dimensions: _dim, ...metadata } = ((d.asset as LibraryAsset).metadata ?? {}) as Obj // dimensions: in the summary
        return { ...d, asset: { ...summary(d.asset as LibraryAsset), description: (d.asset as Obj).description || null, source: (d.asset as Obj).source ?? null, altTextI18n: (d.asset as Obj).altTextI18n ?? {}, metadata } }
      },
    },
    {
      // 0.121 (FAM-2): one tool for asset metadata, one asset or up to 500 (update_asset and update_assets were two).
      // Asset metadata has no draft: edits are live at once (audit S-35), so "Ask before publishing" holds it (TES-528).
      name: 'update_assets', toolset: 'media', title: 'Update asset metadata', perm: 'assets:write', group: 'media',
      covers: ['PATCH /p/:pid/:ver/assets/:dataset/:assetId', 'POST /p/:pid/:ver/assets/:dataset/bulk'],
      also: ['content.publish'], policyFor: (a: Obj) => ({ group: 'media', also: ['content.publish', ...opensGroups(app, at(a), filesChange(a))], readOnly: a.dryRun === true }),
      explain: (a: Obj) => opening(a, filesChange(a)),
      annotations: { title: 'Update asset metadata', ...ANN.destructive },
      description: 'Change asset metadata, live at once (assets have no drafts; a policy that asks before publishing holds this tool). '
        + 'set: the fields to change (null or "" clears one); title, altText, altTextI18n, description, tags (replaces the list), hotspot and crop describe one file and need exactly one id. '
        + 'addTags and removeTags change each tag list; creditLine, license and source in set apply to every id; folder moves the files (list_asset_folders). '
        + 'visibility: "private" closes the files (their URLs answer 403, public queries leave them out), "public" opens them, which needs content:publish and waits for a person unless an admin turned that off; so does a move out of a private folder. '
        + 'Run it with dryRun: true first: effect says how many files change, stay private because of a folder, and which published documents lose a file. '
        + 'Returns { updated, unchanged, changes: [{ id, fields }], transactionId, dryRun }, and asset for one id. Write alt text that describes the image for screen readers.',
      inputSchema: obj({
        ids: strs('Asset ids (image-… or file-…), at most 500; find them with list_assets'),
        set: { type: 'object', properties: fields, additionalProperties: false, description: 'Fields to set; null or "" clears one' },
        addTags: strs('Tags to add to every asset'), removeTags: strs('Tags to remove from every asset'),
        folder: folderArg('Move every asset into this folder (the earlier versions of a file in use come along)'),
        visibility: { type: 'string', enum: ['public', 'private'], description: 'The files\' own state; a file in a private folder is private either way' },
        dryRun, dataset,
      }, ['ids']),
      run: (a: Obj, ctx) => updateAssets(ctx, a),
    },
    {
      // 0.121 (FAM-1): one tool for a file's next version: a new file, an earlier version (TES-545) or an edit (TES-547).
      name: 'replace_asset', toolset: 'media', untrustedOutput: true, egress: true, title: 'Replace asset file', perm: 'assets:write', group: 'media', confirm: true,
      covers: ['POST /p/:pid/:ver/assets/:dataset/:assetId/replace', 'POST /p/:pid/:ver/assets/:dataset/:assetId/restore', 'POST /p/:pid/:ver/assets/:dataset/:assetId/edit'],
      // A replace with scope "all" rewrites published documents: it is publishing for the agent policy ("Ask before publishing").
      also: ['content.publish'], policyFor: publishingScope,
      annotations: { title: 'Replace asset file', ...ANN.destructiveWrite, openWorldHint: true },
      description: 'Give a file its next version: source.url or source.base64 (a new file), source.version (an earlier version from get_asset versions) or source.edit (rotate, flip, crop or scale down the image). '
        + 'Ids are content hashes, so this makes a new asset that keeps the metadata, and repoints every reference in one transaction; the old file stays in versions. id must be the file in use. '
        + 'scope "all" (default) rewrites drafts and published documents and needs content:publish; "drafts" only drafts (live on publish). '
        + 'Run with dryRun: true first (documents, allowed; for an edit the new size and notes), then confirm: true.',
      inputSchema: obj({
        id: { type: 'string', description: 'The asset in use (image-… or file-…); find ids with list_assets' },
        source: {
          type: 'object', additionalProperties: false, description: 'Exactly one of url, base64, version or edit',
          properties: {
            url: { type: 'string', description: 'Public http(s) URL of the new file' }, base64: { type: 'string', description: 'The new file, base64-encoded (max 20 MB)' },
            filename: { type: 'string', description: 'With url or base64' }, deleteOld: { type: 'boolean', description: 'With url or base64: remove the old file when nothing uses it' },
            version: { type: 'string', description: 'An earlier version to make current again (an id from get_asset versions)' },
            edit: {
              type: 'object', additionalProperties: false, description: 'Applied in the order rotate, flip, crop, scale; still JPEG, PNG, WebP, AVIF and GIF only',
              properties: {
                rotate: { type: 'integer', enum: [0, 90, 180, 270, -90], description: 'Degrees clockwise' },
                flipHorizontal: { type: 'boolean' }, flipVertical: { type: 'boolean' },
                crop: { type: 'object', properties: { left: { type: 'integer' }, top: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' }, aspectRatio: { type: 'string', description: 'e.g. "16:9", centred on the focal point' } }, additionalProperties: false,
                  description: 'Pixels after rotate and flip, or { aspectRatio } alone' },
                maxWidth: { type: 'integer', minimum: 1, description: 'Scale down only' }, maxHeight: { type: 'integer', minimum: 1, description: 'Scale down only' },
              },
            },
          },
        },
        scope: { type: 'string', enum: ['all', 'drafts'] }, dryRun, dataset,
      }, ['id', 'source']),
      run: async (a: Obj, ctx) => {
        const from = (a.source ?? {}) as Obj
        const given = (['url', 'base64', 'version', 'edit'] as const).filter((k) => from[k] !== undefined && from[k] !== null && from[k] !== '')
        if (given.length !== 1) throw new SepareError(400, 'bad_request', given.length ? `Pass one of source.${given.join(', source.')}` : 'source needs url, base64, version or edit', { details: { given }, hint: 'source: { url } or { base64, filename } for a new file, { version } for an earlier version, { edit: { rotate, crop, … } } to edit the image' })
        const scope = a.scope === 'drafts' ? 'drafts' : 'all', dry = a.dryRun === true
        const out = (r: Obj) => ('asset' in r && r.asset ? { ...r, asset: summary(r.asset as LibraryAsset) } : r)
        if (given[0] === 'version') return out(await lib.restoreVersion(ctx, String(a.id), String(from.version), { scope, dryRun: dry }))
        if (given[0] === 'edit') {
          if (typeof from.edit !== 'object' || Array.isArray(from.edit)) throw badRequest('from.edit must be an object, e.g. { "rotate": 90 }')
          return out(await editImage(app, ctx, String(a.id), from.edit as Obj, { scope, dryRun: dry }))
        }
        lib.needWrite(ctx)
        let bytes: Uint8Array, filename = from.filename ? String(from.filename) : undefined
        if (given[0] === 'url') { const r = await fetchUrl(String(from.url), app.config.maxFileBytes, allowPrivateNetwork()); bytes = r.bytes; filename ??= r.filename }
        else {
          if (String(from.base64).length > 28 * 1048576) throw new SepareError(413, 'too_large', 'base64 uploads are limited to 20 MB', { hint: 'Pass from.url instead' })
          bytes = new Uint8Array(Buffer.from(String(from.base64), 'base64'))
        }
        return out(await lib.replace(ctx, String(a.id), bytes, { filename, scope, deleteOld: from.deleteOld === true, dryRun: dry }))
      },
    },
    {
      // TES-548: near-duplicate images.
      name: 'list_similar_assets', toolset: 'media', title: 'List similar images', perm: 'content:read', group: 'content.read', annotations: { title: 'List similar images', ...ANN.read },
      description: 'Near-duplicate images (re-saved, resized or lightly edited copies, by a perceptual hash). With id: { similar: [{ _id, title, url, dimensions, distance, similarity }] }, nearest first; '
        + 'distance is how many of 128 bits differ (0-4 the same picture, up to 12 a close copy); pageSize is how many (1-100, default 20); hashed false means no usable hash. '
        + 'Without id: every image that has a near-duplicate, paged like list_assets. A warning only: flat graphics can look alike, so check before deleting or replacing.',
      inputSchema: obj({
        id: { type: 'string', description: 'Image asset id (image-…); without it, every image that has a near-duplicate' },
        maxDistance: { type: 'number', description: 'With id: how many of 128 bits may differ, 0-32 (default 12; lower finds closer copies only)' },
        tags: strs('Without id: any of these tags'), folder: { type: 'string', description: 'Without id: a folder id, path or "root"' },
        ...pagingProps(SORTS, LIST_PAGE.defaultPageSize, LIST_PAGE.maxPageSize), dataset,
      }),
      run: (a: Obj, ctx) => {
        // TES-548: the "Near-duplicates" filter lives here, not on list_assets (the core tool list stays small).
        if (a.id === undefined || a.id === null || a.id === '') {
          const { maxDistance: _m, dataset: _d, ...rest } = a
          const r = lib.list(ctx, parseListQuery({ ...rest, duplicates: true }))
          return { assets: r.assets.map(summary), page: r.page, pageSize: r.pageSize, total: r.total, pages: r.pages, sort: r.sort, order: r.order }
        }
        // TES-638: with id, pageSize is how many of the nearest (1-100, default 20): one list, no limit next to page.
        return lib.similar(ctx, String(a.id), { maxDistance: a.maxDistance === undefined ? undefined : Number(a.maxDistance), limit: a.pageSize === undefined ? undefined : Math.min(100, Number(a.pageSize)) })
      },
    },
    {
      // TES-542: delete many assets with the reference checks of the single delete.
      name: 'delete_assets', toolset: 'media', title: 'Delete assets', perm: 'assets:write', group: 'media', confirm: true,
      covers: ['DELETE /p/:pid/:ver/assets/:dataset/:assetId'],
      also: ['content.publish'], policyFor: (a: Obj) => ({ group: 'media', also: ['content.publish'], readOnly: a.dryRun === true }),
      annotations: { title: 'Delete assets', ...ANN.destructive },
      description: 'Delete up to 500 assets (they go to the Trash: list_deleted_documents and restore_deleted_document bring them back). An asset that documents use is blocked unless force: true, which leaves those references pointing at nothing '
        + 'and needs write access to every type that uses it; documents outside your read scope block it even with force. Deleting the file in use also deletes its earlier versions (get_asset versions; the same checks apply to them); deleting an earlier version deletes only it. Returns { deleted, deletedVersions, blocked: [{ id, referencedBy, versions?, outsideScope?, notWritable? }], dryRun }. '
        + 'Run with dryRun: true first, then confirm: true. To swap a file everywhere instead, use replace_asset.',
      inputSchema: obj({ ids: strs('Asset ids (image-… or file-…), at most 500'), force: { type: 'boolean', description: 'Also delete assets that documents still use (their references break)' }, dryRun, dataset }, ['ids']),
      run: (a: Obj, ctx) => lib.bulk(ctx, { action: 'delete', ids: a.ids, force: a.force === true, dryRun: a.dryRun === true }),
    },
    {
      // RR: the Storage overview of the media library.
      name: 'get_media_stats', toolset: 'media', title: 'Media storage overview', perm: 'content:read', group: 'content.read', annotations: { title: 'Media storage overview', ...ANN.read },
      description: 'How much space the media library takes and where it goes, for one dataset: totals (files, bytes) and byKind (image, vector, pdf, document, video, audio, archive, other); '
        + 'growth per upload month with running totals (current files only, deleted files are not counted); the largest files with usageCount and optimizable '
        + '(true: the image is larger than the upload limit); unused (files no document references; list them with list_assets usage: "unused"); '
        + 'missingAlt (images without alt text in the default language; list them with list_assets alt: "missing", fix with update_assets); '
        + 'project (every dataset you may read, each file counted once) and quota (the organization storage limit and usage, when one is set). '
        + 'Use it to answer "what takes the most space", "what is unused" and "which images lack alt text".',
      inputSchema: obj({
        months: { type: 'number', description: 'Months of growth history, 1–60 (default 12)' },
        largest: { type: 'number', description: 'How many of the largest files to return, 1–100 (default 20)' }, dataset,
      }),
      run: (a: Obj, ctx) => {
        lib.needRead(ctx)
        const r = mediaStats(app, ctx, parseStatsQuery(a))
        return { ...r, largest: (r.largest as LargestFile[]).map(({ _type: _t, thumbnail: _th, ...row }) => row) }
      },
    },
    // TES-546: folders of the media library.
    {
      name: 'list_asset_folders', toolset: 'media', title: 'List media folders', perm: 'content:read', group: 'content.read', annotations: { title: 'List media folders', ...ANN.read },
      description: `The folder tree of the dataset's media library, in tree order (depth first, siblings by name). Folders are virtual (moving a file never changes its URL) and nest at most ${MAX_FOLDER_DEPTH} levels; every asset is in one folder or at the top level. `
        + 'Returns { folders: [{ id, name, parent, path, depth, assetCount (directly inside), totalCount (with the folders below), folderCount }], root: { assetCount, totalCount }, maxDepth }. '
        + 'List a folder\'s files with list_assets { folder }, move files with update_assets { ids, folder }, upload into one with upload_asset { folder }, change folders with update_asset_folder.',
      inputSchema: obj({ dataset }),
      run: (_a: Obj, ctx) => folders.list(ctx),
    },
    {
      // 0.121 (FAM-3): one write tool for media folders, with an action (create, rename, move and delete were four tools).
      name: 'update_asset_folder', toolset: 'media', title: 'Change media folders', perm: 'assets:write', group: 'media', confirmFor: (a: Obj) => a.action === 'delete', policyFor: folderPolicy, explain: (a: Obj) => opening(a, folderChange(a)),
      covers: ['POST /p/:pid/:ver/assets/:dataset/folders', 'PATCH /p/:pid/:ver/assets/:dataset/folders/:folderId', 'DELETE /p/:pid/:ver/assets/:dataset/folders/:folderId'],
      annotations: { title: 'Change media folders', ...ANN.destructive },
      description: `Create, rename, move, open, close or delete a media folder. action "create": name, parent (default the top level) and visibility; "rename": folder and name; "move": folder and parent ("root" is the top level); "visibility": folder and visibility. `
        + 'Every file in or below a private folder is private, also later uploads; when files become public (visibility, a move, a delete) it needs content:publish and waits for a person unless an admin turned that off. effect counts them. '
        + '"delete": folder, and moveTo for the files and subfolders of a folder that is not empty (files are never deleted; needs confirm: true). '
        + `Folders are virtual (no file id or URL changes), names are unique among siblings (409 asset_folder_exists) and folders nest at most ${MAX_FOLDER_DEPTH} levels. Run with dryRun: true first.`,
      inputSchema: obj({
        action: { type: 'string', enum: ['create', 'rename', 'move', 'visibility', 'delete'] },
        folder: folderArg('The folder to change'), name: { type: 'string', description: 'create, rename: the folder name, e.g. "Campaigns"' },
        parent: folderArg('create, move: the parent'), moveTo: folderArg('delete: where its files and subfolders go'), visibility: { type: 'string', enum: ['public', 'private'], description: 'create, visibility: the folder\'s own state' }, dryRun, dataset,
      }, ['action']),
      run: (a: Obj, ctx) => {
        const need = (k: string) => { if (a[k] === undefined || a[k] === null || a[k] === '') throw new SepareError(400, 'bad_request', `action "${a.action}" needs ${k}`, { details: { field: k }, hint: 'create: name, parent?; rename: folder, name; move: folder, parent; delete: folder, moveTo?' }) }
        const dry = a.dryRun === true
        if (a.action === 'create') { need('name'); return folders.create(ctx, { name: a.name, parent: a.parent, visibility: a.visibility, dryRun: dry }) }
        need('folder')
        if (a.action === 'visibility') { need('visibility'); return folders.update(ctx, String(a.folder), { visibility: a.visibility, dryRun: dry }) }
        if (a.action === 'rename') { need('name'); return folders.update(ctx, String(a.folder), { name: a.name, dryRun: dry }) }
        if (a.action === 'move') { need('parent'); return folders.update(ctx, String(a.folder), { parent: a.parent, dryRun: dry }) }
        if (a.action === 'delete') return folders.delete(ctx, String(a.folder), { moveTo: a.moveTo, dryRun: dry })
        throw new SepareError(400, 'bad_request', 'action must be create, rename, move, visibility or delete', { hint: 'list_asset_folders lists the folders' })
      },
    },
    // H (0.15): stored asset URLs after the media host (SEPARE_MEDIA_URL) or the public URL changed.
  ]
})
