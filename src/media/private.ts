// TES-022 (audit 0.3 R-03): library assets of private datasets are served only with a signed, expiring URL or to a
// request that can read the dataset. Public datasets stay public and cacheable exactly as before.
//
// Which assets are protected: an asset (by its content hash) is protected while somebody holds it privately and nobody
// holds it publicly. A private dataset holds every asset privately; a public dataset holds a file privately when the
// file or a folder above it is private (TES-982: isPrivateLibraryFile). An asset that is
// public anywhere in the project (after a promote or copy) stays public on every URL, so promoting staging into
// production never breaks images; the library shows it where the state is shown (publicCopies).
// Blobs are not moved; this is access control on the existing /images, /files and /thumbs routes.
//
// URL: <mediaBase>/<kind>/<projectId>/<dataset>/<file>?<transform params>&exp=<unix s>&sig=<base64url HMAC-SHA256>
// The signature covers kind, project, dataset and file plus the expiry, not the transform parameters: the SDK and the
// next/image loader add `w`, `h`, `fm`… to a signed URL, and a variant shows nothing the original does not.
import type { Context } from 'hono'
import type { Env } from '../server/routes/shared.ts'
import type { App } from '../server/context.ts'
import type { Dataset } from '../store/types.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError, notFound, badRequest } from '../lib/errors.ts'
import { signPrivateUrl, privateFileOfAssetId, libraryFileOfAssetId } from '../forms/signed.ts'
import { checkUrlSignature, urlSignature, windowExpiry, withSignature, type SignatureCheck, type UrlSigning } from '../lib/signed-url.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { schemaAssetFiles } from '../dataops/core.ts'
import { canReadPrivate, isPrivateLibraryFile } from '../content/visibility.ts'
import { PRIVATE_MEDIA, can, scopeReads, type Access, type Principal } from '../auth/permissions.ts'

export type MediaKind = 'images' | 'files' | 'thumbs'
/** Signatures are never accepted further ahead than this (plus a minute of clock skew), whatever TTL was asked for. */
const MAX_MEDIA_TTL_S = 86_400
const MIN_MEDIA_TTL_S = 60
/** How long a signed URL of a private asset in an API response stays valid: one hour. */
const MEDIA_TTL_S = 3600
export const mediaTtl = (_app?: App): number => MEDIA_TTL_S
export { windowExpiry, withSignature }

const signing = (app: App): UrlSigning => ({ purpose: 'media-url', keyFile: secretKeyFile(app.config), maxTtlS: MAX_MEDIA_TTL_S })
const resource = (kind: MediaKind, pid: string, dataset: string, file: string) => `${kind}/${pid}/${dataset}/${file}`

export function mediaSignature(app: App, kind: MediaKind, pid: string, dataset: string, file: string, exp: number): string {
  return urlSignature(signing(app), resource(kind, pid, dataset, file), exp)
}

function verifyMediaSignature(app: App, kind: MediaKind, pid: string, dataset: string, file: string, exp: string | undefined, sig: string | undefined, now = Date.now()): SignatureCheck {
  return checkUrlSignature(signing(app), resource(kind, pid, dataset, file), exp, sig, now)
}

/** A signed URL for one asset of a private dataset (explicit TTL: the private-url route). */
export function signMediaUrl(app: App, url: string, kind: MediaKind, pid: string, dataset: string, file: string, ttl = mediaTtl(app), now = Date.now()) {
  const exp = Math.floor(now / 1000) + Math.min(Math.max(MIN_MEDIA_TTL_S, Math.round(ttl)), MAX_MEDIA_TTL_S)
  return { url: withSignature(url, exp, mediaSignature(app, kind, pid, dataset, file, exp)), expiresAt: new Date(exp * 1000).toISOString() }
}

/**
 * A signed URL for one asset the principal may read (`GET …/assets/private-url/…` and the MCP tool get_asset):
 *  - a private file (`private-image-…`, `private-file-…`: form uploads, files of private documents) → /files/private/…,
 *    valid `ttl` seconds (default 300, at most 3600);
 *  - TES-022: a library asset of a private dataset, TES-982: or a private one of any dataset → its usual address, signed
 *    (60 s … 24 h, default the media TTL).
 * The asset is looked up through the principal's view, so it is signable only when the principal can read it (private
 * files follow the documents that use them for scoped roles and tokens without the private-type grant). 404 otherwise.
 * The signed file is derived from the asset's id, never from a field of the document.
 */
