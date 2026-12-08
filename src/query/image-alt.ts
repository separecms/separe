// OO: separe::imageAlt(image, $lang?) — the alt text a website should render for an image field. The field's own `alt`
// wins (a string, or a localized value read with separe::locale's fallbacks); an empty field inherits the asset's
// alt text from the media library: altTextI18n[$lang], then the language's fallbacks, then the asset's altText (the
// default locale). The Studio shows the same inherited text as the placeholder of the field's alt input.
import type { DatasetView } from './evaluate.ts'
import { localeChain, localeValue, type LocaleEnv } from './i18n.ts'
import { isObj, type Obj } from '../lib/json.ts'

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

/** An asset document by id (a dataset view's byId, or the validation context's lookup). */
type AssetLookup = (id: string) => Obj | undefined

/** The image asset document behind an image field, a reference, an asset id or an asset document. */
function assetOf(v: unknown, asset: AssetLookup): Obj | null {
  if (typeof v === 'string') { const d = asset(v); return d?._type === 'separe.imageAsset' ? d : null }
  if (!isObj(v)) return null
  if (v._type === 'separe.imageAsset') return v
  if (typeof v._ref === 'string') return assetOf(v._ref, asset)
  if (isObj(v.asset)) return assetOf(v.asset, asset)
  return null
}

/** The asset's alt text for `lang`: altTextI18n along the language's fallback chain, then altText. */
export function assetAlt(asset: Obj, lang: unknown, env: LocaleEnv): string | null {
  const i18n = isObj(asset.altTextI18n) ? asset.altTextI18n : {}
  for (const l of localeChain(lang, env)) {
    const t = l === env.defaultLocale ? text(asset.altText) : text(i18n[l])
    if (t) return t
  }
  return text(asset.altText)
}

/**
 * The one alt text resolver (QQ + OO): the field's own `alt`, else the asset's alt text for `lang`. Used by
 * separe::imageAlt, the Studio's inherited placeholder, required `alt` fields and the settings.media.altText policy
 * (src/schema/validate.ts), so they always agree.
 */
export function resolveImageAlt(image: unknown, lang: unknown, env: LocaleEnv, asset: AssetLookup): string | null {
  if (image == null) return null
  if (isObj(image) && image.alt != null) {
    const own = text(isObj(image.alt) ? localeValue(image.alt, lang, env) : image.alt)
    if (own) return own
  }
  const a = assetOf(image, asset)
  return a ? assetAlt(a, lang, env) : null
}

export function imageAlt(image: unknown, lang: unknown, data: DatasetView, env: LocaleEnv): string | null {
  return resolveImageAlt(image, lang, env, (id) => data.byId(id) as Obj | undefined)
}
