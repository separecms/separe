// TES-331 (0.20): the AI bot catalogue, shared by the firewall (sdk/firewall-presets.js derives its ai-training,
// ai-search and ai-assistants lists from it) and the GEO plugin (robots.txt groups, hit counting; plugins/geo/lib/bots.js
// imports it, and its Studio module gets the bot lists from the plugin's routes). Zero dependencies, no imports.
// Exported as separe/ai-bots (TES-327; also re-exported from separe/firewall).
//
// Every bot has one category, the same vocabulary as the public list sources (src/firewall/sources.ts):
//   ai-training       collects pages to train models
//   ai-search         builds the index an AI assistant searches when it answers and cites (not user-triggered)
//   ai-data-provider  crawls and sells or licenses the data, often for training
//   ai-undocumented   an AI crawler whose operator does not say what it is for
//   ai-unclassified   a source entry whose purpose could not be mapped (never used in this catalogue)
//   ai-assistant      fetches one page because a person asked an assistant about it
//   ai-agent          browses or acts on a person's behalf
//   ai-coding-agent   a coding agent fetching documentation or code
// Categories group into three effects: `training` (blocking keeps content out of models, no effect on citations),
// `search` (blocking removes the site from AI search answers and citations) and `user` (a person asked; several of
// these ignore robots.txt by design).
//
// `robotsOnly` tokens never appear in a user agent: the vendor's normal crawler reads them from robots.txt
// (Google-Extended by Googlebot, Applebot-Extended by Applebot), so a firewall cannot match them. `ua` lists the
// user-agent substrings when they differ from the token. Sources: the vendors' crawler pages (`docs`), checked
// 2026-11-11; for small operators ai.robots.txt (https://github.com/ai-robots-txt/ai.robots.txt) and their own pages.
// Bump AI_BOTS_VERSION (and LISTS_VERSION in sdk/firewall-presets.js) on every change.

export const AI_BOTS_VERSION = '2026.11.3'

/** Category → its effect group, the firewall list it feeds and a label. */
export const AI_CATEGORIES = {
  'ai-training': { group: 'training', list: 'ai-training', title: 'AI training crawler' },
  'ai-data-provider': { group: 'training', list: 'ai-training', title: 'AI data provider' },
  'ai-undocumented': { group: 'training', list: 'ai-training', title: 'Undocumented AI crawler' },
  'ai-unclassified': { group: 'training', list: 'ai-training', title: 'Unclassified AI crawler' },
  'ai-search': { group: 'search', list: 'ai-search', title: 'AI search crawler' },
  'ai-assistant': { group: 'user', list: 'ai-assistants', title: 'AI assistant fetch' },
  'ai-agent': { group: 'user', list: 'ai-assistants', title: 'AI agent' },
  'ai-coding-agent': { group: 'user', list: 'ai-assistants', title: 'AI coding agent' },
}

/** The three effect groups, in robots.txt order. */
export const AI_GROUPS = ['training', 'search', 'user']

const OPENAI = 'https://developers.openai.com/api/docs/bots'
const ANTHROPIC = 'https://support.claude.com/en/articles/8896518'
const GOOGLE = 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers'
const GOOGLE_SPECIAL = 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-special-case-crawlers'
const GOOGLE_USER = 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers'
const PERPLEXITY = 'https://docs.perplexity.ai/docs/resources/perplexity-crawlers'
const META = 'https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers'
const AMAZON = 'https://developer.amazon.com/docs/amazonbot/amazonbot.html'
const MISTRAL = 'https://docs.mistral.ai/robots'
const AI_ROBOTS = 'https://github.com/ai-robots-txt/ai.robots.txt'

/**
 * @typedef {'ai-training' | 'ai-search' | 'ai-data-provider' | 'ai-undocumented' | 'ai-unclassified' | 'ai-assistant' | 'ai-agent' | 'ai-coding-agent'} AiCategory
 * @typedef {{ token: string, vendor: string, category: AiCategory, ua?: string[], robotsOnly?: boolean, note?: string, docs?: string }} AiBot
 */