export function signedAssetUrl(app: App, ctx: Ctx, assetId: string, ttl?: number): { url: string; expiresAt: string } {
  const doc = app.content.viewFor(ctx, 'raw').byId(assetId)
  // 0.59 review: which file is signed comes from the asset's id and type, never from its `path` field.
  const libOwn = libraryFileOfAssetId(assetId)
  const lib = doc && libOwn && doc._id === assetId && doc._type === libOwn.type && doc.private !== true && typeof doc.url === 'string' ? libOwn : null
  if (lib && (ctx.ds.visibility === 'private' || isPrivateLibraryFile(doc!))) {
    const t = ttl ?? mediaTtl(app)
    if (!Number.isFinite(t)) throw badRequest('ttl must be a number of seconds (60 to 86400)')
    return signMediaUrl(app, String(doc!.url), lib.kind, ctx.project.id, ctx.ds.name, lib.file, t)
  }
  // 0.59 review: only a private asset document under its own id, and the file that id names. A document's `path` (or
  // `private`) field proves nothing: a writer could store another private file's name in a document of their own.
  const own = privateFileOfAssetId(assetId)
  if (!doc || !own || doc._id !== assetId || doc._type !== own.type || doc.private !== true) throw notFound('Private asset')
  const t = ttl ?? 300
  if (!Number.isFinite(t)) throw badRequest('ttl must be a number of seconds (1 to 3600)')
  return signPrivateUrl(app.config, ctx.project.id, own.file, t)
}

// ---------------------------------------------------------------- which assets are protected
type Holding = 'open' | 'dataset' | 'file' | null
/**
 * How a dataset holds a content hash: `open` (public), `dataset` (a public file of a private dataset: content:read opens
 * it), `file` (a private file: a token also needs the grant), or not at all.
 */
function holding(app: App, ds: Dataset, sha: string): Holding {
  const f = app.content.mediaFiles(ds)
  if (f.open.has(sha)) return ds.visibility === 'private' ? 'dataset' : 'open'
  if (f.closed.has(sha)) return 'file'
  return null
}

/** The public datasets of the project where these bytes are public: a private file with one of them is not closed. */
export function publicCopies(app: App, pid: string, sha: string): string[] {
  return app.admin.datasets(pid).filter((d) => holding(app, d, sha) === 'open').map((d) => d.name)
}

/** May this principal open what a dataset holds privately? Members with content:read; a token also needs the grant for private files. */
const opens = (a: Access, dataset: string, how: Holding): boolean => canReadPrivate(a, dataset) && (how !== 'file' || scopeReads(a, PRIVATE_MEDIA, true))

type MediaAccess = { protected: false } | { protected: true; dataset?: Dataset; via: 'signature' | 'session'; exp?: number }

/**
 * May this caller open a file no dataset holds? Only a picture the project's schema shows for a section or block type
 * (`preview.image: "/images/…"`): an import or a restore brings its bytes without a media file. Only the Studio shows
 * it, so it takes what reading the schema takes, and it is never public: the same bytes can be a private file whose
 * dataset was deleted.
 */
function opensSchemaPicture(app: App, principal: Principal | undefined, kind: MediaKind, pid: string, file: string): boolean {
  if (kind !== 'images' || !principal || principal.kind === 'anonymous') return false
  return can(app.identity.access(principal, pid), 'content:read') && schemaAssetFiles(app.schemas.get(pid).def).some((f) => f.file === file)
}

/**
 * Decide a request for /<kind>/<pid>/<dataset>/<file> (hosted mode). Public assets: `{ protected: false }`, served as
 * before. Protected assets: a valid signature for this exact kind, project, dataset and file, or a principal who may
 * open it (the Studio's session cookie, a token: `opens`); otherwise 403 invalid_signature / 410 url_expired.
 * A protected asset requested under a dataset that does not hold it is a 404, and so is a file no dataset holds, whatever
 * dataset the address names (except the schema's own pictures: opensSchemaPicture).
 */
export function mediaAccess(app: App, c: Context<Env>, kind: MediaKind, pid: string, dataset: string, file: string): MediaAccess {
  const sha = file.slice(0, 40)
  // The usual request, a public file of the dataset in the address, is answered without reading any other dataset.
  const named = app.admin.dataset(pid, dataset)
  const how = named ? holding(app, named, sha) : null
  if (how === 'open') return { protected: false }
  const others = app.admin.datasets(pid).filter((d) => d.id !== named?.id).map((d) => holding(app, d, sha))
  if (others.includes('open')) return { protected: false }
  if (!named || !how) {
    // Bytes no dataset holds are nobody's to show: what a deleted dataset leaves in the storage may have been private.
    if (!others.some(Boolean) && opensSchemaPicture(app, c.get('principal'), kind, pid, file)) return { protected: true, via: 'session' }
    throw notFound('Asset')
  }
  const ds = named
  const exp = c.req.query('exp'), sig = c.req.query('sig')
  const check = verifyMediaSignature(app, kind, pid, dataset, file, exp, sig)
  if (check === 'ok') return { protected: true, dataset: ds, via: 'signature', exp: Number(exp) }
  // A request that can read the dataset may fetch without (or with a stale) signature: the Studio on the CMS origin.
  const principal: Principal | undefined = c.get('principal')
  if (principal && principal.kind !== 'anonymous' && opens(app.identity.access(principal, pid), dataset, how)) return { protected: true, dataset: ds, via: 'session' }
  const where = `GET /p/${pid}/v1/assets/private-url/${dataset}/<assetId>`
  if (check === 'expired') throw new SepareError(410, 'url_expired', 'This signed media URL has expired', { hint: `Query the asset again (API responses carry fresh signed URLs) or request one with ${where}` })
  if (how === 'file') {
    throw new SepareError(403, 'invalid_signature', 'This file is private: the URL needs a valid signature', {
      hint: `Members open it in the Studio. A token needs content:read and "${PRIVATE_MEDIA}" in its types.read; then API responses carry signed URLs (exp and sig parameters), and ${where} makes one`,
    })
  }
  throw new SepareError(403, 'invalid_signature', `This asset belongs to the private dataset "${dataset}": the URL needs a valid signature`, {
    hint: `Asset URLs in API responses for private datasets are signed (exp and sig parameters; keep them when adding transform parameters). Request one with ${where}, or send a token with content:read on the dataset`,
  })
}

