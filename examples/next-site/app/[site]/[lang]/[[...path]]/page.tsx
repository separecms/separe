// One route for every CMS URL: the resolver maps the path to a document (a page, a post, a topic, a category, an author), a type
// archive (/blog, /topics, /authors) or the language root (the front page, Settings › Languages & URLs). Old slugs, `/en/…` and the
// managed redirects answer with a redirect; unknown paths with the 404 page (resolveRoute calls notFound() itself).
import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import type { ResolvedRoute } from 'separe'
import { stegaClean } from 'separe'
import type { AuthorResult, CategoryPageResult, PageResult, PostResult, TopicResult } from '@/lib/separe.types'
import { pageJsonLd, pageMetadata } from '@/lib/seo'
import { feedAlternates } from '@/lib/feeds'
import { routes } from '@/lib/separe'
import { ROUTE_QUERIES } from '@/lib/queries'
import { getCopy } from '@/lib/copy'
import { languageOf, siteById } from '@/lib/i18n'
import { SiteHeader } from '@/components/SiteHeader'
import { PageView } from '@/components/views/PageView'
import { PostView } from '@/components/views/PostView'
import { BlogArchive, PAGE_SIZE, loadPosts } from '@/components/views/BlogArchive'
import { TopicIndex, TopicView } from '@/components/views/TopicViews'
import { AuthorIndex, AuthorView } from '@/components/views/AuthorViews'
import { CategoryView } from '@/components/views/CategoryView'

type Params = { site: string; lang: string; path?: string[] }
type Props = { params: Promise<Params> }

// Pages are static and regenerated in the background: on a webhook or a live event (cache tags) and every five minutes,
// because sections can be scheduled (_visibleFrom/_visibleUntil are evaluated at query time).
export const revalidate = 300

/** `/blog/page/2` → the archive `/blog`, page 2. Any archive base works, also a translated one. */
function paged(path: string[] = []): { path: string[]; page: number } {
  const n = path.length >= 2 && path.at(-2) === 'page' && /^[1-9]\d{0,3}$/.test(path.at(-1)!) ? Number(path.at(-1)) : 0
  return n ? { path: path.slice(0, -2), page: n } : { path, page: 1 }
}

/** Every routed URL of this site and language, plus the archive's further pages (the root layout gives site × language). */
export async function generateStaticParams({ params }: { params: { site: string; lang: string } }) {
  const all = await (await routes()).separeStaticParams({ site: params.site, langs: [params.lang], requestTag: 'build.static-params' })
  const base = archivePath(params.site, params.lang)
  const { total } = await loadPosts(params.site, params.lang, 1)
  const more = base ? Array.from({ length: Math.ceil(total / PAGE_SIZE) - 1 }, (_, i) => [...base, 'page', String(i + 2)]) : []
  return [...all.map(({ path }) => path), ...more].map((path) => ({ path }))
}

/** The post archive's path segments without the language prefix (`/de/blog` → `['blog']`), from the routing snapshot. */
function archivePath(site: string, lang: string): string[] | null {
  const language = languageOf(site, lang)
  const url = siteById(site)?.archives.post?.[lang]
  if (!language || !url) return null
  return url.slice(language.root === '/' ? 0 : language.root.length).split('/').filter(Boolean)
}

/** Request tags (`website.home`, `website.blog.post`, …), so Analytics shows which kind of page asked. */
function pageTag(route: Pick<ResolvedRoute, 'kind' | 'type'>): string {
  if (route.kind === 'root') return 'home'
  if (route.type === 'post') return route.kind === 'archive' ? 'blog.list' : 'blog.post'
  if (route.type === 'topic') return route.kind === 'archive' ? 'topics.list' : 'topics.topic'
  if (route.type === 'author') return route.kind === 'archive' ? 'authors.list' : 'authors.author'
  if (route.type === 'category') return 'blog.category'
  return route.type ?? 'page'
}

async function load(params: Params) {
  const { path, page } = paged(params.path)
  const result = await (await routes()).resolveRoute<unknown>({ ...params, path }, { queries: ROUTE_QUERIES, requestTag: pageTag })
  // Only the post archive has pages; /blog/page/1 is /blog.
  if (page > 1 && !(result.route.kind === 'archive' && result.route.type === 'post')) notFound()
  if (params.path?.at(-2) === 'page' && page === 1 && params.path.at(-1) === '1') permanentRedirect(result.route.path)
  return { ...result, page }
}

// Title, description, canonical, hreflang, Open Graph (the generated share card), X and robots: the SEO plugin resolves
// them from the document and the defaults in Site settings › SEO, per language.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await params
  const { route, page } = stegaClean(await load(p))
  const [seo, feeds] = await Promise.all([pageMetadata(p.site, route.path), feedAlternates(p.site, route.path)])
  // Feed autodiscovery (lib/feeds.ts): the site's feed, the blog's on posts and the archive, a topic's or author's own.
  const meta: Metadata = { ...seo, alternates: { ...seo.alternates, ...feeds, types: { ...seo.alternates?.types, ...feeds.types } } }
  if (page === 1) return meta
  const c = await getCopy(route.lang)
  const { total } = await loadPosts(p.site, route.lang, 1)
  const title = `${c('blog.title')} · ${c('blog.page', { page, pages: Math.ceil(total / PAGE_SIZE) })}`
  return { ...meta, title: { absolute: title }, alternates: { ...meta.alternates, canonical: `${route.url}/page/${page}` } }
}

export default async function RoutePage({ params }: Props) {
  const p = await params
  const { route, doc, page } = await load(p)
  const [jsonLd, c] = await Promise.all([pageJsonLd(p.site, route.path), getCopy(route.lang)])
  const source = route.switcher.find((s) => s.lang === route.sourceLang)?.nativeName ?? route.sourceLang ?? ''
  return (
    <>
      <SiteHeader site={p.site} lang={route.lang} switcher={route.switcher} />
      <main id="main" tabIndex={-1}>
        {/* Structured data from the SEO plugin: WebSite and Organization on the home page, BlogPosting on posts, breadcrumbs.
            Inside <main>, not directly in <body>: when React renders the body again on the client (after a hydration
            error), it keeps the body's own <script> children, and the page would end up with two copies (TES-524). */}
        {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />}
        {route.fallback && <div className="wrap"><p className="notice">{c('page.fallback', { language: source })}</p></div>}
        <View route={route} doc={doc} page={page} />
      </main>
    </>
  )
}

function View({ route, doc, page }: { route: ResolvedRoute; doc: unknown; page: number }) {
  if (route.kind === 'archive') {
    if (route.type === 'topic') return <TopicIndex route={route} />
    if (route.type === 'author') return <AuthorIndex route={route} />
    return <BlogArchive route={route} page={page} />
  }
  switch (route.type) {
    case 'page': return <PageView route={route} page={doc as NonNullable<PageResult>} />
    case 'post': return <PostView route={route} post={doc as NonNullable<PostResult>} />
    case 'topic': return <TopicView route={route} topic={doc as NonNullable<TopicResult>} />
    case 'author': return <AuthorView route={route} author={doc as NonNullable<AuthorResult>} />
    case 'category': return <CategoryView route={route} category={doc as NonNullable<CategoryPageResult>} />
    default: notFound()
  }
}
