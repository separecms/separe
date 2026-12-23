// 0.44 (TES-414): the demo's share card template (Share images, a part of the SEO plugin), defined in code like the site would
// (examples/next-site/lib/og.ts is the same template). Posts and pages use it through `options.og` in the demo schema;
// the logo and the colours the template leaves open are Studio settings (Share images).
import { defineOgTemplate, fit, h, type OgLayout } from '../../sdk/og.js'

const W = 1200
const H = 630

/** Cobalt panel with the title in Funnel Display on the left, the document's image on the right. */
export const DEMO_OG_TEMPLATE = defineOgTemplate({
  name: 'demo-brand',
  title: 'Demo brand',
  description: 'The demo site\'s card: a cobalt panel with the eyebrow, title and site, and the image on the right.',
  theme: { accent: '#2b3fd8', headingFont: 'Funnel Display' },
  root: h('div', { style: { display: 'flex', width: W, height: H, backgroundColor: '{{theme.background}}', fontFamily: '{{theme.bodyFont}}' } },
    h('div', { style: { display: 'flex', flexDirection: 'column', width: 640, height: H, padding: 64, backgroundColor: '{{theme.accent}}', color: '#ffffff' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 14, width: '100%' } },
        // The logo sits on a white chip, so a logo in the brand colour stays visible on the panel.
        h('div', { $if: 'logo', style: { display: 'flex', padding: 8, borderRadius: 12, backgroundColor: '#ffffff' } },
          h('img', { src: '{{logo}}', height: 36, style: { height: 36, maxWidth: 160, objectFit: 'contain' } })),
        h('div', { $if: 'site.name', style: { fontFamily: '{{theme.headingFont}}', fontSize: 26, fontWeight: 700 } }, '{{site.name}}')),
      h('div', { style: { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center', width: '100%' } },
        h('div', { $if: 'eyebrow', style: { width: '100%', fontSize: 20, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', opacity: 0.8 } }, '{{eyebrow}}'),
        h('div', { style: { display: 'block', width: '100%', marginTop: 14, fontFamily: '{{theme.headingFont}}', fontSize: fit('title', [[0, 62], [34, 52], [60, 44], [90, 36]]), fontWeight: 700, lineHeight: 1.08, lineClamp: 4 } }, '{{title}}')),
      h('div', { $if: 'site.host', style: { width: '100%', fontSize: 20, opacity: 0.8 } }, '{{site.host}}')),
    h('div', { style: { display: 'flex', width: 560, height: H, backgroundColor: '{{theme.fallbackBackground}}' } },
      h('img', { src: '{{image}}', $if: 'image', width: 560, height: H, style: { width: 560, height: H, objectFit: 'cover' } }))),
})

/** A card for people, built from blocks as in the Studio (Share images › Templates): the portrait, the name and the role. */
const PERSON_LAYOUT: OgLayout = {
  image: { place: 'left', size: 'third' }, ground: 'background',
  top: [{ block: 'logo' }, { block: 'siteName' }],
  middle: [{ block: 'title', size: 'l', lines: 2 }, { block: 'field', field: 'role' }, { block: 'subtitle', lines: 3 }],
  bottom: [{ block: 'line' }, { block: 'siteAddress' }],
}

/** The share image settings of the Demo site: a template made in the Studio for authors, and cards for two pages without a document. */
export const DEMO_CARD_OPTIONS = {
  cardTemplates: [{ name: 'person', title: 'Person', description: 'The portrait, the name and the role of an author.', layout: PERSON_LAYOUT }],
  typeTemplates: [{ type: 'author', template: 'person' }],
  // The blog's list and the contact page of the website (app/[site]/[lang]/contact in examples/next-site).
  cardPages: [{ page: 'archive:post' }, { page: 'app:/contact', template: 'minimal' }],
}
