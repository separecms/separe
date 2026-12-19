// A category page (/categories/guides): the category's title and description, then the posts of this site in it or in
// one of its subcategories, newest first, as the archive's cards. A top-level category links its subcategories (with
// their post counts); a subcategory (/categories/writing) shows its breadcrumbs, Categories › Guides › Writing, and
// gives search engines the same trail as a BreadcrumbList. Its title, description, canonical, hreflang and share card
// come from the category's SEO tab (app/[site]/[lang]/[[...path]] generateMetadata, through the SEO plugin), like every
// other page.
import Link from 'next/link'
import type { ResolvedRoute } from 'separe'
import { stegaClean } from 'separe'
import type { CategoryPageResult } from '@/lib/separe.types'
import { getCopy } from '@/lib/copy'
import { Breadcrumbs } from '../Breadcrumbs'
import { PostCard } from './BlogArchive'

type Category = NonNullable<CategoryPageResult>

/** The BreadcrumbList of a subcategory (Guides › Writing) with absolute URLs; null without them (no site URL). Visual
 * editing marks the titles in draft mode, so they are cleaned first. */
function breadcrumbJsonLd(route: ResolvedRoute, category: Category): string | null {
  let origin: string
  try { origin = new URL(route.url).origin } catch { return null }
  const trail = [...(category.breadcrumbs ?? []), { title: category.title, href: route.path }]
  if (trail.length < 2 || trail.some((t) => !t.title || !t.href)) return null
  const data = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: trail.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: stegaClean(t.title), item: new URL(t.href!, origin).href })),
  }
  return JSON.stringify(data).replace(/</g, '\\u003c')
}

export async function CategoryView({ route, category }: { route: ResolvedRoute; category: Category }) {
  const c = await getCopy(route.lang)
  const posts = category.posts.filter((p) => p?.href)
  const children = category.children.filter((s) => s.href)
  const crumbs = category.breadcrumbs?.length ? [{ _id: 'categories', title: c('categories.all'), href: null }, ...category.breadcrumbs] : []
  const jsonLd = crumbs.length ? breadcrumbJsonLd(route, category) : null
  return (
    <>
      {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />}
      {crumbs.length > 0 && <div className="wrap"><Breadcrumbs items={crumbs} current={category.title ?? ''} label={c('page.breadcrumb')} /></div>}
      <header className="page-head">
        <div className="wrap">
          {/* The category's colour (a subcategory's parent's), as on the post page's eyebrow and the cards. */}
          <p className="eyebrow eyebrow--split" style={{ color: category.color ?? undefined }}><span>{c('categories.title')}</span><span>{c('blog.postCount', { count: posts.length })}</span></p>
          <h1 className="h1">{category.title}</h1>
          {category.description && <p className="lead">{category.description}</p>}
        </div>
      </header>
      <section className="sec rails archive" aria-label={category.title ?? ''}>
        <div className="wrap">
          {children.length > 0 && (
            <nav aria-label={c('categories.subcategories')} className="subtopics pills">
              {children.map((s) => <Link key={s._id} href={s.href!} className="pill">{s.title} <span className="count">{s.count}</span></Link>)}
            </nav>
          )}
          {posts.length === 0 && <p className="soft">{c('categories.empty')}</p>}
          <ul className="posts posts--2">
            {posts.map((p) => p && <li key={p._id}><PostCard post={p} tag={route.tag} lang={route.lang} c={c} /></li>)}
          </ul>
        </div>
      </section>
    </>
  )
}