/** @type {AiBot[]} */
export const AI_BOTS = [
  // ---- training
  { token: 'GPTBot', vendor: 'OpenAI', category: 'ai-training', docs: OPENAI },
  { token: 'ClaudeBot', vendor: 'Anthropic', category: 'ai-training', docs: ANTHROPIC },
  { token: 'Google-Extended', vendor: 'Google', category: 'ai-training', robotsOnly: true, note: 'Gemini training and grounding in Gemini Apps and Vertex AI; no effect on Google Search or AI Overviews', docs: GOOGLE },
  { token: 'Applebot-Extended', vendor: 'Apple', category: 'ai-training', robotsOnly: true, note: 'Apple foundation model training; no effect on Apple search', docs: 'https://support.apple.com/en-us/119829' },
  { token: 'meta-externalagent', vendor: 'Meta', category: 'ai-training', note: 'Training foundation models, and indexing for Meta products', docs: META },
  { token: 'MistralAI-Training', vendor: 'Mistral', category: 'ai-training', docs: MISTRAL },
  { token: 'Amazonbot', vendor: 'Amazon', category: 'ai-training', note: 'Improves Amazon products; may be used to train Amazon models', docs: AMAZON },
  { token: 'Bytespider', vendor: 'ByteDance', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'TikTokSpider', vendor: 'ByteDance', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'cohere-training-data-crawler', vendor: 'Cohere', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'AI2Bot', vendor: 'Allen Institute for AI', category: 'ai-training', docs: 'https://allenai.org/crawler' },
  { token: 'Ai2Bot-Dolma', vendor: 'Allen Institute for AI', category: 'ai-training', note: 'Older Ai2 token, no longer on its page', docs: AI_ROBOTS },
  { token: 'DeepSeekBot', vendor: 'DeepSeek', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'PanguBot', vendor: 'Huawei', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'Timpibot', vendor: 'Timpi', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'ImagesiftBot', vendor: 'ImageSift', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'ICC-Crawler', vendor: 'NICT', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'SBIntuitionsBot', vendor: 'SB Intuitions', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'Cotoyogi', vendor: 'ROIS', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'Kangaroo Bot', vendor: 'Kangaroo LLM', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'img2dataset', vendor: 'img2dataset (open source)', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'FriendlyCrawler', vendor: 'Unknown', category: 'ai-training', docs: AI_ROBOTS },
  { token: 'MyCentralAIScraperBot', vendor: 'Unknown', category: 'ai-training', docs: AI_ROBOTS },
  // ---- data providers
  { token: 'CCBot', vendor: 'Common Crawl', category: 'ai-data-provider', note: 'Open crawl archive that many training sets are built from', docs: 'https://commoncrawl.org/ccbot' },
  { token: 'Diffbot', vendor: 'Diffbot', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'Omgilibot', vendor: 'Webz.io', category: 'ai-data-provider', ua: ['Omgilibot', 'omgili/'], docs: AI_ROBOTS },
  { token: 'Webzio-Extended', vendor: 'Webz.io', category: 'ai-data-provider', ua: ['webzio-extended'], docs: AI_ROBOTS },
  { token: 'Crawlspace', vendor: 'Crawlspace', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'Brightbot', vendor: 'Bright Data', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'Sidetrade indexer bot', vendor: 'Sidetrade', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'VelenPublicWebCrawler', vendor: 'Velen', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'Factset_spider', vendor: 'FactSet', category: 'ai-data-provider' },
  { token: 'aiHitBot', vendor: 'aiHit', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'Panscient', vendor: 'Panscient', category: 'ai-data-provider', docs: AI_ROBOTS },
  { token: 'Echobot Bot', vendor: 'Echobox', category: 'ai-data-provider', docs: AI_ROBOTS },
  // ---- undocumented
  { token: 'anthropic-ai', vendor: 'Anthropic', category: 'ai-undocumented', note: 'Retired Anthropic training token, no longer on its page', docs: ANTHROPIC },
  { token: 'Claude-Web', vendor: 'Anthropic', category: 'ai-undocumented', note: 'Retired Anthropic token, no longer on its page', docs: ANTHROPIC },
  { token: 'FacebookBot', vendor: 'Meta', category: 'ai-undocumented', note: 'Former speech-recognition training crawler, no longer on Meta\'s page', docs: META },
  { token: 'cohere-ai', vendor: 'Cohere', category: 'ai-undocumented', note: 'Not documented by Cohere', docs: AI_ROBOTS },
  { token: 'Novellum', vendor: 'Unknown', category: 'ai-undocumented' },
  { token: 'Thinkbot', vendor: 'Thinkbot', category: 'ai-undocumented', docs: AI_ROBOTS },
  { token: 'bigsur.ai', vendor: 'Big Sur AI', category: 'ai-undocumented', docs: AI_ROBOTS },
  { token: 'QualifiedBot', vendor: 'Qualified', category: 'ai-undocumented', docs: AI_ROBOTS },
  // ---- search and citation
  { token: 'OAI-SearchBot', vendor: 'OpenAI', category: 'ai-search', note: 'ChatGPT search', docs: OPENAI },
  { token: 'Claude-SearchBot', vendor: 'Anthropic', category: 'ai-search', note: 'Claude search', docs: ANTHROPIC },
  { token: 'PerplexityBot', vendor: 'Perplexity', category: 'ai-search', note: 'Perplexity answers; not used for training', docs: PERPLEXITY },
  { token: 'meta-webindexer', vendor: 'Meta', category: 'ai-search', note: 'Meta AI search and citations', docs: META },
  { token: 'Amzn-SearchBot', vendor: 'Amazon', category: 'ai-search', note: 'Alexa and Amazon search; not used for training', docs: AMAZON },
  { token: 'MistralAI-Index', vendor: 'Mistral', category: 'ai-search', note: 'Le Chat search; not used for training', docs: MISTRAL },
  { token: 'DuckAssistBot', vendor: 'DuckDuckGo', category: 'ai-search', note: 'DuckDuckGo AI answers; not used for training', docs: 'https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot' },
  { token: 'Google-CloudVertexBot', vendor: 'Google', category: 'ai-search', note: 'Vertex AI Search agents, crawled at the site owner\'s request', docs: GOOGLE_SPECIAL },
  { token: 'YouBot', vendor: 'You.com', category: 'ai-search', note: 'You.com search', docs: 'https://you.com/docs/youbot' },
  { token: 'iaskspider', vendor: 'iAsk', category: 'ai-search', docs: AI_ROBOTS },
  { token: 'Andibot', vendor: 'Andi', category: 'ai-search', docs: AI_ROBOTS },
  { token: 'LinerBot', vendor: 'Liner', category: 'ai-search', docs: AI_ROBOTS },
  // ---- user-triggered fetches and agents
  { token: 'ChatGPT-User', vendor: 'OpenAI', category: 'ai-assistant', docs: OPENAI },
  { token: 'Claude-User', vendor: 'Anthropic', category: 'ai-assistant', docs: ANTHROPIC },
  { token: 'Perplexity-User', vendor: 'Perplexity', category: 'ai-assistant', docs: PERPLEXITY },
  { token: 'MistralAI-User', vendor: 'Mistral', category: 'ai-assistant', docs: MISTRAL },
  { token: 'meta-externalfetcher', vendor: 'Meta', category: 'ai-assistant', note: 'Links a person shares with Meta AI, and agent navigation', docs: META },
  { token: 'Amzn-User', vendor: 'Amazon', category: 'ai-assistant', docs: AMAZON },
  { token: 'Google-GeminiNotebook', vendor: 'Google', category: 'ai-assistant', ua: ['Google-GeminiNotebook', 'Google-NotebookLM'], note: 'Sources a person adds to a notebook (formerly Google-NotebookLM)', docs: GOOGLE_USER },
  { token: 'Gemini-Deep-Research', vendor: 'Google', category: 'ai-assistant', note: 'Seen in the wild, not on Google\'s crawler pages', docs: AI_ROBOTS },
  { token: 'Google-Agent', vendor: 'Google', category: 'ai-agent', note: 'Navigates and acts on a person\'s request', docs: GOOGLE_USER },
  { token: 'Claude-Agent', vendor: 'Anthropic', category: 'ai-agent', note: 'Anthropic-hosted browser acting for a person', docs: 'https://support.claude.com/en/articles/18234133' },
  { token: 'Devin', vendor: 'Cognition', category: 'ai-coding-agent', ua: ['Devin/'], docs: AI_ROBOTS },
]

