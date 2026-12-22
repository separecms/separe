// The built-in share card templates. They are written exactly like a site's own templates (defineOgTemplate with h()
// from separe/og), so they double as examples. 1200 × 630, theme tokens for every colour and font, the document's
// image (or the fallback image) where the layout has room for one.
import { defineOgTemplate, fit, h } from '../../../sdk/og.js'

const W = 1200
const H = 630
const PAD = 64

/** The site's logo and name, top left. */
const Brand = ({ color = '{{theme.text}}' } = {}) =>
  h('div', { style: { display: 'flex', alignItems: 'center', gap: 16 } },
    h('img', { src: '{{logo}}', $if: 'logo', height: 48, style: { height: 48, maxWidth: 220, objectFit: 'contain' } }),
    h('div', { $if: 'site.name', style: { fontFamily: '{{theme.headingFont}}', fontSize: 28, fontWeight: 700, color, letterSpacing: -0.5 } }, '{{site.name}}'))

const Eyebrow = ({ color = '{{theme.accent}}' } = {}) =>
  h('div', { $if: 'eyebrow', style: { width: '100%', fontFamily: '{{theme.bodyFont}}', fontSize: 20, fontWeight: 700, color, letterSpacing: 2.5, textTransform: 'uppercase' } }, '{{eyebrow}}')

const Title = ({ color = '{{theme.text}}', sizes = [[0, 68], [36, 58], [64, 48], [96, 40]], lines = 3 } = {}) =>
  h('div', { style: { display: 'block', width: '100%', fontFamily: '{{theme.headingFont}}', fontSize: fit('title', sizes), fontWeight: 700, lineHeight: 1.08, letterSpacing: -1, color, marginTop: 14, lineClamp: lines } }, '{{title}}')

const Subtitle = ({ color = '{{theme.muted}}', lines = 3 } = {}) =>
  h('div', { $if: 'subtitle', style: { display: 'block', width: '100%', fontFamily: '{{theme.bodyFont}}', fontSize: 24, lineHeight: 1.4, color, marginTop: 20, lineClamp: lines } }, '{{subtitle}}')

const Host = ({ color = '{{theme.muted}}' } = {}) =>
  h('div', { $if: 'site.host', style: { fontFamily: '{{theme.bodyFont}}', fontSize: 20, color, letterSpacing: 0.5 } }, '{{site.host}}')

