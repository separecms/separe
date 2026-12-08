// /robots.txt from the SEO plugin: the site's rules, its sitemap and the GEO plugin's rules for AI crawlers
// (AI visibility in the Studio). One file per host, like the sitemap.
import type { MetadataRoute } from 'next'
import { headers } from 'next/headers'
import { siteOfHeaders } from '@/lib/i18n'
import { robots as robotsOf } from '@/lib/seo'

export default async function robots(): Promise<MetadataRoute.Robots> {
  return robotsOf(siteOfHeaders(await headers()))
}
