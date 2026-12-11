// A page of the page tree (/about/careers/open-positions: the URL comes from the parents, `/{path}` in the CMS's
// permalink settings). It shows the breadcrumbs, the page head with the featured image (unless the page opens with a
// hero), the page builder's sections, the subpages and, on the pages the seed puts a form on, that form
// (lib/forms.ts: PAGE_FORMS). FAQ sections add FAQPage structured data. A product page (Field notebook) lists the
// variants and the rating of its ProductGroup structured data, the same values search engines read.
import { stegaClean, type ResolvedRoute } from 'separe'
import type { PageResult } from '@/lib/separe.types'
import { PAGE_FORMS } from '@/lib/forms'
import { getCopy, type Copy, type CopyKey } from '@/lib/copy'
import { Sections, faqJsonLd } from '../Sections'
import { Subpages } from '../sections/Content'
import { Fill } from '../sections/shared'
import { Breadcrumbs } from '../Breadcrumbs'
import { FormBlock } from '../forms/FormBlock'

export async function PageView({ route, page }: { route: ResolvedRoute; page: NonNullable<PageResult> }) {
  const c = await getCopy(route.lang)
  const startsWithHero = page.sections?.[0]?._type === 'hero'
  const image = page.featuredImage?.asset ? page.featuredImage : null
  const form = PAGE_FORMS[page._id]
  const faq = faqJsonLd(page.sections)
  const product = (page as { product?: ProductGroup | null }).product
  return (
    <>
      {faq && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faq }} />}
      {!!page.breadcrumbs?.length && <div className="wrap"><Breadcrumbs items={page.breadcrumbs} current={page.title ?? ''} label={c('page.breadcrumb')} /></div>}
      {!startsWithHero && (
        <header className="page-head">
          <div className="wrap">
            <h1 className="h1">{page.title}</h1>
            {/* The featured image as a wide banner: the editor's hotspot keeps the focal point in the frame. */}
            {image && <div className="page-head__banner"><Fill image={image} width={2000} sizes="(max-width: 1280px) 100vw, 1200px" priority /></div>}
          </div>
        </header>
      )}
      <Sections sections={page.sections} site={route.site} lang={route.lang} />
      {product?.variants?.length ? <Product product={product} tag={route.tag} c={c} /> : null}
      <Subpages items={page.children} title={c('page.subpages')} />
      {form && (
        <section className="sec rails sec--alt form-sec">
          <div className="wrap"><FormBlock form={form} title={c(`form.title.${form}` as CopyKey)} page={route.path} site={route.site} lang={route.lang} /></div>
        </section>
      )}
    </>
  )
}

// The SEO plugin's structured data is a plugin field: the generated types (lib/separe.types.ts, made from the schema
// without plugins) do not know it, so the projection's shape is written here.
type ProductGroup = {
  priceCurrency?: string | null; ratingValue?: number | null; ratingCount?: number | null; bestRating?: number | null
  variants?: { _key: string; name?: string | null; sku?: string | null; size?: string | null; color?: string | null; price?: number | null; availability?: string | null }[] | null
}

/** The variants (size, colour, SKU, price, stock) and the rating of a ProductGroup, as a table. */
function Product({ product, tag, c }: { product: ProductGroup; tag: string; c: Copy }) {
  // Codes, not text: in draft mode strings carry stega markers, which Intl and the lookups must not see.
  const currency = stegaClean(product.priceCurrency) || 'EUR'
  const money = (n: number | null | undefined) => (n == null ? '' : new Intl.NumberFormat(tag, { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(n))
  const stock = (value: string | null | undefined) => { const a = stegaClean(value); return a && ['InStock', 'OutOfStock', 'PreOrder'].includes(a) ? c(`product.${a}` as CopyKey) : a ?? '' }
  return (
    <section className="sec rails" aria-labelledby="product">
      <div className="wrap product">
        <h2 id="product" className="h2">{c('product.title')}</h2>
        {product.ratingValue != null && (
          <p className="product__rating">
            <span className="product__stars" aria-hidden="true" style={{ '--rating': product.ratingValue / (product.bestRating ?? 5) } as React.CSSProperties} />
            {c('product.rating', { rating: product.ratingValue.toLocaleString(tag), best: product.bestRating ?? 5, count: product.ratingCount ?? 0 })}
          </p>
        )}
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">{c('product.variant')}</th><th scope="col">{c('product.sku')}</th><th scope="col">{c('product.price')}</th><th scope="col">{c('product.availability')}</th></tr></thead>
            <tbody>
              {product.variants!.map((v) => (
                <tr key={v._key}>
                  <th scope="row">{[v.size, v.color].filter(Boolean).join(', ') || v.name}</th>
                  <td><code>{v.sku}</code></td>
                  <td>{money(v.price)}</td>
                  <td><span className="stock" data-stock={stegaClean(v.availability) ?? undefined}>{stock(v.availability)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
