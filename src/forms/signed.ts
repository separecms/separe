// WS-I (TES-111, closes TES-022 for private data): short-lived signed URLs for private assets.
// URL: /files/private/<projectId>/<file>?exp=<unix seconds>&sig=<base64url HMAC-SHA256(subKey, "<pid>/<file>\n<exp>")>
import type { Config } from '../config.ts'
import { checkUrlSignature, urlSignature, type SignatureCheck, type UrlSigning } from '../lib/signed-url.ts'
import { secretKeyFile } from '../setup/secret-key.ts'

const SIGNED_URL_TTL_S = 300
/** Signatures are never accepted for longer than this, even if a caller asked for more. */
const MAX_TTL_S = 3600
export const PRIVATE_FILE_RE = /^[a-f0-9]{40}(-\d+x\d+)?\.[a-z0-9]{1,8}$/

/**
 * 0.59 review: the stored file of a private asset, from its id alone: `private-image-<sha1>-<w>x<h>-<ext>` →
 * `<sha1>-<w>x<h>.<ext>`, `private-file-<sha1>-<ext>` → `<sha1>.<ext>` (the names preparePrivateAsset gives). The id
 * holds the content hash, so only someone who was handed the asset (or has its bytes) can name it. Signing never reads
 * the document's `path`: a document's fields are whatever a writer stored. null for any other id.
 */
export function privateFileOfAssetId(id: string): { file: string; type: 'separe.imageAsset' | 'separe.fileAsset' } | null {
  const img = /^private-image-([a-f0-9]{40})-(\d+x\d+)-([a-z0-9]{1,8})$/.exec(id)
  if (img) return { file: `${img[1]}-${img[2]}.${img[3]}`, type: 'separe.imageAsset' }
  const f = /^private-file-([a-f0-9]{40})-([a-z0-9]{1,8})$/.exec(id)
  return f ? { file: `${f[1]}.${f[2]}`, type: 'separe.fileAsset' } : null
}

/** The same for a library asset (`image-…`, `file-…`): its folder and file, from the id alone. null for any other id. */
export function libraryFileOfAssetId(id: string): { kind: 'images' | 'files'; file: string; type: 'separe.imageAsset' | 'separe.fileAsset' } | null {
  const own = privateFileOfAssetId(`private-${id}`)
  return own ? { kind: own.type === 'separe.imageAsset' ? 'images' : 'files', file: own.file, type: own.type } : null
}

/** Blob key of a private asset. Kept under its own prefix so the public CDN routes can never resolve it. */
export const privateBlobKey = (projectId: string, file: string) => `private/${projectId}/${file}`

const signing = (config: Config): UrlSigning => ({ purpose: 'signed-url', keyFile: secretKeyFile(config), maxTtlS: MAX_TTL_S })

export function signPrivateUrl(config: Config, projectId: string, file: string, ttl = SIGNED_URL_TTL_S, now = Date.now()) {
  const exp = Math.floor(now / 1000) + Math.min(Math.max(1, ttl), MAX_TTL_S)
  const sig = urlSignature(signing(config), `${projectId}/${file}`, exp)
  return { url: `${config.publicUrl}/files/private/${projectId}/${file}?exp=${exp}&sig=${sig}`, expiresAt: new Date(exp * 1000).toISOString() }
}

/** The route answers 403 for missing and invalid alike, 410 for expired. */
export function verifyPrivateUrl(config: Config, projectId: string, file: string, exp: string | undefined, sig: string | undefined, now = Date.now()): SignatureCheck {
  return checkUrlSignature(signing(config), `${projectId}/${file}`, exp, sig, now)
}
