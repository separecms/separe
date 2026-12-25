// AI visibility › Serve on your site: how the website gets llms.txt, llms-full.txt and the Markdown pages from the
// CMS (the plugin's URLs with this project's values, the Next.js setup, other frameworks, caching), and "Check my
// site": the server fetches the website's own /llms.txt and compares it with the generated file.
import { createElement as h, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CodeBlock, CopyButton,
  EmptyState, Link, Skeleton, cn, icons, toast, usePluginApi, useProject,
} from '@separecms/studio'
import { DiffView } from './llms-editor.js'

const TONE = {
  match: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400', off: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
  stale: 'border-amber-500/40 text-amber-700 dark:text-amber-400', redirect: 'border-amber-500/40 text-amber-700 dark:text-amber-400',
}
const LABEL = { match: 'Matches', stale: 'Stale copy', differs: 'Different file', missing: 'Missing', redirect: 'Redirect', error: 'Error', unreachable: 'Unreachable', timeout: 'Timeout', blocked: 'Private address', too_large: 'Too large', off: 'Off' }

function UrlRow({ label, url }) {
  return h('div', { className: 'flex min-w-0 items-center gap-2 rounded-lg border bg-muted/30 py-1 pr-1 pl-3' },
    h('div', { className: 'min-w-0 flex-1' }, h('div', { className: 'text-xs text-muted-foreground' }, label), h('code', { className: 'block truncate text-xs', title: url }, url)),
    h(CopyButton, { text: url, size: 'icon-sm', variant: 'ghost', label: `Copy ${label}` }))
}

function CheckResult({ r }) {
  return h('div', { className: 'space-y-2 rounded-lg border p-3', 'data-testid': 'site-check-result', 'data-status': r.status, role: 'status' },
    h('div', { className: 'flex flex-wrap items-center gap-2' },
      h(Badge, { variant: 'outline', className: cn('font-normal', TONE[r.status] ?? 'border-destructive/40 text-destructive') }, LABEL[r.status] ?? r.status),
      h('span', { className: 'text-sm font-medium' }, r.title)),
    h('p', { className: 'break-all font-mono text-[11px] text-muted-foreground' }, r.url,
      r.httpStatus ? ` · HTTP ${r.httpStatus}` : '', r.contentType ? ` · ${r.contentType}` : '', r.cacheControl ? ` · ${r.cacheControl}` : '', r.ms !== undefined ? ` · ${r.ms} ms` : ''),
    r.error ? h('p', { className: 'text-xs text-muted-foreground' }, r.error.message) : null,
    (r.warnings ?? []).map((w, i) => h('p', { key: i, className: 'text-xs text-amber-700 dark:text-amber-400' }, w)),
    r.fix?.length ? h('ul', { className: 'list-disc space-y-0.5 pl-4 text-xs' }, r.fix.map((f, i) => h('li', { key: i }, f))) : null,
    r.diff ? h('details', { className: 'text-xs' }, h('summary', { className: 'cursor-pointer text-muted-foreground' }, `What differs (− served, + generated; ${Math.round((r.similarity ?? 0) * 100)}% the same)`), h('div', { className: 'pt-2' }, h(DiffView, { diff: r.diff }))) : null)
}

