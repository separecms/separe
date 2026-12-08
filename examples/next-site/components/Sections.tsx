// The page builder: one component per section type of the demo schema (separe.sections.ts), in components/sections/.
// Each renders its `variant`. Hidden and out-of-window sections never reach this component: the query uses
// separe::visible(sections). In draft mode every text carries stega, so the overlay can open its field in the Studio.
// Section types from plugins come with their own components: the Blocks kit pricing table renders with the plugin's
// website module, through blockComponents() and <Sections> from separe/react.
import { stegaClean } from 'separe'
import { Sections as BlockSections } from 'separe/react'
import { getCopy } from '@/lib/copy'
import { languageOf } from '@/lib/i18n'
import type { Section } from './sections/shared'
import { Hero } from './sections/Hero'
import { Faq, Features, Location, RichText, Stats, Steps, Team } from './sections/Content'
import { EmbedSection, GallerySection, MediaText, Podcast, VideoSection } from './sections/Media'
import { CallToAction, LogoStrip, Pricing, Quotes } from './sections/Proof'
import { PLUGIN_BLOCKS } from './plugin-blocks'

export type { Section }

export async function Sections({ sections, site, lang }: { sections?: Section[] | null; site: string; lang: string }) {
  const c = await getCopy(lang)
  const ctx = { site, lang }
  return (
    <>
      {sections?.map((s, i) => {
        switch (s._type) {
          case 'hero': return <Hero key={s._key} s={s} first={i === 0} {...ctx} />
          case 'features': return <Features key={s._key} s={s} />
          case 'stats': return <Stats key={s._key} s={s} />
          case 'steps': return <Steps key={s._key} s={s} />
          case 'faq': return <Faq key={s._key} s={s} />
          case 'team': return <Team key={s._key} s={s} />
          case 'location': return <Location key={s._key} s={s} {...ctx} />
          case 'richText': return <RichText key={s._key} s={s} lang={lang} />
          case 'mediaText': return <MediaText key={s._key} s={s} {...ctx} />
          case 'gallery': return <GallerySection key={s._key} s={s} />
          case 'video': return <VideoSection key={s._key} s={s} />
          case 'podcast': return <Podcast key={s._key} s={s} {...ctx} />
          case 'embed': return <EmbedSection key={s._key} s={s} lang={lang} />
          case 'logoStrip': return <LogoStrip key={s._key} s={s} />
          case 'quotes': return <Quotes key={s._key} s={s} />
          case 'pricing': return <Pricing key={s._key} s={s} {...ctx} featuredLabel={c('pricing.featured')} downloadLabel={c('pricing.download')} />
          case 'callToAction': return <CallToAction key={s._key} s={s} {...ctx} />
          // A plugin's section type (Blocks kit's pricing table): its own component; a type this site does not know yet: nothing.
          default: return PLUGIN_BLOCKS[s._type] ? <PluginSection key={s._key} s={s} {...ctx} /> : null
        }
      })}
    </>
  )
}

/** A plugin's section in the page's rhythm; the plugin's component draws the content, `locale` formats its prices. */
function PluginSection({ s, site, lang }: { s: Section; site: string; lang: string }) {
  return (
    <div className="sec rails sec--plugin">
      <div className="wrap"><BlockSections value={[s]} components={PLUGIN_BLOCKS} locale={languageOf(site, lang)?.tag} /></div>
    </div>
  )
}

/** FAQ structured data (schema.org FAQPage) for the questions of a page's FAQ sections. */
export function faqJsonLd(sections?: Section[] | null): string | null {
  const items = (sections ?? []).flatMap((s) => (s._type === 'faq' ? s.items ?? [] : []))
  if (!items.length) return null
  return JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: items.map((q) => ({ '@type': 'Question', name: stegaClean(q.question), acceptedAnswer: { '@type': 'Answer', text: stegaClean(q.answer) } })) }).replace(/</g, '\\u003c')
}
