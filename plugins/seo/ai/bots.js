// AI crawler robots rules and the firewall alignment with the bot catalogue, for the plugin's server side.
//
// The catalogue is the core one (sdk/ai-bots.js, separe/ai-bots; TES-331, TES-327): each bot has a firewall category
// (ai-training, ai-search, ai-data-provider, …) and the plugin's policy works on their three groups (training, search,
// user; see ../studio/lib/policy.js). The Studio module never imports the catalogue: it reads `robots.groups` from
// the plugin's routes. `robotsOnly` tokens (Google-Extended, Applebot-Extended) never appear as a user agent: they are
// read from robots.txt by the vendor's normal crawler (Googlebot, Applebot), so a firewall cannot match them.
import { AI_BOTS, AI_BOTS_VERSION, AI_CATEGORIES, AI_GROUPS, classifyAiBot, groupOf, tokensOf, userAgentsOf } from '../../../sdk/ai-bots.js'
import * as policy from '../studio/ai/lib/policy.js'

export { AI_BOTS, AI_CATEGORIES, groupOf, tokensOf, userAgentsOf }
export { FIREWALL_PRESET, categoryPolicy, firewallPresets, firewallRules } from '../studio/ai/lib/policy.js'
export { robotsTxt } from '../studio/lib/sitemap.js'

export const CATALOGUE_VERSION = AI_BOTS_VERSION

/** The policy groups, in robots.txt order. */
export const CATEGORIES = AI_GROUPS

/** The AI bot a user agent belongs to, or null: `{ token, vendor, category, group }`. */
export const classifyUserAgent = classifyAiBot

/** The bots of each group: `{ training: { tokens, userAgents }, search, user }` (robots tokens and firewall matches). */
export function botGroups() {
  return Object.fromEntries(AI_GROUPS.map((g) => [g, { tokens: tokensOf(g), userAgents: userAgentsOf(g) }]))
}

/**
 * robots.txt rules for AI bots in the shape of Next.js `MetadataRoute.Robots['rules']`:
 * one group per category, `allow: '/'` or `disallow: '/'`. Explicit allow groups matter: a crawler follows the most
 * specific group that names it, so they keep AI bots in even when a site's `User-agent: *` group is strict.
 * @param {{ training?: 'allow' | 'disallow', search?: 'allow' | 'disallow' }} p
 */
export function robotsRules(p = {}) {
  return CATEGORIES.map((category) => ({ userAgent: tokensOf(category), [policy.categoryPolicy(p, category)]: '/' }))
}

/** Which groups the project's firewall blocks (see ../studio/lib/policy.js), with the catalogue's user agents. */
export const firewallBlocks = (firewall) => policy.firewallBlocks(firewall, botGroups())

/** Conflicts between the robots policy and the project's firewall settings, with the catalogue's bots. */
export const firewallConflicts = (p, firewall) => policy.firewallConflicts(p, firewall, botGroups())