function SiteCheck({ ed }) {
  const { to } = useProject()
  const geo = usePluginApi('seo')
  const [results, setResults] = useState({})
  const [busy, setBusy] = useState(null)
  const sites = ed.data?.sites ?? []
  const run = async (site, file) => {
    const k = `${site.id}|${file}`
    setBusy(k)
    try { const r = await geo.get('/llms/check', { query: { site: site.id, file } }); setResults((x) => ({ ...x, [k]: r })) } catch (e) { toast.error(e?.message ?? String(e)) } finally { setBusy(null) }
  }
  return h(Card, { 'data-testid': 'site-check' },
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Check my site'),
      h(CardDescription, null, 'The server fetches the file from your website and compares it with the one generated here (saved configuration). Only your sites\' own URLs are fetched.')),
    h(CardContent, { className: 'space-y-4' }, !sites.length ? h(EmptyState, { icon: icons.Globe, title: 'No website yet' }, 'Add your website and its URL under Settings › Websites, then check it here.')
      : sites.map((s) => h('div', { key: s.id, className: 'space-y-2', 'data-site': s.id },
        h('div', { className: 'flex flex-wrap items-center justify-between gap-2' },
          h('div', { className: 'min-w-0' }, h('div', { className: 'text-sm font-medium' }, s.name), h('div', { className: 'truncate font-mono text-xs text-muted-foreground' }, s.url ?? 'No URL')),
          s.url ? h('div', { className: 'flex flex-wrap gap-1.5' },
            ['llms', 'full'].map((file) => h(Button, { key: file, type: 'button', size: 'sm', variant: 'outline', disabled: !!busy, onClick: () => run(s, file), 'data-testid': `check-${file}` },
              busy === `${s.id}|${file}` ? h(icons.Loader2, { className: 'animate-spin' }) : h(icons.Search), `Check ${file === 'full' ? 'llms-full.txt' : 'llms.txt'}`)))
            : h(Button, { size: 'sm', variant: 'outline', asChild: true }, h(Link, { to: to('settings', 'websites') }, 'Set the URL'))),
        ['llms', 'full'].map((file) => results[`${s.id}|${file}`] ? h(CheckResult, { key: file, r: results[`${s.id}|${file}`] }) : null)))))
}