/** Text on the left, the image bleeding down the right edge (the kinkspec card). Without an image the text takes the width. */
export const standard = defineOgTemplate({
  name: 'standard',
  title: 'Standard',
  description: 'Logo and site name, the eyebrow, title and subtitle on the left; the image down the right edge.',
  root: h('div', { style: { display: 'flex', width: W, height: H, backgroundColor: '{{theme.background}}', color: '{{theme.text}}', fontFamily: '{{theme.bodyFont}}' } },
    h('div', { $if: 'image', style: { display: 'flex', position: 'absolute', top: 0, right: 0, width: 520, height: H, backgroundColor: '{{theme.fallbackBackground}}' } },
      h('img', { src: '{{image}}', width: 520, height: H, style: { width: 520, height: H, objectFit: 'cover' } })),
    h('div', { $if: 'image', style: { display: 'flex', flexDirection: 'column', width: W - 520, height: H, padding: PAD, paddingRight: 48 } },
      Brand(),
      h('div', { style: { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center', width: '100%' } }, Eyebrow(), Title({ sizes: [[0, 60], [32, 52], [56, 44], [90, 36]] }), Subtitle()),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 16 } }, h('div', { style: { width: 48, height: 6, backgroundColor: '{{theme.accent}}', borderRadius: 3 } }), Host())),
    h('div', { $unless: 'image', style: { display: 'flex', flexDirection: 'column', width: W, height: H, padding: PAD } },
      Brand(),
      h('div', { style: { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 1000 } }, Eyebrow(), Title(), Subtitle({ lines: 2 })),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 16 } }, h('div', { style: { width: 48, height: 6, backgroundColor: '{{theme.accent}}', borderRadius: 3 } }), Host()))),
})

/** The image on the left half, the text on a panel in the accent colour. */
export const split = defineOgTemplate({
  name: 'split',
  title: 'Split',
  description: 'The image on the left half; the eyebrow, title and site on a panel in the accent colour.',
  root: h('div', { style: { display: 'flex', width: W, height: H, backgroundColor: '{{theme.accent}}', fontFamily: '{{theme.bodyFont}}' } },
    h('div', { style: { display: 'flex', width: 600, height: H, backgroundColor: '{{theme.fallbackBackground}}' } },
      h('img', { src: '{{image}}', width: 600, height: H, style: { width: 600, height: H, objectFit: 'cover' } })),
    h('div', { style: { display: 'flex', flexDirection: 'column', width: 600, height: H, padding: 56, color: '{{theme.background}}' } },
      Brand({ color: '{{theme.background}}' }),
      h('div', { style: { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center', width: '100%' } },
        Eyebrow({ color: '{{theme.background}}' }), Title({ color: '{{theme.background}}', sizes: [[0, 56], [30, 48], [56, 40], [90, 34]], lines: 4 })),
      Host({ color: '{{theme.background}}' }))),
})

/** The image full bleed with a dark gradient and the title in white (the kinkspec blog card). */
export const banner = defineOgTemplate({
  name: 'banner',
  title: 'Banner',
  description: 'The image full bleed, a dark gradient from the foot, the title in white and the logo on a chip.',
  root: h('div', { style: { display: 'flex', width: W, height: H, backgroundColor: '{{theme.fallbackBackground}}', fontFamily: '{{theme.bodyFont}}' } },
    h('img', { src: '{{image}}', width: W, height: H, style: { position: 'absolute', top: 0, left: 0, width: W, height: H, objectFit: 'cover' } }),
    h('div', { style: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 420, backgroundImage: 'linear-gradient(to top, rgba(10,10,14,0.88) 0%, rgba(10,10,14,0.55) 50%, rgba(10,10,14,0) 100%)' } }),
    h('div', { style: { position: 'absolute', top: 40, left: 48, display: 'flex', alignItems: 'center', gap: 12, padding: '10px 18px', borderRadius: 999, backgroundColor: '{{theme.background}}' } },
      h('img', { src: '{{logo}}', $if: 'logo', height: 32, style: { height: 32, maxWidth: 160, objectFit: 'contain' } }),
      h('div', { $if: 'site.name', style: { fontFamily: '{{theme.headingFont}}', fontSize: 22, fontWeight: 700, color: '{{theme.text}}' } }, '{{site.name}}')),
    h('div', { style: { position: 'absolute', left: 48, right: 48, bottom: 48, display: 'flex', flexDirection: 'column' } },
      Eyebrow({ color: '#ffffff' }),
      Title({ color: '#ffffff', sizes: [[0, 64], [40, 54], [70, 46], [100, 38]], lines: 3 }))),
})

/** Type only: a large title, an accent rule and the site. For sites without photos. */
export const minimal = defineOgTemplate({
  name: 'minimal',
  title: 'Minimal',
  description: 'Type only: the eyebrow, a large title and the subtitle on the background colour, an accent rule and the site.',
  root: h('div', { style: { display: 'flex', flexDirection: 'column', width: W, height: H, padding: 80, backgroundColor: '{{theme.background}}', color: '{{theme.text}}', fontFamily: '{{theme.bodyFont}}' } },
    h('div', { style: { width: 96, height: 10, backgroundColor: '{{theme.accent}}', borderRadius: 5 } }),
    h('div', { style: { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center', width: '100%' } }, Eyebrow(), Title({ sizes: [[0, 84], [30, 70], [56, 56], [90, 46]] }), Subtitle({ lines: 2 })),
    h('div', { style: { display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center' } }, Brand(), Host())),
})

/** The built-in templates by name, in the order the Studio lists them. */
export const BUILTIN_TEMPLATES = { standard, split, banner, minimal }
