// What the address of a card depends on besides the content, the schema and the plugin's options (which every ETag of
// a plugin route covers already): the project's Brand, its websites and languages, the fonts installed for cards, and the
// last time somebody asked for a new address (renew.js).
// The metadata of a page names a card, so its ETag carries this stamp: a new Brand logo makes a new address, and a
// check with the old ETag must not answer 304 with the old one. A new source of card versions goes in here too.
import { hash } from './config.js'
import { installedFonts } from './fonts.js'
import { lastRenewal } from './renew.js'

/** The stamp for `api.cache(…, { extra })`, or null while Share images is off (nothing names a card then). */
export function cardStamp(ctx) {
  if (!ctx.parts.images) return null
  const b = ctx.brand
  const s = ctx.project.settings ?? {}
  return hash([b ? [b.name, b.logo?.url, b.logoDark?.url, b.mark?.url] : null, installedFonts(ctx), ctx.project.name, s.sites, s.i18n, ctx.project.locales, lastRenewal(ctx)])
}