export function ServeTab({ ed }) {
  const { pid, ds } = useProject()
  if (!ed.data) return ed.configQ.error ? null : h(Skeleton, { className: 'h-64 w-full rounded-xl' })
  const cms = typeof location !== 'undefined' ? location.origin : 'https://cms.example.com'
  const sites = ed.data.sites ?? []
  const multi = sites.length > 1
  const base = `${cms}/plugins/seo/${encodeURIComponent(pid)}`
  const q = (site, extra = '') => {
    const p = new URLSearchParams()
    if (multi && site) p.set('site', site.id)
    if (ds && ds !== 'production') p.set('dataset', ds)
    if (!site?.url) p.set('origin', 'https://www.example.com')
    const s = p.toString()
    return s || extra ? `?${[s, extra].filter(Boolean).join('&')}` : ''
  }
  const list = sites.length ? sites : [null]
  const siteLine = multi ? `\n  site: 'main',                         // one of: ${sites.map((s) => s.id).join(', ')} (or a deployment per site)` : ''
  return h('div', { className: 'space-y-4', 'data-testid': 'serve-tab' },
    h(Alert, null, h(icons.Info), h(AlertTitle, null, 'Your website serves these files on its own domain'),
      h(AlertDescription, null, 'Crawlers and assistants fetch https://your-site/llms.txt. The website gets the text from the CMS (server-side, cached) and returns it as text/plain. The CMS host also has its own /llms.txt: the guide to its API for agents that edit content. That one is not your website\'s file.')),
    h('div', { className: 'grid items-start gap-4 lg:grid-cols-2' },
      h('div', { className: 'min-w-0 space-y-4' },
        h(Card, { 'data-testid': 'serve-urls' },
          h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'URLs the website fetches'),
            h(CardDescription, null, `Project ${pid}. Public datasets need no token; private ones need a read token (Authorization: Bearer …).`)),
          h(CardContent, { className: 'space-y-4' }, list.map((s, i) => h('div', { key: s?.id ?? i, className: 'space-y-1.5' },
            multi ? h('div', { className: 'text-xs font-medium' }, s.name, h('span', { className: 'ml-1.5 font-mono text-muted-foreground' }, s.url ?? '')) : null,
            h(UrlRow, { label: '/llms.txt', url: `${base}/llms.txt${q(s)}` }),
            h(UrlRow, { label: '/llms-full.txt', url: `${base}/llms-full.txt${q(s)}` }),
            h(UrlRow, { label: '/<page>.md', url: `${base}/md${q(s, 'path=/blog/hello')}` }),
            (ed.data.languages ?? []).length > 1 ? h('p', { className: 'text-xs text-muted-foreground' }, `Other languages: add &lang=${ed.data.languages.filter((l) => l !== ed.data.defaultLanguage)[0]} (the Next.js helper passes the request's ?lang= on).`) : null)))),
        h(SiteCheck, { ed }),
        h(Card, null,
          h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Caching and updates')),
          h(CardContent, { className: 'space-y-2 text-sm text-muted-foreground' },
            h('p', null, 'The CMS answers with an ETag and Cache-Tag; a publish, or a change saved here, gives a new version.'),
            h('p', null, 'The Next.js helper caches the file for revalidate seconds (300 by default) with the tags separe:<project> and separe:<project>:seo. Revalidate those tags from your publish webhook to refresh at once; otherwise the next fetch after revalidate picks it up.'),
            h('p', null, 'AI crawler requests are forwarded uncached with their user agent, so the Hits tab can count them.')))),
      h('div', { className: 'min-w-0 space-y-4' },
        h(Card, { 'data-testid': 'serve-next' },
          h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Next.js'),
            h(CardDescription, null, 'separe/next/seo: three small routes and the proxy.')),
          h(CardContent, { className: 'space-y-3' },
            h(CodeBlock, { label: '.env.local', code: `SEPARE_URL=${cms}\nSEPARE_PROJECT_ID=${pid}\nSEPARE_READ_TOKEN=… # content:read, server-side only (private datasets)` }),
            h(CodeBlock, { label: 'lib/seo.ts', code: `import { createClient } from 'separe'\nimport { createSeo } from 'separe/next/seo'\n\nexport const client = createClient({ apiHost: process.env.SEPARE_URL!, projectId: process.env.SEPARE_PROJECT_ID!, dataset: '${ds}', token: process.env.SEPARE_READ_TOKEN })\nexport const seo = createSeo(client, {${siteLine}\n  revalidate: 300,                      // seconds; tags: separe:${pid}:seo\n})` }),
            h(CodeBlock, { label: 'app/llms.txt/route.ts', code: `import { seo } from '@/lib/seo'\nexport const GET = seo.llmsTxt` }),
            h(CodeBlock, { label: 'app/llms-full.txt/route.ts', code: `import { seo } from '@/lib/seo'\nexport const GET = seo.llmsFullTxt` }),
            h(CodeBlock, { label: 'app/page-md/route.ts', code: `import { seo } from '@/lib/seo'\nexport const GET = seo.markdown   // /blog/hello.md, rewritten here by the proxy` }),
            h(CodeBlock, { label: 'proxy.ts', code: `import { NextResponse, type NextRequest } from 'next/server'\nimport { markdownRewrite } from 'separe/next/seo'\nimport { seo } from '@/lib/seo'\n\nexport async function proxy(request: NextRequest) {\n  // your own access checks come first\n  const twin = markdownRewrite(request)              // /page.md\n  if (twin) return NextResponse.rewrite(twin)\n  const md = await seo.negotiateMarkdown(request)    // Accept: text/markdown\n  if (md) return md\n  seo.reportHit(request)                             // optional: count AI crawler visits\n  return NextResponse.next()\n}` }))),
        h(Card, null,
          h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Other frameworks'),
            h(CardDescription, null, 'Fetch the URL server-side and return the body as text/plain; charset=utf-8. Cache it for a few minutes.')),
          h(CardContent, null, h(CodeBlock, { label: 'curl', code: `curl -H "Authorization: Bearer $SEPARE_READ_TOKEN" \\\n  "${base}/llms.txt${q(sites[0] ?? null)}"` }))))))
}
