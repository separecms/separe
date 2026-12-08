// The user guide (/guide, /guide/<slug>; /de/guide/<slug> in German): the demo's translatable page tree (type `guide`)
// as docs pages with a sidebar. Each language has its own tree of translated documents, so the German sidebar leaves out
// the Publishing branch, which is not translated yet, and the language switcher links a page to its translation.
// The guide has no permalink in the CMS: this app route gives it URLs, its metadata and its static pages.
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { RouteSwitcherEntry } from 'separe'
import type { GuideTreeResult } from '@/lib/separe.types'
import { cacheTag, fetchContent } from '@/lib/separe'
import { GUIDE_PAGE, GUIDE_TREE } from '@/lib/queries'
import { getCopy } from '@/lib/copy'
import { languageOf, localePath, siteById } from '@/lib/i18n'
import { SiteHeader } from '@/components/SiteHeader'
import { Body } from '@/components/Body'

type Params = { site: string; lang: string; slug?: string[] }
type Props = { params: Promise<Params> }

// Rendered on the first request, then cached and regenerated like the CMS pages (cache tags, every five minutes).
export const revalidate = 300

const tags = [cacheTag('type:guide')]
const loadTree = (lang: string) => fetchContent({ query: GUIDE_TREE, params: { lang }, tags, requestTag: 'guide.tree' })
const loadPage = (lang: string, slug: string) => fetchContent({ query: GUIDE_PAGE, params: { lang, slug }, tags, requestTag: 'guide.page' })
const guidePath = (site: string, lang: string, slug?: string | null) => localePath(site, lang, slug ? `/guide/${slug}` : '/guide')

/** The page, or null for the guide's index; 404 on the blog site, for unknown slugs and nested paths. */
async function load({ site, lang, slug = [] }: Params) {
  if (site !== 'main' || !languageOf(site, lang) || slug.length > 1) notFound()
  const page = slug[0] ? await loadPage(lang, slug[0]) : null
  if (slug[0] && !page) notFound()
  return page
}

/** One entry per language: the page's translation, else that language's guide index (`available: false`). */
function switcher(site: string, lang: string, translations: { _lang: string; slug: string | null }[] | null): RouteSwitcherEntry[] {
  return (siteById(site)?.languages ?? []).map((l) => {
    const t = translations ? translations.find((x) => x._lang === l.id) : { slug: null }
    return { lang: l.id, tag: l.tag, nativeName: l.nativeName, dir: l.dir, current: l.id === lang, available: !!t, url: guidePath(site, l.id, t?.slug) }
  })
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await params
  const [page, c] = await Promise.all([load(p), getCopy(p.lang)])
  const origin = siteById(p.site)?.primaryOrigin ?? ''
  // hreflang: the translations that exist; the canonical URL is this language's.
  const languages = Object.fromEntries((page?.translations ?? []).filter((t) => t.slug).map((t) => [languageOf(p.site, t._lang)?.tag ?? t._lang, origin + guidePath(p.site, t._lang, t.slug)]))
  return {
    title: page ? `${page.title} · ${c('guide.title')}` : c('guide.title'),
    description: page?.summary ?? undefined,
    alternates: { canonical: origin + guidePath(p.site, p.lang, p.slug?.[0]), languages },
  }
}

export default async function GuidePage({ params }: Props) {
  const p = await params
  const [page, tree, c] = await Promise.all([load(p), loadTree(p.lang), getCopy(p.lang)])
  const order = flatten(tree)
  const at = page ? order.findIndex((x) => x._id === page._id) : -1
  const [prev, next] = [order[at - 1], at >= 0 ? order[at + 1] : order[0]]
  return (
    <>
      <SiteHeader site={p.site} lang={p.lang} switcher={switcher(p.site, p.lang, page ? page.translations : null)} />
      <main id="main" tabIndex={-1} className="wrap docs">
        <nav aria-label={c('guide.contents')} className="docs-nav">
          <p className="label"><Link href={guidePath(p.site, p.lang)} className="soft">{c('guide.title')}</Link></p>
          <Tree tree={tree} parent={null} current={page?._id} href={(slug) => guidePath(p.site, p.lang, slug)} />
        </nav>
        <article className="docs-page">
          {page ? (
            <>
              <h1 className="h1">{page.title}</h1>
              {page.summary && <p className="lead">{page.summary}</p>}
              <div className="prose"><Body value={page.body} guideHref={(slug) => guidePath(p.site, p.lang, slug)} /></div>
            </>
          ) : (
            <>
              <h1 className="h1">{c('guide.title')}</h1>
              <p className="lead">{c('guide.lead')}</p>
              <ul className="subpages" style={{ marginTop: 32 }}>{tree.filter((x) => !x.parent && x.slug).map((x) => <li key={x._id}><Link href={guidePath(p.site, p.lang, x.slug)}>{x.title}<span aria-hidden>→</span></Link></li>)}</ul>
            </>
          )}
          <nav className="pagination" aria-label={c('blog.pagination')}>
            {prev?.slug ? <Link href={guidePath(p.site, p.lang, prev.slug)} rel="prev">← {prev.title}</Link> : <span />}
            {next?.slug ? <Link href={guidePath(p.site, p.lang, next.slug)} rel="next">{next.title} →</Link> : <span />}
          </nav>
        </article>
      </main>
    </>
  )
}

type Node = GuideTreeResult[number]

/** The tree in reading order (depth first), for the previous and next links. */
function flatten(tree: Node[], parent: string | null = null): Node[] {
  return tree.filter((x) => (x.parent ?? null) === parent).flatMap((x) => [x, ...flatten(tree, x._id)])
}

function Tree({ tree, parent, current, href }: { tree: Node[]; parent: string | null; current?: string; href: (slug: string) => string }) {
  const level = tree.filter((x) => (x.parent ?? null) === parent && x.slug)
  if (!level.length) return null
  return (
    <ul>
      {level.map((x) => (
        <li key={x._id}>
          <Link href={href(x.slug!)} aria-current={x._id === current ? 'page' : undefined}>{x.title}</Link>
          <Tree tree={tree} parent={x._id} current={current} href={href} />
        </li>
      ))}
    </ul>
  )
}
