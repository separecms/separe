// A page of the page tree (/about/careers/open-positions: the URL comes from the parents, `/{path}` in the CMS's
// permalink settings). It shows the breadcrumbs, the page head with the featured image (unless the page opens with a
// hero), the page builder's sections, the subpages and, on the pages the seed puts a form on, that form
// (lib/forms.ts: PAGE_FORMS). FAQ sections add FAQPage structured data.
import type { ResolvedRoute } from 'separe'
import type { PageResult } from '@/lib/separe.types'
import { PAGE_FORMS } from '@/lib/forms'
import { getCopy, type CopyKey } from '@/lib/copy'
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
      <Subpages items={page.children} title={c('page.subpages')} />
      {form && (
        <section className="sec rails sec--alt form-sec">
          <div className="wrap"><FormBlock form={form} title={c(`form.title.${form}` as CopyKey)} page={route.path} site={route.site} lang={route.lang} /></div>
        </section>
      )}
    </>
  )
}
