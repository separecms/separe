// /feed.xml, /feed.atom, /feed.json and every feed under a page (/blog/feed.xml, /topics/design/feed.atom,
// /de/feed.json, …) and the custom feeds (/feeds/posts-export.csv): next.config.ts rewrites them here. A rewritten request keeps its own URL, so its path is the feed's
// website path: Separe finds the feed that lives there on this site (the format from its extension) and answers with
// its self links on the website (Settings › Feeds).
import { routes } from '@/lib/separe'
import { siteOfRequest } from '@/lib/i18n'

export async function GET(request: Request) {
  const url = new URL(request.url)
  return (await routes()).separeFeed({ path: url.pathname + url.search, site: siteOfRequest(request), host: request.headers.get('host') ?? undefined, requestTag: 'feed' })
}
