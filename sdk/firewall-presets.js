// WS-W (TES-260): curated user-agent lists and firewall presets, shared by the CMS (src/firewall/) and the website
// helper (separe/next withSepareFirewall). Zero dependencies. Bump LISTS_VERSION whenever a list or preset
// changes; it is shown in the Studio and in snapshots so you can tell which lists a website evaluates. Instances can
// replace the lists with a newer lists document without a release (src/firewall/lists.ts, TES-269); no entry may match
// an ordinary browser, search engine or link preview (lists.ts PROTECTED_AGENTS, checked by test/firewall-ops.test.ts).

import { AI_BOTS, AI_CATEGORIES, listOf, classifyAiBot } from './ai-bots.js'

export const LISTS_VERSION = '2026.11.3'

/** The built-in entries of an AI list, from the shared catalogue (sdk/ai-bots.js). */
const aiList = (list) => AI_BOTS.filter((b) => !b.robotsOnly && listOf(b.category) === list).flatMap((b) => b.ua ?? [b.token])

/**
 * User-agent lists. Entries are case-insensitive substrings, or `/regex/` for an exact form. They are deliberately
 * specific: a list entry must not match ordinary browsers, search engines or link previews.
 */
export const UA_LISTS = {
  /** TES-331: crawlers that collect pages for AI training, AI data providers and undocumented AI crawlers. */
  'ai-training': aiList('ai-training'),
  /** TES-331: crawlers that build the index AI assistants search and cite (ChatGPT search, Perplexity, …). */
  'ai-search': aiList('ai-search'),
  /** Fetches an AI assistant or agent makes because a person asked it to (not in any preset; use it in your own rules). */
  'ai-assistants': aiList('ai-assistants'),
  /** Scraping frameworks, headless browsers and aggressive data-collection crawlers. */
  scrapers: [
    'Scrapy', 'colly', 'HeadlessChrome', 'PhantomJS', 'MJ12bot', 'DotBot', 'BLEXBot', 'DataForSeoBot', 'Barkrowler',
    'ZoominfoBot', 'Nimbostratus-Bot', 'node-crawler', 'crawler4j', 'Apache-Nutch', 'serpstatbot', 'magpie-crawler',
  ],
  /** HTTP libraries and command-line tools. Your own servers use these too: never block them on the CMS API. */
  tools: [
    'curl/', 'Wget/', 'python-requests', 'python-urllib', 'Python-urllib', 'aiohttp/', 'python-httpx', 'Go-http-client',
    'Java/', 'okhttp/', '/^Apache-HttpClient\\//', 'libwww-perl', 'GuzzleHttp', 'axios/', 'node-fetch', 'undici', '/^node$/',
    'HTTPie/', 'PostmanRuntime', 'insomnia/', 'Deno/', 'Bun/', 'reqwest/', 'Dart/', 'WinHttp', 'lua-resty-http',
    'Faraday v', 'rest-client/', 'Mechanize', 'Ruby', 'got (https://github.com/sindresorhus/got)',
  ],
}

/**
 * Categories of list entries and the list each one feeds. The AI categories come from sdk/ai-bots.js; public list
 * sources (src/firewall/sources.ts) normalize their entries into the same categories.
 */
export const CATEGORY_LIST = {
  ...Object.fromEntries(Object.entries(AI_CATEGORIES).map(([c, i]) => [c, i.list])),
  'http-library': 'tools',
  'seo': 'scrapers',
  'scanner': 'scrapers',
  'browser-automation': 'scrapers',
  'scraper': 'scrapers',
}

/** Categories of the built-in scrapers and tools entries (the AI entries take theirs from the catalogue). */
const BUILTIN_CATEGORIES = {
  scrapers: {
    Scrapy: 'scraper', colly: 'scraper', 'node-crawler': 'scraper', crawler4j: 'scraper', 'Apache-Nutch': 'scraper', ZoominfoBot: 'scraper', 'magpie-crawler': 'scraper',
    HeadlessChrome: 'browser-automation', PhantomJS: 'browser-automation',
    MJ12bot: 'seo', DotBot: 'seo', BLEXBot: 'seo', DataForSeoBot: 'seo', Barkrowler: 'seo', serpstatbot: 'seo',
    'Nimbostratus-Bot': 'scanner',
  },
}

/**
 * The AI catalogue category of a list entry, or null. A `/regex/` entry is matched by its literal text with the regex
 * syntax removed (`/Perplexity(Bot)/` → PerplexityBot).
 */
