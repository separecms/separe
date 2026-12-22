// WS-Y (0.6 security audit, Y-04): request bodies are bounded before any route reads them. Routes read JSON with
// `c.req.text()` (which buffers the whole body), so before this an anonymous POST to a public query endpoint could make
// the process buffer gigabytes. One middleware applies a limit per path:
//  - uploads under /p/:pid/:ver/assets/… : the larger of SEPARE_MAX_IMAGE_MB / SEPARE_MAX_FILE_MB (+1 MB multipart);
//  - streaming routes with their own limit (archive import, the document import into a dataset, backup store uploads, public form intake): not limited here;
//  - everything else: SEPARE_MAX_BODY_MB (default 32).
// A declared Content-Length above the limit is refused at once; a chunked body is counted while it streams.
import type { Context } from 'hono'
import { env } from '../config.ts'
import type { Env } from './routes/shared.ts'
import { SepareError } from '../lib/errors.ts'
import { FORM_INTAKE_PATH } from './routes/forms.ts'
import { ATTACHMENT_LIMITS } from '../workspace/attachments.ts'

const MB = 1024 * 1024
const ASSETS = /^\/p\/[^/]+\/[^/]+\/assets\//
const COMMENT_UPLOAD = /^\/p\/[^/]+\/[^/]+\/comments\/[^/]+\/attachments$|^\/v1\/projects\/[^/]+\/discussions\/attachments$/
/** Routes that stream their body with their own limit (src/server/routes/dataops.ts, forms.ts). */
const OWN_LIMIT = [/^\/v1\/projects\/[^/]+\/import$/, /^\/p\/[^/]+\/[^/]+\/import\//, /^\/v1\/projects\/[^/]+\/backup\/store\//, FORM_INTAKE_PATH]

/** Default limit for request bodies that are not uploads (SEPARE_MAX_BODY_MB, default 32). */
const maxBodyBytes = (): number => env.positive('SEPARE_MAX_BODY_MB') * MB

/** The body limit of a path in bytes, or null when the route enforces its own. */
function bodyLimitFor(path: string, cfg: { maxImageBytes: number; maxFileBytes: number }): number | null {
  if (OWN_LIMIT.some((re) => re.test(path))) return null
  if (ASSETS.test(path)) return Math.max(cfg.maxImageBytes, cfg.maxFileBytes) + MB
  if (COMMENT_UPLOAD.test(path)) return ATTACHMENT_LIMITS.bytes + MB // feat/comment-attachments: the file limit plus multipart
  return maxBodyBytes()
}

const tooLarge = (max: number) => new SepareError(413, 'payload_too_large', `The request body is larger than ${Math.round(max / MB)} MB`, {
  details: { maxBytes: max }, hint: 'Send less per request (split mutations or imports); operators can raise SEPARE_MAX_BODY_MB',
})

export function bodyLimit(cfg: { maxImageBytes: number; maxFileBytes: number }) {
  return async (c: Context<Env>, next: () => Promise<void>) => {
    const raw = c.req.raw
    if (!raw.body || c.req.method === 'GET' || c.req.method === 'HEAD') return next()
    const max = bodyLimitFor(c.req.path, cfg)
    if (max === null) return next()
    const declared = c.req.header('content-length')
    if (declared !== undefined && Number(declared) > max) throw tooLarge(max)
    if (declared === undefined) {
      let seen = 0
      const counted = raw.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, ctl) {
          seen += chunk.byteLength
          if (seen > max) ctl.error(tooLarge(max))
          else ctl.enqueue(chunk)
        },
      }))
      c.req.raw = new Request(raw, { body: counted, duplex: 'half' } as RequestInit)
    }
    await next()
  }
}
