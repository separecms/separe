// WS-O (TES-200): upload_asset, uploads from a public URL or bytes (a data URL or base64). The other media tools are in
// tools/media.ts.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { enc, str, bool } from './_api.ts'
import { callApi } from '../dispatch.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import type { Doc } from '../../query/index.ts'
import { assetFolders } from '../../media/folders.ts' // TES-546
import { mediaLibrary } from '../../media/library.ts'
import { sniff } from '../../media/detect.ts'
import { IMAGE_EXT } from '../../media/media.ts'
import { summary } from './media.ts'
import { opensGroups } from '../../media/opens.ts' // TES-982
import { parseVisibility } from '../../media/visibility.ts'

const ds = toolHelpers.dataset

/** TES-386: a ready video field value for an uploaded video, with the metadata the server read from its header. */
function videoValueOf(doc: Record<string, any>): { videoValue?: Record<string, unknown> } {
  if (doc._type !== 'separe.fileAsset' || !String(doc.mimeType ?? '').startsWith('video/')) return {}
  const m = (doc.metadata ?? {}) as Record<string, any>
  return { videoValue: {
    _type: 'video', asset: { _type: 'reference', _ref: doc._id }, mimeType: doc.mimeType,
    ...(typeof m.duration === 'number' ? { duration: m.duration } : {}),
    ...(m.dimensions?.width && m.dimensions?.height ? { width: m.dimensions.width, height: m.dimensions.height } : {}),
    ...(typeof m.codec === 'string' ? { codec: m.codec } : {}),
  } }
}
/** audio-field: a ready audio field value for an uploaded audio file, with the duration and codec the server read. */
function audioValueOf(doc: Record<string, any>): { audioValue?: Record<string, unknown> } {
  if (doc._type !== 'separe.fileAsset' || !String(doc.mimeType ?? '').startsWith('audio/')) return {}
  const m = (doc.metadata ?? {}) as Record<string, any>
  return { audioValue: {
    _type: 'audio', asset: { _type: 'reference', _ref: doc._id }, mimeType: doc.mimeType,
    ...(typeof m.duration === 'number' ? { duration: m.duration } : {}),
    ...(typeof m.codec === 'string' ? { codec: m.codec } : {}),
  } }
}
const DATA_URL = /^data:([\w.+-]+\/[\w.+-]+)?(;[\w-]+=[^;,]*)*(;base64)?,(.*)$/s

