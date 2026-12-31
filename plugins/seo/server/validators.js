// Validators for schema rules: { plugin: 'seo.<name>', level: 'warning' }. Synchronous and pure (the runtime calls
// them during validation); empty values pass, because empty SEO fields fall back to the document.
import { analyze } from '../studio/lib/analyze.js'
import { resolveSettings } from '../studio/lib/settings.js'
import { appliesTo } from '../studio/lib/applies.js'
import { pixelWidth } from '../studio/lib/text.js'
import { LOGO_MIN, SHARE_IMAGE, hasTitleVar, imageDims, pageRouteProblem, unknownVariables, xHandleOf } from '../studio/lib/site.js'

const text = (v) => (typeof v === 'string' ? v.trim() : '')

export const validators = {
  /** Meta title width in pixels (Arial 20 px, like a search result). */
  metaTitle(value, { options, ruleOptions }) {
    const v = text(value)
    if (!v) return true
    const max = Number(ruleOptions.maxPx ?? resolveSettings(options).titleWidthPx)
    const px = pixelWidth(v, 20)
    if (px > max) return `The meta title is ${px} px wide; search results cut it after ${max} px`
    if (px < max * 0.45) return { message: `The meta title is short (${px} of ${max} px)`, level: 'warning' }
    return true
  },
  /** Meta description length in characters. */
  metaDescription(value, { options, ruleOptions }) {
    const v = text(value)
    if (!v) return true
    const s = resolveSettings(options)
    const min = Number(ruleOptions.min ?? s.descriptionMin)
    const max = Number(ruleOptions.max ?? s.descriptionMax)
    const n = [...v].length
    if (n > max) return `The meta description has ${n} characters; keep it under ${max}`
    if (n < min) return `The meta description has ${n} characters; aim for ${min}–${max}`
    return true
  },
  /** Canonical URLs are absolute http(s) URLs. */
  canonical(value) {
    const v = text(value)
    if (!v) return true
    return /^https?:\/\/[^\s/]+/.test(v) || 'Use an absolute URL (https://…), or leave canonical empty to use the page URL'
  },
  /** The Custom preset's JSON-LD parses. */
  jsonLd(value) {
    const v = text(value)
    if (!v) return true
    try { const j = JSON.parse(v); return (j && typeof j === 'object') || 'JSON-LD must be an object or an array' } catch (e) { return `JSON-LD is not valid JSON: ${e.message}` }
  },
  /** A site or type title template (TES-354): it needs {title} and only knows {title}, {sep}, {siteName}, {tagline}. */
  titleTemplate(value) {
    const v = text(value)
    if (!v) return true
    if (!hasTitleVar(v)) return 'The title template needs {title} where the page title goes, e.g. "{title} {sep} {siteName}"'
    const bad = unknownVariables(v)
    return bad.length ? `Unknown template variable${bad.length === 1 ? '' : 's'} ${bad.map((b) => `{${b}}`).join(', ')}: use {title}, {sep}, {siteName}, {tagline}` : true
  },
  /** Share images of at least 1200 × 630 px (smaller ones show as thumbnails). */
  shareImage(value) {
    const d = imageDims(value)
    if (!d || (d.width >= SHARE_IMAGE.width && d.height >= SHARE_IMAGE.height)) return true
    return { message: `The share image is ${d.width} × ${d.height} px; use at least ${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px`, level: 'warning' }
  },
  /** Google needs an Organization logo of at least 112 × 112 px. */
  logo(value) {
    const d = imageDims(value)
    if (!d || (d.width >= LOGO_MIN && d.height >= LOGO_MIN)) return true
    return { message: `The logo is ${d.width} × ${d.height} px; Google needs at least ${LOGO_MIN} × ${LOGO_MIN} px`, level: 'warning' }
  },
  /** An app route of `seoSite.pages[]` (TES-359): a path or `pathnames` key starting with "/". */
  pageRoute(value) {
    const v = text(value)
    return (v && pageRouteProblem(v)) || true
  },
  /** An X handle such as @acme. */
  xHandle(value) {
    const v = text(value)
    return !v || !!xHandleOf(v) || 'An X handle such as "@acme"'
  },
  /** Whole-document SEO score under `scoreThreshold` → one warning on the SEO object (0 turns it off). */
  score(_value, { options, document, project, type, titleField }) {
    const s = resolveSettings(options)
    if (!document || !s.scoreThreshold) return true
    // Only on the types SEO applies to: no score warnings on private or switched-off types.
    // Servers before 0.54 pass no `type`: the score then runs as before.
    if (type && !appliesTo(type, { options, routed: new Set(project?.routedTypes ?? []) })?.on) return true
    // In the document's language (a document-level translation), else the default language (0.44, TES-421).
    const def = project?.defaultLocale ?? undefined
    const a = analyze(document, { settings: s, locale: typeof document._lang === 'string' ? document._lang : def ?? 'en', defaultLocale: def, titleField: titleField ?? undefined })
    if (a.score >= s.scoreThreshold) return true
    const top = a.checks.find((c) => c.status === 'problem') ?? a.checks.find((c) => c.status === 'improve')
    return { message: `SEO score ${a.score}/100 (below ${s.scoreThreshold})${top ? `: ${top.message}` : ''}`, level: 'warning' }
  },
}
