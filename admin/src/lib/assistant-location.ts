// TES-776: where the person is, sent to the assistant with every message (POST …/ai/assistant/:dataset { location }).
// Every screen gets a location from its route: the path, a screen id and label from the navigation lists (lib/nav.ts)
// and the URL's query, which holds the filters, search and sort the screens keep there. A screen adds what the route
// does not say through one hook, useAssistantLocation: a better label, the type, filters kept outside the URL and the
// selected rows. Several parts of a screen can declare at once (the desk's list and the editor beside it): the params
// and selection of all of them are merged, and the newest part that names a screen names the location.
import { useEffect, useState } from 'react'
import { create } from '@/components/app/store'
import { DASHBOARD_NAV, PROJECT_NAV, SETTINGS_SECTIONS } from './nav'
import { ORG_SECTIONS } from './organizations'
import { findAdminItem } from '@/screens/instance/nav'

export type LocationValue = string | number | boolean | null | string[]
/** The location as the server takes it (src/ai/assistant/location.ts has the caps). */
export interface AssistantLocation {
  path: string
  screen: { id: string; label: string }
  params?: Record<string, LocationValue>
  selection?: { ids: string[]; count: number }
}
/**
 * What a screen declares: its id and label (left out by a part that only adds params, such as a list beside the editor),
 * params the route does not hold, and the selected rows.
 */
export interface ScreenLocation {
  screen?: string
  label?: string
  params?: Record<string, LocationValue | undefined>
  selection?: Iterable<string>
}
interface Declared { screen?: { id: string; label: string }; params?: Record<string, LocationValue | undefined>; selection?: { ids: string[]; count: number } }

const MAX = { path: 512, label: 120, params: 24, value: 300, list: 20, selected: 50 } as const
const PARAM_KEY = /^[A-Za-z][\w.-]{0,39}$/

/** The declarations of the screens that are on, in the order they mounted. */
export const assistantLocationStore = create<ReadonlyMap<symbol, Declared>>(new Map())

