// Feed autodiscovery: <link rel="alternate" type="application/rss+xml" …> (and Atom, JSON Feed) in every page's head,
// through Next's metadata `alternates.types`. Separe says which feeds a page advertises: the site's feed everywhere,
// the blog's feed on posts and the archive, a topic's or author's own feed on their page (Settings › Feeds).
import type { Metadata } from 'next'
import { routes } from './separe'

/** The `alternates` entries of the page at `path` (`{}` when the feeds module is off or the CMS does not answer). */
export async function feedAlternates(site: string, path: string): Promise<NonNullable<Metadata['alternates']>> {
  try { return await (await routes()).separeFeedAlternates({ path, site, requestTag: 'feeds' }) } catch { return {} }
}
