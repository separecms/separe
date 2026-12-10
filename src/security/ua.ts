// TES-767: a user agent as the security screens read it: browser and version, operating system, device type, and
// whether it is a known bot, AI crawler or HTTP library, named from the firewall's curated lists (the same entries the
// presets and userAgentList rules use, with their categories) and the search engines and link previews the lists
// must never match. No dependency; the browser part is src/identity/device.ts.
import { deviceOf, type DeviceInfo } from '../identity/device.ts'
import { UA_LISTS, entryCategory, catalogueCategory } from '../../sdk/firewall.js'
import type { UaClass } from './events.ts'

export interface UaInfo {
  browser: string
  version: string | null
  os: string | null
  device: DeviceInfo['type']
  class: UaClass
  /** A known bot: its name (the list entry that matched), the list and the entry's category (ai-training, seo, http-library, search, …). */
  bot: { name: string; list: string; category: string } | null
}

/** Search engines, link previews and monitors: never on a block list, but bots all the same. */
const GOOD_BOTS: [RegExp, string, string][] = [
  [/Googlebot|Google-InspectionTool|AdsBot-Google|Mediapartners-Google|Storebot-Google/i, 'Googlebot', 'search'],
  [/bingbot|BingPreview|msnbot/i, 'Bingbot', 'search'],
  [/DuckDuckBot/i, 'DuckDuckBot', 'search'], [/Applebot/i, 'Applebot', 'search'], [/YandexBot|YandexImages/i, 'YandexBot', 'search'],
  [/Baiduspider/i, 'Baiduspider', 'search'], [/SeznamBot/i, 'SeznamBot', 'search'], [/Qwantbot/i, 'Qwantbot', 'search'], [/Yeti\//i, 'Yeti', 'search'], [/Sogou/i, 'Sogou', 'search'],
  [/facebookexternalhit|Facebot/i, 'Facebook preview', 'link-preview'], [/Twitterbot/i, 'Twitterbot', 'link-preview'], [/Slackbot/i, 'Slackbot', 'link-preview'],
  [/LinkedInBot/i, 'LinkedInBot', 'link-preview'], [/Discordbot/i, 'Discordbot', 'link-preview'], [/TelegramBot/i, 'TelegramBot', 'link-preview'], [/WhatsApp/i, 'WhatsApp', 'link-preview'],
  [/Pinterest/i, 'Pinterest', 'link-preview'], [/redditbot/i, 'redditbot', 'link-preview'], [/Mastodon/i, 'Mastodon', 'link-preview'],
  [/UptimeRobot|Pingdom|StatusCake|Better ?Uptime|uptime-kuma/i, 'Uptime monitor', 'monitor'],
]
const GENERIC_BOT = /\b([\w.-]*(?:bot|crawler|spider|scanner|crawl))\b/i

const VERSION: [RegExp, string][] = [[/Edg\/([\d.]+)/, 'Edge'], [/OPR\/([\d.]+)/, 'Opera'], [/(?:Firefox|FxiOS)\/([\d.]+)/, 'Firefox'], [/(?:Chrome|CriOS)\/([\d.]+)/, 'Chrome'], [/Version\/([\d.]+).*Safari\//, 'Safari']]

/** The browser's major (and minor, when it says one) version. */
function versionOf(ua: string, browser: string): string | null {
  for (const [re, b] of VERSION) {
    if (b !== browser) continue
    const m = re.exec(ua)
    if (m) { const parts = m[1].split('.'); return parts[1] && parts[1] !== '0' && b === 'Safari' ? `${parts[0]}.${parts[1]}` : parts[0] }
  }
  return null
}

/** One compiled test per list entry (substring or /regex/), rebuilt when the lists change. */
type Entry = { list: string; pattern: string; test: (ua: string) => boolean }
let compiled: { key: Record<string, string[]>; entries: Entry[] } | null = null
function entries(lists: Record<string, string[]>): Entry[] {
  if (compiled?.key === lists) return compiled.entries
  const out: Entry[] = []
  // AI lists first: an AI crawler that also says "bot" is named as the AI crawler.
  const order = ['ai-training', 'ai-search', 'ai-assistants', 'scrapers', 'tools'].filter((l) => lists[l]).concat(Object.keys(lists).filter((l) => !['ai-training', 'ai-search', 'ai-assistants', 'scrapers', 'tools'].includes(l)))
  for (const list of order) {
    for (const pattern of lists[list] ?? []) {
      const m = /^\/(.+)\/[imsu]*$/.exec(pattern)
      let test: (ua: string) => boolean
      if (m) { try { const re = new RegExp(m[1], 'i'); test = (ua) => re.test(ua) } catch { continue } } else { const p = pattern.toLowerCase(); test = (ua) => ua.toLowerCase().includes(p) }
      out.push({ list, pattern, test })
    }
  }
  compiled = { key: lists, entries: out }
  cache.clear()
  return out
}

const cache = new Map<string, UaInfo>()

/** Read a user agent; `lists` are the active curated lists (firewall(app).lists.lists), the built-in ones by default. */
export function readUserAgent(ua: string | null | undefined, lists: Record<string, string[]> = UA_LISTS as Record<string, string[]>): UaInfo {
  const all = entries(lists)
  const s = (ua ?? '').slice(0, 1000)
  const hit = cache.get(s)
  if (hit) return hit
  const d = deviceOf(s || null)
  let info: UaInfo = { browser: d.browser, version: s ? versionOf(s, d.browser) : null, os: d.os, device: d.type, class: !s ? 'unknown' : d.type === 'script' ? 'tool' : 'browser', bot: null }
  if (s) {
    const listed = all.find((e) => e.test(s))
    const good = listed ? null : GOOD_BOTS.find(([re]) => re.test(s))
    if (listed) {
      const name = listed.pattern.replace(/^\/\^?|\$?\/[imsu]*$/g, '').replace(/[\\/]+$/, '').replace(/\\/g, '') || listed.pattern
      const category = (catalogueCategory(listed.pattern) as string | null) ?? entryCategory(listed.list as Parameters<typeof entryCategory>[0], listed.pattern)
      info = { ...info, class: listed.list.startsWith('ai-') ? 'ai' : listed.list === 'tools' ? 'tool' : 'bot', bot: { name, list: listed.list, category } }
    } else if (good) {
      info = { ...info, class: 'bot', bot: { name: good[1], list: 'known', category: good[2] } }
    } else if (info.class === 'browser' && GENERIC_BOT.test(s) && !/Mozilla\/5\.0 \((?:Windows|Macintosh|X11|iPhone|iPad|Linux; Android)[^)]*\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) (?:Chrome|Version)\/[\d.]+ (?:Mobile )?Safari\/[\d.]+$/.test(s)) {
      info = { ...info, class: 'bot', bot: { name: GENERIC_BOT.exec(s)![1], list: 'unlisted', category: 'bot' } }
    }
  }
  if (cache.size > 5000) cache.clear()
  cache.set(s, info)
  return info
}

/** "Chrome 131 on macOS", "GPTBot (AI training)", "curl", "No user agent". */
export function uaLabel(u: UaInfo): string {
  if (u.bot) return u.bot.name
  if (u.class === 'unknown') return 'No user agent'
  const b = u.version ? `${u.browser} ${u.version}` : u.browser
  return u.os ? `${b} on ${u.os}` : b
}