registerToolProvider((tc): Tool[] => {
  const { app, project } = tc
  const dsOf = (a: { dataset?: string }) => a.dataset || project.settings.defaultDataset
  const pp = (path: string) => `/p/${project.id}/v1${path}`
  return [
    {
      name: 'upload_asset', toolset: 'media', egress: true, untrustedOutput: true, title: 'Upload asset', group: 'media', perm: 'assets:write', annotations: { ...ANN.update, openWorldHint: true },
      policyFor: (a) => ({ group: 'media', readOnly: false, also: opensGroups(app, () => ({ project, ds: app.dataset(project, dsOf(a)), access: tc.access }), { kind: 'upload', visibility: a.visibility }) }), // TES-982
      covers: ['POST /p/:pid/:ver/assets/images/:dataset', 'POST /p/:pid/:ver/assets/import/:dataset'],
      description: 'Upload an image or file: from a public url (imported by the server), or bytes you have as a data URL ("data:image/png;base64,…") or base64 plus filename. ' +
        'Same checks as Studio uploads (type sniffing, size limits); identical files are deduplicated. Returns the asset and a ready "imageValue"/"fileValue" to put into an image/file field; a video also "videoValue" (duration, size, codec as read). An audio file (mp3, m4a, ogg, opus, wav, flac, webm) also "audioValue" (duration, codec). ' +
        'Upload WebVTT captions (.vtt) the same way and reference them in the video\'s tracks. ' +
        'altText is stored on the asset (also when the file was already there without one); an image field whose alt is empty inherits it, so set the field\'s alt only to override it for one document.',
      inputSchema: toolHelpers.obj({ url: str('Public http(s) URL to import'), dataUrl: str('data:<mime>;base64,<data>'), base64: str('Base64 bytes (with filename)'), filename: str('File name, e.g. hero.jpg'),
        kind: str('image or file (default: from the file content)', { enum: ['image', 'file'] }), altText: str('Alt text (images)'), title: str('Title'),
        folder: str('Folder id, path or "root"'), private: bool('A file outside the library, for a note or a private document'),
        visibility: str('private: only members and granted tokens open it', { enum: ['public', 'private'] }), dataset: ds }),
      run: async (a, ctx) => {
        const lib = mediaLibrary(app)
        const shape = (r: { document: Record<string, any>; deduplicated?: boolean; similar?: unknown[] }) => {
          const isImage = r.document._type === 'separe.imageAsset'
          // OO: no `alt` copy: the field inherits the asset's alt text (and later edits of it); set alt only to override.
          const value = { _type: isImage ? 'image' : 'file', asset: { _type: 'reference', _ref: r.document._id } }
          // The asset as list_assets shows it (no LQIP data URI, hashes or storage path): get_asset has the rest.
          const asset = { ...summary(lib.decorate(ctx, [r.document as Doc])[0]), ...(r.document.private === true ? { private: true } : {}) }
          // TES-548: images already in the library that look like this one (a warning: the upload is stored either way).
          const similar = r.similar
          // TES-982: the bytes were already here as a public file: an upload changes no file's state.
          const stays = a.visibility === 'private' && r.deduplicated && (asset as { visibility?: string }).visibility !== 'private' && r.document.private !== true
          return { asset, deduplicated: r.deduplicated, ...(stays ? { visibilityHint: 'This file was already in the library and is public. Make it private with update_assets { ids, visibility: "private" }' } : {}), [isImage ? 'imageValue' : 'fileValue']: value, ...videoValueOf(r.document), ...audioValueOf(r.document),
            ...(similar?.length ? { similar, similarHint: 'These library images look like the upload (a re-saved, resized or edited copy?). Check them with list_similar_assets or get_asset; use an existing one instead, or keep both.' } : {}) }
        }
        if (a.url) {
          if (a.dataUrl || a.base64) throw badRequest('Pass one of url, dataUrl or base64')
          const folders = assetFolders(app)
          const folder = folders.uploadTarget(ctx, a.folder) // TES-546
          return shape(folders.place(ctx, await app.importAsset(ctx, String(a.url), { filename: a.filename, altText: a.altText, title: a.title, folder, visibility: parseVisibility(a.visibility), private: a.private === true, ...(a.kind === 'image' || a.kind === 'file' ? { kind: a.kind } : {}) }), folder))
        }
        if (a.dataUrl && a.base64) throw badRequest('Pass one of url, dataUrl or base64')
        let mime = ''
        let bytes: Buffer
        if (a.dataUrl) {
          const m = DATA_URL.exec(String(a.dataUrl))
          if (!m) throw new SepareError(400, 'bad_request', 'dataUrl must look like data:<mime>;base64,<data>', { hint: 'Or pass the bytes as base64 with a filename' })
          mime = m[1] ?? ''
          // A data URL without ;base64 holds percent-encoded text (data:image/svg+xml,%3Csvg...).
          try { bytes = m[3] ? Buffer.from(m[4], 'base64') : Buffer.from(decodeURIComponent(m[4]), 'utf8') } catch { throw badRequest('dataUrl is not valid percent-encoded text') }
        } else if (a.base64) bytes = Buffer.from(String(a.base64), 'base64')
        else throw new SepareError(400, 'bad_request', 'Pass url, dataUrl or base64', { hint: 'url imports a public file; dataUrl or base64 (with filename) upload bytes you have' })
        if (!bytes.length) throw badRequest('The data is empty')
        // The file decides its kind (as for URL imports): a PNG without a file name is an image, not a file.
        const kind = a.kind ?? (sniff(bytes, a.filename ?? '') in IMAGE_EXT ? 'image' : 'file')
        const r = await callApi(app, tc.access.principal, { method: 'POST', path: pp(`/assets/${kind === 'image' ? 'images' : 'files'}/${enc(dsOf(a))}`),
          query: { filename: a.filename, title: a.title, altText: a.altText, folder: a.folder, visibility: a.visibility, ...(a.private === true ? { private: 'true' } : {}) }, raw: new Uint8Array(bytes), contentType: mime || 'application/octet-stream' })
        return shape(r)
      },
    },
  ]
})
