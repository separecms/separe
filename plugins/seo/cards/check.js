// What a code template asks for that the renderer does not do. These are warnings: the card is drawn without the
// property, and the Share images page and seo_card_templates list it. What makes a template invalid is checkOgTemplate
// (sdk/og.js), at deploy.
import { DEFAULT_THEME, formatOf, onAccent, sizeOf } from './config.js'
import { parseColour } from './colour.js'
import { inTurn } from './draw.js'
import { PREVIEW } from './queue.js'
import { renderCard } from './render.js'
import { BUNDLED_FONTS } from './typefaces.js'

/** The style properties the renderer draws (Satori's list, https://github.com/vercel/satori#css, and their shorthands). */
const PROPERTIES = new Set(`alignContent alignItems alignSelf aspectRatio backdropFilter backfaceVisibility background backgroundBlendMode
backgroundClip backgroundColor backgroundImage backgroundOrigin backgroundPosition backgroundRepeat backgroundSize border borderBottom
borderBottomColor borderBottomLeftRadius borderBottomRightRadius borderBottomStyle borderBottomWidth borderColor borderLeft borderLeftColor
borderLeftStyle borderLeftWidth borderRadius borderRight borderRightColor borderRightStyle borderRightWidth borderStyle borderTop
borderTopColor borderTopLeftRadius borderTopRightRadius borderTopStyle borderTopWidth borderWidth bottom boxShadow boxSizing clear clipPath
color columnGap cornerShape direction display filter flex flexBasis flexDirection flexFlow flexGrow flexShrink flexWrap float font fontFamily
fontFeatureSettings fontKerning fontSize fontStyle fontSynthesis fontVariant fontVariantCaps fontVariantLigatures fontVariantNumeric
fontVariantPosition fontWeight gap grid gridArea gridAutoColumns gridAutoFlow gridAutoRows gridColumn gridColumnEnd gridColumnStart gridRow
gridRowEnd gridRowStart gridTemplate gridTemplateAreas gridTemplateColumns gridTemplateRows height inset isolation justifyContent justifyItems
justifySelf left letterSpacing lineClamp lineHeight listStyle listStylePosition listStyleType margin marginBottom marginLeft marginRight
marginTop mask maskClip maskComposite maskImage maskOrigin maskPosition maskRepeat maskSize maxHeight maxWidth minHeight minWidth
mixBlendMode objectFit objectPosition opacity order outline outlineColor outlineOffset outlineStyle outlineWidth overflow overflowWrap
overflowX overflowY padding paddingBottom paddingLeft paddingRight paddingTop paintOrder perspective perspectiveOrigin placeContent placeItems
placeSelf position right rotate rowGap scale tabSize textAlign textDecoration textDecorationColor textDecorationLine textDecorationSkipInk
textDecorationStyle textDecorationThickness textFit textIndent textOrientation textOverflow textShadow textTransform textUnderlineOffset
textUnderlinePosition textWrap top transform transformOrigin transformStyle translate verticalAlign visibility WebkitLineClamp
WebkitTextFillColor WebkitTextStroke WebkitTextStrokeColor WebkitTextStrokeWidth whiteSpace width wordBreak wordSpacing writingMode zIndex`.split(/\s+/))
const GENERIC = new Set(['inherit', 'sans-serif', 'serif', 'monospace', 'system-ui'])
const COLOURS = new Set(['color', 'backgroundColor', 'borderColor'])

function walk(node, path, visit) {
  if (!node?.props) return
  visit(node.props.style ?? {}, `${path}.props.style`)
  const kids = node.props.children
  if (Array.isArray(kids)) kids.forEach((k, i) => walk(k, `${path}.props.children[${i}]`, visit))
  else walk(kids, `${path}.props.children`, visit)
}

const SAMPLE = {
  title: 'A title of a usual length', subtitle: 'One sentence about the page.', eyebrow: 'Article', alt: '', date: '1 Jan 2026',
  'site.name': 'Website', 'site.host': 'example.com', 'type.title': 'Article', image: '', logo: '', 'theme.logo': '', 'theme.fallbackImage': '',
}
const TRIALS = new Map()

/** Draws the template once with sample values: what the renderer says about its styles, and why it cannot draw it. */
async function trial(ctx, template) {
  if (TRIALS.has(template.version)) return TRIALS.get(template.version)
  const said = new Set()
  let failure = null
  const theme = { ...DEFAULT_THEME, ...template.def.theme, headingFont: 'Inter', bodyFont: 'Inter' }
  const values = { ...SAMPLE, ...Object.fromEntries(Object.entries(theme).filter(([k]) => k !== 'logo' && k !== 'fallbackImage').map(([k, v]) => [`theme.${k}`, v])), 'theme.onAccent': onAccent(theme) }
  try {
    await inTurn(ctx, PREVIEW, () => renderCard({ template, values, size: sizeOf(template), format: formatOf(template), onStyle: (m) => said.add(String(m).split('\n')[0]) }))
  } catch (e) {
    if (e?.code === 'seo_renderer_missing' || e?.code === 'seo_card_busy') return { said: [], failure: null }
    if (e?.code !== 'seo_card_empty') failure = e.message
  }
  const out = { said: [...said], failure }
  TRIALS.set(template.version, out)
  if (TRIALS.size > 100) TRIALS.delete(TRIALS.keys().next().value)
  return out
}

/** Warnings about a template from the schema: `[{ path, message, hint }]`. Each version of a template is drawn once for it. */
export async function templateWarnings(ctx, template) {
  const out = []
  const where = `${template.type}.options.og.template`
  walk(template.def.root, 'root', (style, path) => {
    for (const [k, v] of Object.entries(style)) {
      const at = `${where}.${path}.${k}`
      if (!PROPERTIES.has(k)) out.push({ path: at, message: `The renderer does not know the style property "${k}"; cards are drawn without it`, hint: 'The supported CSS: https://github.com/vercel/satori#css' })
      else if (k === 'fontFamily' && typeof v === 'string' && !v.includes('{{')) {
        const unknown = v.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter((f) => !BUNDLED_FONTS[f] && !GENERIC.has(f))
        if (unknown.length) out.push({ path: at, message: `The font "${unknown[0]}" is not loaded for this template; its text is drawn in another font`, hint: 'Name fonts through the theme: fontFamily "{{theme.headingFont}}" or "{{theme.bodyFont}}"' })
      } else if (COLOURS.has(k) && typeof v === 'string' && /^[a-z]+$/i.test(v) && !parseColour(v) && !['transparent', 'inherit', 'currentcolor'].includes(v.toLowerCase())) {
        out.push({ path: at, message: `"${v}" is no colour; it is drawn as black`, hint: 'Use a CSS colour, e.g. "#2b3fd8"' })
      }
    }
  })
  const { said, failure } = await trial(ctx, template)
  if (failure) out.push({ path: where, message: failure, hint: 'Cards of this template answer 422 until it is fixed' })
  for (const m of said) out.push({ path: where, message: `${m} Cards are drawn without this style.`, hint: 'The supported CSS: https://github.com/vercel/satori#css' })
  return out
}
