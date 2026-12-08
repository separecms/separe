// The robots and firewall policy of the GEO plugin, without the bot catalogue: pure functions the Studio module and the
// server share. The bot lists come in as `groups` (`{ training, search, user }`, each `{ tokens, userAgents }`): on the
// server from the core catalogue (../../lib/bots.js, sdk/ai-bots.js), in the Studio from the plugin's routes
// (`robots.groups` of GET /plugins/geo/:pid/llms-preview). TES-327: one catalogue, no copy in the plugin.
//
// The policy works on three groups, because blocking them has different effects:
//   training  training crawlers, AI data providers and undocumented AI crawlers. Blocking keeps content out of future
//             models; it does not affect being found or cited. Same bots as the firewall preset and list `ai-training`.
//   search    builds the index an assistant searches when it answers and cites. Blocking removes the site from AI
//             search answers and citations. Same bots as the firewall preset and list `ai-search`.
//   user      fetches one page because a person asked an assistant about it, or an agent acting for them. Not
//             crawling; several of these ignore robots.txt by design. The plugin always allows them (list `ai-assistants`).

/** The policy groups, in robots.txt order. */
export const CATEGORIES = ['training', 'search', 'user']

/** The firewall preset and list of each group that can be blocked. */
export const FIREWALL_PRESET = { training: 'ai-training', search: 'ai-search' }

const LIST_OF_GROUP = { training: 'ai-training', search: 'ai-search', user: 'ai-assistants' }
const PRESET_GROUP = { 'ai-training': 'training', 'ai-search': 'search' }

/** `allow` | `disallow` for one category, given the policy (user fetches are always allowed). */
export function categoryPolicy(policy, category) {
  if (category === 'user') return 'allow'
  return policy?.[category] === 'disallow' ? 'disallow' : 'allow'
}

/** Render `MetadataRoute.Robots`-shaped JSON as robots.txt text. */
export function robotsTxt(robots) {
  const lines = []
  const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v])
  for (const r of list(robots.rules)) {
    for (const ua of list(r.userAgent ?? '*')) lines.push(`User-agent: ${ua}`)
    for (const p of list(r.allow)) lines.push(`Allow: ${p}`)
    for (const p of list(r.disallow)) lines.push(`Disallow: ${p}`)
    if (r.crawlDelay !== undefined) lines.push(`Crawl-delay: ${r.crawlDelay}`)
    lines.push('')
  }
  for (const s of list(robots.sitemap)) lines.push(`Sitemap: ${s}`)
  if (robots.host) lines.push(`Host: ${robots.host}`)
  return lines.join('\n').replace(/\n+$/, '') + '\n'
}

/**
 * The firewall presets that enforce the policy (TES-331): `ai-training` when training is disallowed, `ai-search` when
 * search is disallowed. Turn these on instead of writing rules; they use the same bots as robots.txt.
 */
export function firewallPresets(policy = {}) {
  return ['training', 'search'].filter((g) => categoryPolicy(policy, g) === 'disallow').map((g) => FIREWALL_PRESET[g])
}

/**
 * Custom website rules that count AI crawler hits per group in the firewall's analytics: `log` for the allowed groups
 * (the disallowed ones are blocked by the presets from firewallPresets) and for assistant fetches. They use the
 * curated lists, so a list update changes robots and firewall together.
 */
export function firewallRules(policy = {}) {
  const rules = []
  for (const group of ['training', 'search']) {
    if (categoryPolicy(policy, group) === 'disallow') continue
    rules.push({ id: `geo-ai-${group}`, action: 'log', layer: 'site', description: `AI visibility: ${group === 'training' ? 'AI training crawlers' : 'AI search crawlers'} (counted)`, match: { userAgentList: [FIREWALL_PRESET[group]] } })
  }
  rules.push({ id: 'geo-ai-user', action: 'log', layer: 'site', description: 'AI visibility: AI assistant fetches (counted)', match: { userAgentList: ['ai-assistants'] } })
  return rules
}

/**
 * Which groups the project's firewall blocks (`settings.firewall`: `{ mode, presets, rules }`): through a preset, a
 * blocking custom rule with the group's list, or a blocking rule that names one of the group's user agents.
 * @returns {{ training: 'preset' | 'rule' | null, search: 'preset' | 'rule' | null }}
 */
export function firewallBlocks(firewall, groups) {
  const out = { training: null, search: null }
  if (!firewall || !firewall.mode || firewall.mode === 'off') return out
  for (const p of Array.isArray(firewall.presets) ? firewall.presets : []) if (PRESET_GROUP[p]) out[PRESET_GROUP[p]] = 'preset'
  const blocking = (Array.isArray(firewall.rules) ? firewall.rules : []).filter((r) => r && r.action === 'block' && r.enabled !== false)
  for (const group of ['training', 'search']) {
    if (out[group]) continue
    const uas = (groups?.[group]?.userAgents ?? []).map((u) => u.toLowerCase())
    const hit = blocking.some((r) => (r.match?.userAgentList ?? []).includes(LIST_OF_GROUP[group]) || (r.match?.userAgent ?? []).some((p) => typeof p === 'string' && uas.includes(p.toLowerCase())))
    if (hit) out[group] = 'rule'
  }
  return out
}

/**
 * Conflicts between the robots policy and the project's firewall settings (`settings.firewall`: `{ mode, presets, rules }`).
 * Returns `[{ level: 'warning' | 'info', code, message, hint }]`. Blocking training crawlers only (the `ai-training`
 * preset) is not a conflict for a site that wants to be cited.
 */
export function firewallConflicts(policy = {}, firewall, groups) {
  const out = []
  const blocks = firewallBlocks(firewall, groups)
  if (categoryPolicy(policy, 'search') === 'allow' && blocks.search) {
    out.push({
      level: 'warning', code: 'firewall_blocks_search',
      message: `The firewall blocks AI search crawlers (${(groups?.search?.tokens ?? []).slice(0, 3).join(', ')}, …) that robots.txt allows, so the site cannot be cited in AI search answers.`,
      hint: blocks.search === 'preset' ? 'Turn off the "ai-search" firewall preset; keep "ai-training" on to stay out of model training.' : 'Remove the search crawlers (or the "ai-search" list) from your custom firewall rule.',
    })
  }
  if (categoryPolicy(policy, 'training') === 'allow' && blocks.training) {
    out.push({ level: 'info', code: 'firewall_blocks_training', message: 'robots.txt allows AI training crawlers but the firewall blocks them. The firewall wins; set the AI visibility training policy to "disallow" so both say the same.', hint: 'Set the plugin option training: "disallow".' })
  }
  if (firewall?.mode === 'monitor' && (blocks.training || blocks.search)) {
    out.push({ level: 'info', code: 'firewall_monitor', message: 'The firewall is in monitor mode: AI crawler rules are logged, not enforced.', hint: 'Switch the firewall to "enforce" when the rules look right.' })
  }
  return out
}
