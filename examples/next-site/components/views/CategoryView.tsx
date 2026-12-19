// A category page (/categories/guides): the category's title and description, then the posts of this site in it, newest
// first, as the archive's cards. Its title, description, canonical, hreflang and share card come from the category's SEO
// tab (app/[site]/[lang]/[[...path]] generateMetadata, through the SEO plugin), like every other page.
import type { ResolvedRoute } from 'separe'
import type { CategoryPageResult } from '@/lib/separe.types'
import { getCopy } from '@/lib/copy'
import { PostCard } from './BlogArchive'

export async function CategoryView({ route, category }: { route: ResolvedRoute; category: NonNullable<CategoryPageResult> }) {
  const c = await getCopy(route.lang)
  const posts = category.posts.filter((p) => p?.href)
  return (
    <>
      <header className="page-head">
        <div className="wrap">
          {/* The category's colour, as on the post page's eyebrow and the cards. */}
          <p className="eyebrow eyebrow--split" style={{ color: category.color ?? undefined }}><span>{c('categories.title')}</span><span>{c('blog.postCount', { count: posts.length })}</span></p>
          <h1 className="h1">{category.title}</h1>
          {category.description && <p className="lead">{category.description}</p>}
        </div>
      </header>
      <section className="sec rails archive" aria-label={category.title ?? ''}>
        <div className="wrap">
          {posts.length === 0 && <p className="soft">{c('categories.empty')}</p>}
          <ul className="posts posts--2">
            {posts.map((p) => p && <li key={p._id}><PostCard post={p} tag={route.tag} lang={route.lang} c={c} /></li>)}
          </ul>
        </div>
      </section>
    </>
  )
}
