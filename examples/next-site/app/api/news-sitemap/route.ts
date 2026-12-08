// /news-sitemap.xml (next.config.ts rewrites it here): the site's Google News sitemap from the CMS (the SEO plugin):
// the news types' articles of the last two days. robots.txt lists it. 404 while the site lists no news types.
import { siteOfRequest } from '@/lib/i18n'
import { newsSitemap } from '@/lib/seo'

export async function GET(request: Request) {
  const xml = await newsSitemap(siteOfRequest(request))
  return xml ? new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } }) : new Response('Not found', { status: 404 })
}