/** Response headers of a protected asset: never in shared caches, no CDN cache tags; a signed URL may sit in the browser until it expires. */
export function privateCacheHeaders(a: Extract<MediaAccess, { protected: true }>): Record<string, string> {
  const left = a.exp ? Math.max(0, Math.min(a.exp - Math.floor(Date.now() / 1000), 3600)) : 0
  return { 'cache-control': a.via === 'signature' && left > 0 ? `private, max-age=${left}` : 'private, no-store', 'referrer-policy': 'no-referrer' }
}

// ---------------------------------------------------------------- signing URLs in API responses
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const patterns = new WeakMap<App, RegExp>()
function urlPattern(app: App): RegExp {
  let re = patterns.get(app)
  if (!re) {
    const bases = [...new Set([app.mediaBase, app.config.publicUrl])].map(escapeRe).join('|')
    re = new RegExp(`(?:${bases})/(images|files|thumbs)/([a-z0-9][a-z0-9_-]{0,63})/([a-z0-9][a-z0-9_-]{0,63})/([a-f0-9]{40}(?:-\\d+x\\d+)?\\.[a-z0-9]{1,8})(?:\\?[^"'\\s\\\\<>]*)?`, 'g')
    patterns.set(app, re)
  }
  re.lastIndex = 0
  return re
}

/**
 * May a response about project `pid` hold URLs to sign: a private dataset, or private files (cheap pre-check before a
 * response body is read)? A dataset that is not in memory has given no document to this response.
 */
export function signsMedia(app: App, pid: string): boolean {
  return app.admin.datasets(pid).some((d) => {
    if (d.visibility === 'private') return true
    return app.store.isLoaded(d) && app.content.mediaFiles(d).closed.size > 0
  })
}

/**
 * Sign every absolute asset URL in `text` (a JSON body) of a private dataset or a private file this principal can open.
 * URLs the principal may not open are left unsigned (they stay unusable). Returns null when nothing changed.
 */
export function signMediaUrlsIn(app: App, principal: Principal, text: string, now = Date.now()): { text: string; exp: number } | null {
  if (principal.kind === 'anonymous') return null
  if (!text.includes('/images/') && !text.includes('/files/') && !text.includes('/thumbs/')) return null
  const exp = windowExpiry(mediaTtl(app), now)
  const places = new Map<string, { ds: Dataset; access: Access } | null>()
  const canSign = (pid: string, dataset: string, file: string) => {
    const k = `${pid}/${dataset}`
    let p = places.get(k)
    if (p === undefined) {
      const ds = app.admin.project(pid) ? app.admin.dataset(pid, dataset) : undefined
      p = ds ? { ds, access: app.identity.access(principal, pid) } : null
      places.set(k, p)
    }
    if (!p || !canReadPrivate(p.access, dataset)) return false
    const how = holding(app, p.ds, file.slice(0, 40))
    // A private dataset signs what it does not hold too (a file deleted for good answers 404 either way).
    return how === 'open' ? false : how ? opens(p.access, dataset, how) : p.ds.visibility === 'private'
  }
  let changed = false
  const out = text.replace(urlPattern(app), (url, kind: MediaKind, pid: string, dataset: string, file: string) => {
    if (!canSign(pid, dataset, file)) return url
    // Already signed and valid (the private-url route's own TTL): kept. Stale or foreign signatures are replaced.
    const exp0 = /[?&]exp=(\d+)/.exec(url)?.[1], sig0 = /[?&]sig=([A-Za-z0-9_-]+)/.exec(url)?.[1]
    if (exp0 && sig0 && verifyMediaSignature(app, kind, pid, dataset, file, exp0, sig0, now) === 'ok') return url
    changed = true
    return withSignature(url, exp, mediaSignature(app, kind, pid, dataset, file, exp))
  })
  return changed ? { text: out, exp } : null
}
