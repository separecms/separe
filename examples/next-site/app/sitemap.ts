// /sitemap/<id>.xml: one file of the site's sitemap, every routed URL with hreflang alternates (and x-default) for
// each language, from the CMS route index. /sitemap.xml (app/api/sitemap/route.ts) is the whole sitemap of a small
// site, or the index of these files once it needs more than one. One sitemap per host: the request picks the site
// (blog.localhost:3000, or ?site=blog locally), and the host keeps a language domain's sitemap to its own URLs.
import type { MetadataRoute } from 'next'
import { headers } from 'next/headers'
import { routes } from '@/lib/separe'
import { SITES, siteOfHeaders } from '@/lib/i18n'

// generateSitemaps runs without a request (also at build time): as many ids as the largest site needs. A site with
// fewer files answers an empty file for the extra ids, which its index never lists.
export async function generateSitemaps() {
  return (await routes()).separeSitemapPages({ sites: SITES.map((s) => s.site), requestTag: 'sitemap' })
}

export default async function sitemap({ id }: { id: Promise<string> }): Promise<MetadataRoute.Sitemap> {
  const h = await headers()
  return (await (await routes()).separeSitemap({ site: siteOfHeaders(h), host: h.get('host') ?? undefined, id: await id, requestTag: 'sitemap' })) as MetadataRoute.Sitemap
}
