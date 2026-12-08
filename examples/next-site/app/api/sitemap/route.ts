// /sitemap.xml (next.config.ts rewrites it here): the site's sitemap from the CMS. One <urlset> while it fits one file,
// else a <sitemapindex> of the /sitemap/<id>.xml files that app/sitemap.ts serves (`base: '/sitemap'`), on this host,
// each with its lastmod. Next serves no /sitemap.xml once app/sitemap.ts has generateSitemaps, and a route at
// app/sitemap.xml would clash with that metadata route.
import { routes } from '@/lib/separe'
import { siteOfRequest } from '@/lib/i18n'

export async function GET(request: Request) {
  const xml = await (await routes()).separeSitemapXml({ site: siteOfRequest(request), host: request.headers.get('host') ?? undefined, base: '/sitemap', requestTag: 'sitemap' })
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } })
}
