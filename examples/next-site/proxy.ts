// Next.js 16 proxy (formerly middleware): language and site from the URL, no CMS call per request.
//   /blog/hello            → /main/en/blog/hello      (English has no prefix: prefix-except-default)
//   /de/artikel/hallo      → /main/de/artikel/hallo   (once you add German and translate the post)
//   /en/blog/hello         → 308 /blog/hello          (non-canonical forms redirect)
//   blog.localhost:3000/   → /blog/en                 (host → site; locally also ?site=blog)
//   /de/kontakt            → /main/de/contact         (pathnames: the app's /contact route has a translated path)
//   /news                  → 301 /blog                (a managed redirect, Settings › Languages & URLs › Redirects; part of the snapshot)
//   /blog/hello.md         → /geo-md?path=…           (the page as Markdown for AI agents; also Accept: text/markdown)
// The rules come from the CMS (separe.routing.json, `npm run routes:pull`); lib/i18n.ts wires them up.
import { NextResponse, type NextRequest } from 'next/server'
import { createSepareProxy } from 'separe/next'
import { geoMarkdownRewrite } from 'separe/next/geo'
import { proxyOptions } from '@/lib/i18n'

const routing = createSepareProxy(proxyOptions)

export function proxy(request: NextRequest) {
  // The GEO plugin's Markdown pages first (app/geo-md/route.ts, lib/geo.ts), then the CMS routing.
  const md = geoMarkdownRewrite(request)
  if (md) return NextResponse.rewrite(md)
  return routing(request)
}

export const config = {
  // Everything except Next internals, API routes and files with an extension (sitemap.xml,
  // llms.txt…); `.md` URLs do go through, for the Markdown pages.
  matcher: ['/((?!_next/|api/|favicon\\.ico|.*\\.(?!md$)[a-zA-Z0-9]+$).*)'],
}