/** A screen tells the assistant where the person is (merged over the route's location while the screen is mounted). */
export function useAssistantLocation(loc: ScreenLocation) {
  const [token] = useState(() => Symbol('assistant-location'))
  const all = loc.selection ? [...loc.selection] : []
  const declared: Declared = { ...(loc.screen ? { screen: { id: loc.screen, label: loc.label ?? '' } } : {}), ...(loc.params ? { params: loc.params } : {}), ...(all.length ? { selection: { ids: all.slice(0, MAX.selected), count: all.length } } : {}) }
  const key = JSON.stringify(declared)
  // Set in place (the screen keeps its place in the order); removed only when the screen unmounts.
  useEffect(() => { assistantLocationStore.set((m) => new Map(m).set(token, declared)) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps -- the key is the value
  useEffect(() => () => assistantLocationStore.set((m) => { const n = new Map(m); n.delete(token); return n }), [token])
}

const humanize = (s: string) => s.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
const screenId = (s: string) => { const id = s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 64); return /^[a-z]/.test(id) ? id : `screen-${id}`.slice(0, 64) }
const cap = (v: string) => (v.length > MAX.value ? `${v.slice(0, MAX.value - 1)}…` : v)

const joined = (ids: string[], labels: string[]) => ({ id: screenId(ids.join('.')), label: labels.join(' › ') })

/** TES-781: the screens outside projects (Server admin, organizations, Account, the project list). */
function outsideScreen(parts: string[]): { id: string; label: string } | null {
  const [top, a, b, c] = parts
  if (!top || top === 'projects') return { id: 'projects', label: 'Projects' }
  if (top === 'new') return { id: 'new-project', label: 'New project' }
  if (top === 'help') return { id: 'help', label: 'Help' }
  if (top === 'account') return a ? joined(['account', a], ['Account', humanize(a)]) : { id: 'account', label: 'Account' }
  if (top === 'instance') {
    if (a === 'organization') {
      const sec = ORG_SECTIONS.find((s) => s.id === (b ?? 'general'))
      return joined(['server-admin', 'organization', ...(sec ? [sec.id] : [])], ['Server admin', 'Organization', ...(sec ? [sec.label] : [])])
    }
    const item = findAdminItem(a)
    if (!item) return { id: 'server-admin', label: 'Server admin' }
    const sub = item.subs?.find((s) => s.id === b)
    return joined(['server-admin', item.id, ...(sub ? [sub.id] : [])], ['Server admin', item.label, ...(sub ? [sub.label] : [])])
  }
  if (top === 'organizations') {
    if (!a) return { id: 'organizations', label: 'All organizations' }
    if (b !== 'settings') return { id: 'organization', label: 'Organization' }
    const sec = ORG_SECTIONS.find((s) => s.id === (c ?? 'general'))
    return joined(['organization', 'settings', ...(sec ? [sec.id] : [])], ['Organization settings', ...(sec ? [sec.label] : [])])
  }
  return null
}

/** The screen of a Studio route (/p/:pid/:ds/<section>/…, or a screen outside projects) from the navigation lists, for screens that declare nothing. */
export function routeScreen(pathname: string): { id: string; label: string } {
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] !== 'p') { const out = outsideScreen(parts); if (out) return out }
  const [section, ...rest] = parts[0] === 'p' ? parts.slice(3) : parts
  if (!section) return { id: 'home', label: 'Project home' }
  if (section === 'settings') {
    const sec = SETTINGS_SECTIONS.find((x) => x.id === (rest[0] ?? 'general'))
    const tab = sec?.tabs?.find((x) => x.id === rest[1])
    if (!sec) return { id: 'settings', label: 'Settings' }
    return { id: screenId(['settings', sec.id, ...(tab ? [tab.id] : [])].join('.')), label: ['Settings', sec.label, ...(tab ? [tab.label] : [])].join(' › ') }
  }
  const item = [DASHBOARD_NAV, ...PROJECT_NAV].find((x) => x.id === section)
  if (item) return { id: item.id, label: item.label }
  return { id: screenId(section), label: section === 'help' ? 'Help' : section === 'plugins' ? 'Plugin tool' : humanize(section) }
}

/** The query of a URL as params: one value per key, a list for a repeated key, each capped. */
function queryParams(search: string): Record<string, LocationValue> {
  const q = new URLSearchParams(search)
  const out: Record<string, LocationValue> = {}
  for (const k of new Set(q.keys())) {
    if (!PARAM_KEY.test(k)) continue
    const all = q.getAll(k).filter(Boolean).map(cap)
    if (all.length) out[k] = all.length === 1 ? all[0] : all.slice(0, MAX.list)
  }
  return out
}

/** The location of this moment: the route's, with the screens' declarations over it. */
export function currentLocation(o: { pathname: string; search: string; dataset: string; declared: ReadonlyMap<symbol, Declared> }): AssistantLocation {
  const list = [...o.declared.values()]
  const top = list.filter((d) => d.screen).at(-1)?.screen
  const route = routeScreen(o.pathname)
  const screen = top ? { id: screenId(top.id), label: (top.label.trim() || route.label).slice(0, MAX.label) } : route
  // The dataset first (none outside projects), then what the screens declared (they know better), then the URL's query.
  const params: Record<string, LocationValue> = o.dataset ? { dataset: o.dataset } : {}
  const add = (k: string, v: LocationValue | undefined) => {
    if (k in params || !PARAM_KEY.test(k) || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return
    if (Object.keys(params).length < MAX.params) params[k] = typeof v === 'string' ? cap(v) : Array.isArray(v) ? v.slice(0, MAX.list).map(cap) : v
  }
  for (const d of [...list].reverse()) for (const [k, v] of Object.entries(d.params ?? {})) add(k, v)
  for (const [k, v] of Object.entries(queryParams(o.search))) add(k, v)
  const selection = [...list].reverse().find((d) => d.selection)?.selection
  const full = `${o.pathname}${o.search}`
  return { path: (full.length <= MAX.path ? full : o.pathname).slice(0, MAX.path), screen, params, ...(selection ? { selection } : {}) }
}
