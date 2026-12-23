// What the Share images part adds to the SEO plugin's Studio module (../index.js): the tool page (page.js, with the
// templates and the builder) and the Share image tab of a document (document.js). Agents do the same with the seo_card_* tools.
import { cardApplies } from '../lib/applies.js'
import { ShareImageView } from './document.js'
import { ShareImagesTool } from './page.js'

/** The tab only on the types that get cards (../lib/applies.js); private types never. */
const ogTypes = (typeDef, { options, project }) => cardApplies.appliesTo(typeDef, { options, settings: project?.settings ?? {} }).on

export const cardsPart = {
  // A tab of the SEO page (its own sidebar entry in Insights while the search part is off). The look and the templates
  // are edited here only; the plugin's settings page links to it.
  tools: [{ part: 'images', name: 'share-images', title: 'Share images', icon: 'Image', section: 'insights', parent: 'seo/seo', component: ShareImagesTool }],
  documentViews: [{ part: 'images', name: 'share-image', title: 'Share image', icon: 'Image', types: ogTypes, component: ShareImageView }],
}