/** The group (`training`, `search`, `user`) of a category; unknown categories count as training. */
export const groupOf = (category) => AI_CATEGORIES[category]?.group ?? 'training'

/** The firewall list (`ai-training`, `ai-search`, `ai-assistants`) of a category. */
export const listOf = (category) => AI_CATEGORIES[category]?.list ?? 'ai-training'

/** Bots of one group. */
export const botsOf = (group) => AI_BOTS.filter((b) => groupOf(b.category) === group)

/** robots.txt tokens of one group (robots-only tokens included). */
export const tokensOf = (group) => botsOf(group).map((b) => b.token)

/** User-agent substrings of one group or firewall list (robots-only tokens never appear as a user agent). */
export const userAgentsOf = (groupOrList) =>
  AI_BOTS.filter((b) => !b.robotsOnly && (groupOf(b.category) === groupOrList || listOf(b.category) === groupOrList)).flatMap((b) => b.ua ?? [b.token])

const BY_LENGTH = AI_BOTS.filter((b) => !b.robotsOnly).flatMap((b) => (b.ua ?? [b.token]).map((p) => [p.toLowerCase(), b])).sort((a, b) => b[0].length - a[0].length)

/**
 * The AI bot a user agent (or a firewall list entry) belongs to, or null: `{ token, vendor, category, group }`.
 * Case-insensitive substring match, longest pattern first so "Claude-SearchBot" is not taken for a shorter token.
 */
export function classifyAiBot(ua) {
  if (typeof ua !== 'string' || !ua) return null
  const s = ua.toLowerCase()
  for (const [p, b] of BY_LENGTH) if (s.includes(p)) return { token: b.token, vendor: b.vendor, category: b.category, group: groupOf(b.category) }
  return null
}
