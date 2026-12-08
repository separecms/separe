// TES-009: a tiny website for the Presentation tool's e2e spec, started by global-setup.ts on 127.0.0.1:4474 (opened
// as http://localhost:4474, the same site as the Studio on http://localhost:<port>, so its cookies work in the frame).
//  - POST /api/draft-mode/enable   checks the Studio's token with separe (verifyPreviewSecret), sets the draft
//                                  and perspective cookies and redirects to ?redirect=
//  - GET  /doc/<id>                one document; GET of any other path asks the CMS route resolver for the document
//  - GET  /sdk/<file>.js           the overlay modules from the repository's sdk/ (separe/visual-editing)
//  - GET  /updates/server         TES-355: the mocked update source of the seeded server (SEPARE_UPDATE_URL)
// In draft mode, pages query with the SDK client's stega option and run the overlay; a render counter shows refreshes.
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '../../sdk/index.js'
import { verifyPreviewSecret } from '../../sdk/preview.js'
import { ROOT } from './paths.ts'
import { UPDATE_SOURCE_PATH, updateSourceDocument } from './update-source.ts' // TES-355

// 4474 in the main checkout; a git worktree (a checkout under .claude/worktrees or any path with /worktrees/) gets its own
// port from its path, so e2e runs of two checkouts do not collide. SEPARE_E2E_PREVIEW_PORT sets it by hand.
const worktreePort = () => 4500 + [...ROOT].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 400, 7)
export const PREVIEW_PORT = Number(process.env.SEPARE_E2E_PREVIEW_PORT) || (/[\\/]worktrees[\\/]/.test(ROOT) ? worktreePort() : 4474)
export const PREVIEW_ORIGIN = `http://localhost:${PREVIEW_PORT}`
export const PREVIEW_SECRET = 'e2e-preview-secret-1'
const SDK_FILES = new Set(['visual-editing.js', 'stega.js'])

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const cookies = (h: string | undefined) => Object.fromEntries((h ?? '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))] }))

export function startPreviewSite(opts: { cmsUrl: string; projectId: string; readToken: string }): Promise<Server> {
  let renders = 0
  const client = createClient({ apiHost: opts.cmsUrl, projectId: opts.projectId, dataset: 'production', token: opts.readToken, apiVersion: '2026-11-01',
    stega: { enabled: true, studioUrl: opts.cmsUrl } })
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', PREVIEW_ORIGIN)
      if (req.method === 'POST' && url.pathname === '/api/draft-mode/enable') {
        let body = ''
        for await (const chunk of req) body += chunk
        const form = new URLSearchParams(body)
        if (!(await verifyPreviewSecret(form.get('secret') ?? '', PREVIEW_SECRET, { projectId: opts.projectId }))) { res.writeHead(401).end('Invalid secret'); return }
        const to = url.searchParams.get('redirect') ?? '/'
        res.writeHead(303, { location: /^\/(?![/\\])/.test(to) ? to : '/', 'set-cookie': ['draft=1; Path=/; HttpOnly; SameSite=Lax',
          `perspective=${encodeURIComponent(form.get('perspective') ?? 'drafts')}; Path=/; HttpOnly; SameSite=Lax`, `site=${encodeURIComponent(url.searchParams.get('site') ?? '')}; Path=/; HttpOnly; SameSite=Lax`] })
        res.end()
        return
      }
      if (url.pathname.startsWith('/sdk/')) {
        const file = url.pathname.slice(5)
        if (!SDK_FILES.has(file)) { res.writeHead(404).end(); return }
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(readFileSync(join(ROOT, 'sdk', file)))
        return
      }
      if (url.pathname === '/favicon.ico') { res.writeHead(204).end(); return }
      if (url.pathname === UPDATE_SOURCE_PATH) { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(updateSourceDocument())); return }
      const c = cookies(req.headers.cookie)
      const draft = c.draft === '1'
      const perspective = draft ? (c.perspective || 'drafts') : 'published'
      let id = url.pathname.startsWith('/doc/') ? decodeURIComponent(url.pathname.slice(5)) : null
      if (!id) {
        const r = await fetch(`${opts.cmsUrl}/p/${opts.projectId}/v1/routes/production/resolve?${new URLSearchParams({ path: url.pathname, perspective: draft ? 'drafts' : 'published', ...(c.site ? { site: c.site } : {}) })}`, { headers: { authorization: `Bearer ${opts.readToken}` } })
        const j = await r.json() as { status: number; id?: string }
        id = j.status === 200 && j.id ? j.id : null
      }
      const doc = id ? await client.fetch<{ heading?: string; role?: string } | null>('*[_id == $id][0]{"heading": coalesce(separe::locale(title, "en"), name), role}', { id }, { perspective, stega: draft ? undefined : false }) : null
      renders++
      res.writeHead(doc ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Preview site</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px}h1{margin:0 0 8px}</style></head><body>
<p id="mode">${draft ? `draft · ${esc(perspective)}` : 'published'}</p>
${doc ? `<h1>${esc(doc.heading)}</h1><p class="role">${esc(doc.role)}</p>` : '<h1>Not found</h1>'}
<p><a href="/">Home</a></p>
<p id="renders">render ${renders}</p>
${draft ? `<script type="module">import { enableVisualEditing } from '/sdk/visual-editing.js'; enableVisualEditing({ studioUrl: ${JSON.stringify(opts.cmsUrl)} })</script>` : ''}
</body></html>`)
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(String(err))
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(PREVIEW_PORT, '127.0.0.1', () => resolve(server))
  })
}
