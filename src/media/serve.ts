// One stored file as an HTTP answer: ranges (video, audio, resumed downloads), the safe headers of its type and the name
// it downloads with. The asset routes (src/server/routes/delivery.ts) and the files of a preview link
// (src/preview-links/files.ts) both answer through it; who may open the file is decided before.
import type { Context } from 'hono'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { assetSecurityHeaders, safeDownloadName } from './media.ts'

/** The file at `path`, or the range of it that was asked for. Cached for good unless `extra` says otherwise. */
export function serveFile(c: Context<any>, path: string, contentType: string, extra: Record<string, string> = {}): Response {
  const st = statSync(path)
  const range = c.req.header('range')
  const headers: Record<string, string> = { 'content-type': contentType, 'cache-control': 'public, max-age=31536000, immutable', 'accept-ranges': 'bytes', ...assetSecurityHeaders(contentType), ...extra }
  if (range) {
    // The first range of `bytes=start-end`, `bytes=start-` or `bytes=-suffix` (OO: a suffix longer than the file is the
    // whole file; a range past the end is 416 with the size, as RFC 9110 says, instead of the whole file).
    const m = /^bytes=(\d*)-(\d*)/.exec(range.trim())
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
      const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
      if (start <= end && start < st.size && !(!m[1] && Number(m[2]) === 0)) {
        headers['content-range'] = `bytes ${start}-${end}/${st.size}`
        headers['content-length'] = String(end - start + 1)
        return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status: 206, headers })
      }
      if (!m[1] || start >= st.size) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${st.size}` } })
    }
  }
  headers['content-length'] = String(st.size)
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers })
}

/** Content-Disposition of a download. The quoted name is a safe ASCII fallback; RFC 6266 filename* keeps other letters (Výroční zpráva.pdf). */
export function attachmentNamed(name: string): string {
  const utf = name.replace(/[\u0000-\u001f"\\/]/g, '').slice(0, 200)
  const star = /[^\x20-\x7e]/.test(utf) ? `; filename*=UTF-8''${encodeURIComponent(utf).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}` : ''
  return `attachment; filename="${safeDownloadName(name)}"${star}`
}