export function catalogueCategory(pattern) {
  const p = String(pattern)
  const text = /^\/.+\/$/.test(p) ? p.slice(1, -1).replace(/\(\?:|[\\^$()[\]{}?*+|]/g, '') : p
  return classifyAiBot(text)?.category ?? null
}

/**
 * The category of a list entry: from the AI catalogue for the AI lists (an entry the catalogue does not know is
 * `ai-unclassified` in ai-training, `ai-search` in ai-search and `ai-assistant` in ai-assistants), from the table above for scrapers,
 * and `http-library` for tools.
 */
export function entryCategory(list, pattern) {
  if (list === 'tools') return 'http-library'
  if (list === 'scrapers') return BUILTIN_CATEGORIES.scrapers[pattern] ?? 'scraper'
  const c = catalogueCategory(pattern)
  if (c && listOf(c) === list) return c
  return list === 'ai-assistants' ? 'ai-assistant' : list === 'ai-search' ? 'ai-search' : 'ai-unclassified'
}

/** Paths of the public sign-in endpoints (instance scope). */
const SIGN_IN_PATHS = ['/v1/auth/login', '/v1/auth/setup', '/v1/auth/forgot-password', '/v1/auth/reset-password', '/v1/auth/accept-invite']

/**
 * TES-764: what vulnerability scanners probe for: secret files (.env, version control folders, cloud credentials),
 * server-side scripts (Separe serves none) and admin paths of other software. Path patterns in the rule syntax (prefix
 * match, `*` any characters, a trailing `$` anchors). They hold only outside Separe's own paths (`PROBE_MATCH`
 * adds the route groups), so a document id or a file name can never match. One list: the "Secret-file probes" preset
 * blocks and bans with it, analytics tags matching requests as scanner traffic, and the security log records them as
 * probes (src/firewall/classify.ts isProbePath).
 */
export const PROBE_PATHS = [
  '/.env', '/*/.env', '/.git/', '/*/.git/', '/.git$', '/.svn/', '/.hg/', '/.aws/', '/*/.aws/', '/.ssh/', '/*/.ssh/',
  '/.DS_Store', '/*/.DS_Store', '/.htaccess', '/.htpasswd', '/*.php$', '/*.php/', '/*.asp$', '/*.aspx$', '/*.jsp$', '/*.cgi$',
  '/cgi-bin/', '/*/cgi-bin/', '/phpinfo', '/*/phpinfo', '/vendor/phpunit/', '/*/vendor/phpunit/', '/wp-admin', '/*/wp-admin',
  '/wp-content/', '/*/wp-content/', '/wp-includes/', '/*/wp-includes/',
  // TES-767: credentials, database dumps and admin tools (the security log records these as probes too).
  '/.npmrc', '/.docker/', '/.kube/', '/.vscode/', '/.idea/', '/id_rsa', '/id_ed25519', '/*.sql$', '/*.sql.gz$', '/*.sql.zip$',
  '/server-status$', '/actuator$', '/actuator/', '/phpmyadmin', '/*/phpmyadmin', '/adminer',
]
/** The match of a probe: one of PROBE_PATHS outside the API, the media paths and sign-in (route groups other and studio). */
export const PROBE_MATCH = { routeGroup: ['other', 'studio'], path: PROBE_PATHS }

/**
 * Presets: named rule sets you switch on as a whole. `scopes` says where they are offered (the sign-in endpoints
 * belong to the instance, not to a project). Rules carry `layer`: `cms` (the Separe API), `site` (the website,
 * evaluated by withSepareFirewall) or `both`. `tradeoff` is the one-line consequence the Studio shows on the card
 * (`tradeoffLevel` `warning` when it costs visibility).
 */
export const PRESETS = {
  // TES-331: AI training and AI search are separate presets, so that blocking AI training does not cost citations in AI
  // search.
  'ai-training': {
    title: 'AI training crawlers and scrapers',
    description: 'Blocks anonymous requests from crawlers that collect pages for AI training (GPTBot, ClaudeBot, meta-externalagent, Bytespider, …), AI data providers (CCBot, Diffbot, …), undocumented AI crawlers and scraping frameworks.',
    tradeoff: 'Keeps your pages out of future AI models. ChatGPT, Claude and Perplexity search can still find and cite you.',
    tradeoffLevel: 'info',
    scopes: ['instance', 'project'],
    rules: [
      { id: 'ai-training', action: 'block', layer: 'both', description: 'AI training crawlers, data providers and undocumented AI crawlers (curated list)', match: { principal: ['anonymous'], userAgentList: ['ai-training'] } },
      { id: 'scrapers', action: 'block', layer: 'both', description: 'Scraping frameworks and headless browsers (curated list)', match: { principal: ['anonymous'], userAgentList: ['scrapers'] } },
    ],
  },
  'ai-search': {
    title: 'AI search crawlers',
    description: 'Blocks anonymous requests from crawlers that build the index AI assistants search and cite (OAI-SearchBot, Claude-SearchBot, PerplexityBot, meta-webindexer, …). Not used for training.',
    tradeoff: 'Blocking AI search removes your site from ChatGPT, Claude and Perplexity search answers and citations.',
    tradeoffLevel: 'warning',
    scopes: ['instance', 'project'],
    rules: [
      { id: 'ai-search', action: 'block', layer: 'both', description: 'AI search and citation crawlers (curated list)', match: { principal: ['anonymous'], userAgentList: ['ai-search'] } },
    ],
  },
  'empty-ua': {
    title: 'Empty or tool user agents',
    description: 'On the website: blocks requests without a user agent or from HTTP tools (curl, python-requests, …). On the CMS: only sign-in and form posts, because your own website server talks to the API with such a user agent.',
    scopes: ['instance', 'project'],
    rules: [
      { id: 'empty-ua-site', action: 'block', layer: 'site', description: 'Website: empty user agent', match: { emptyUserAgent: true } },
      { id: 'tool-ua-site', action: 'block', layer: 'site', description: 'Website: HTTP tools and libraries', match: { userAgentList: ['tools'] } },
      { id: 'empty-ua-forms', action: 'block', layer: 'cms', description: 'Form and sign-in posts without a user agent', match: { principal: ['anonymous'], method: ['POST'], routeGroup: ['forms', 'auth'], emptyUserAgent: true } },
      { id: 'tool-ua-forms', action: 'block', layer: 'cms', description: 'Form posts from HTTP tools', match: { principal: ['anonymous'], method: ['POST'], routeGroup: ['forms'], userAgentList: ['tools'] } },
    ],
  },
  'strict-anonymous-queries': {
    title: 'Strict anonymous query limits',
    description: 'Rate limits anonymous GROQ queries to 120 per minute and other anonymous delivery reads to 600 per minute, per IP. Give your website a read token so its builds are not limited.',
    scopes: ['instance', 'project'],
    rules: [
      { id: 'anon-query-rate', action: 'rate_limit', layer: 'cms', description: 'Anonymous queries per IP', match: { principal: ['anonymous'], routeGroup: ['query'] }, rateLimit: { requests: 120, windowSeconds: 60, by: 'ip' } },
      { id: 'anon-delivery-rate', action: 'rate_limit', layer: 'cms', description: 'Anonymous delivery reads per IP', match: { principal: ['anonymous'], routeGroup: ['delivery'] }, rateLimit: { requests: 600, windowSeconds: 60, by: 'ip' } },
    ],
  },
  'protect-forms': {
    title: 'Protect forms',
    description: 'Limits anonymous form submissions to 10 per minute per IP and refuses them without a user agent. On the website, limits POST requests to 20 per minute per IP. Pair it with auto-ban.',
    scopes: ['instance', 'project'],
    rules: [
      { id: 'forms-rate', action: 'rate_limit', layer: 'cms', description: 'Form submissions per IP', match: { principal: ['anonymous'], method: ['POST'], routeGroup: ['forms'] }, rateLimit: { requests: 10, windowSeconds: 60, by: 'ip' } },
      { id: 'forms-empty-ua', action: 'block', layer: 'cms', description: 'Form submissions without a user agent', match: { principal: ['anonymous'], method: ['POST'], routeGroup: ['forms'], emptyUserAgent: true } },
      { id: 'site-post-rate', action: 'rate_limit', layer: 'site', description: 'Website: POST requests per IP', match: { method: ['POST'] }, rateLimit: { requests: 20, windowSeconds: 60, by: 'ip' } },
    ],
  },
  'protect-sign-in': {
    title: 'Protect sign-in',
    description: 'Limits sign-in, setup and password-reset posts to 20 per minute per IP (on top of the per-account throttle) and refuses them from HTTP tools or without a user agent.',
    scopes: ['instance'],
    rules: [
      { id: 'sign-in-rate', action: 'rate_limit', layer: 'cms', description: 'Sign-in posts per IP', match: { method: ['POST'], path: SIGN_IN_PATHS }, rateLimit: { requests: 20, windowSeconds: 60, by: 'ip' } },
      { id: 'sign-in-tools', action: 'block', layer: 'cms', description: 'Sign-in posts from HTTP tools', match: { method: ['POST'], path: SIGN_IN_PATHS, userAgentList: ['tools'] } },
      { id: 'sign-in-empty-ua', action: 'block', layer: 'cms', description: 'Sign-in posts without a user agent', match: { method: ['POST'], path: SIGN_IN_PATHS, emptyUserAgent: true } },
    ],
  },
  // TES-764: scanners ask for secret files in bursts; nothing is exposed (every probe is a 404), but the noise hides
  // real errors. Three probes within five minutes ban the address for an hour (anonymous requests only).
  'secret-file-probes': {
    title: 'Secret-file probes',
    description: 'Blocks anonymous requests for secret files and scripts this server never serves (.env, .git/, .aws/, *.php, /cgi-bin/, .DS_Store, …) and bans the address for an hour after three of them within five minutes. In monitor mode it only logs what it would block and ban.',
    tradeoff: 'Separe serves none of these paths, so no visitor or website is affected. A banned address gets 403 on every anonymous request until the ban ends.',
    tradeoffLevel: 'info',
    scopes: ['instance'],
    rules: [
      { id: 'probes', action: 'block', layer: 'cms', description: 'Requests for secret files and scripts (scanner probes)', match: { principal: ['anonymous'], ...PROBE_MATCH }, ban: { hits: 3, windowSeconds: 300, banSeconds: 3600 } },
    ],
  },
}
