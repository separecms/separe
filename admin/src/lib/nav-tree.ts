// TES-882: the Studio's one gating rule and its one navigation resolver. A place of the Studio (a project tool, a page of
// Settings, Server admin, an organization or Account) says who may open it on its own definition; every list, menu,
// search and route asks here. The four hubs (Settings lib/nav.ts, Server admin screens/instance/nav.ts, an organization
// lib/organizations.ts, Account lib/account-nav.ts) are trees of the same nodes: groups, places, and the pages of a
// place. visible() lists what a person has, resolve() says what an address answers, destinations() what a search finds.
// No imports at run time: node's test runner loads it (test/nav-tree.test.ts).
import type { LucideIcon } from 'lucide-react'

/** The person and the place they are in: a project (ProjectCtxValue), an organization, the server or the account. */
export interface NavEnv {
  can: (perm: string) => boolean
  moduleOn: (module: any) => boolean
  /** A suspended organization's project: `can` grants reads only. */ suspended?: boolean
  role?: string
}

/** Who may open a place. Every condition given has to hold. */
export interface NavRule<E extends NavEnv = NavEnv> {
  /** The permission that opens it. */
  perm?: string
  /** The permission to do something on it (TES-825): people who would only read the page do not have it at all. */
  use?: string
  /** The optional module it belongs to (src/modules.ts). */
  module?: string
  /** Any other condition. */
  when?: (env: E) => boolean
}

// A suspended organization's project is read-only: its administrators still see every settings page, read only, rather
// than losing their settings.
const mayUse = (env: NavEnv, use: string) => env.can(use) || env.can('admin') || (!!env.suspended && (env.role === 'admin' || env.role === 'owner'))

/** Why this person cannot open a place now: its module is off, or their role (or the place's condition) does not allow it. */
export function refusal<E extends NavEnv>(rule: NavRule<E>, env: E): 'module' | 'access' | null {
  if (rule.module && !env.moduleOn(rule.module)) return 'module'
  if ((rule.perm && !env.can(rule.perm)) || (rule.use && !mayUse(env, rule.use)) || (rule.when && !rule.when(env))) return 'access'
  return null
}

/** A page of a place (a tab, a sub-page), or a part of it. */
export interface NavPage<E extends NavEnv = NavEnv> extends NavRule<E> {
  /** Its path segment. */
  id: string
  label: string
  /** One line for menus and searches. */
  hint?: string
  /** More words a search finds it by. */
  keywords?: string
  /** A page of many things (a table, charts) takes the full width (layout.tsx PAGE_WIDTH). */
  wide?: boolean
  /** The segment after it is an item: with a page of its own (settings/data/datasets/<name>), or open in a sheet over this one. */
  items?: boolean | 'sheet'
  /** Parts of the page a search finds on their own (an anchor: <page>#<id>, the id of an element on it; lib/hash-target.ts). */
  parts?: NavPage<E>[]
}

/** A place in a hub's menu. */
export interface NavNode<E extends NavEnv = NavEnv> extends NavPage<E> {
  icon: LucideIcon
  hint: string
  /** The id of its group in the menu (NavTree.groups). */
  group: string
  /** Its tabs or sub-pages; the first one a person has is the default. A place without any page left is not shown. */
  pages?: NavPage<E>[]
  /** The menu lists its pages under it (the others draw them as tabs). */
  menu?: boolean
  /** It opens at the hub's own address. */
  index?: boolean
  /** Its address in the hub when it is not its id. */
  path?: string[]
  /** Other first segments that belong to it (it is the current place there). */
  also?: string[]
  /** The name between the hub's and its own where a search shows them ("Server admin › Organization › Members"). */
  within?: string
}

export interface NavTree<E extends NavEnv = NavEnv, N extends NavNode<E> = NavNode<E>> {
  label: string
  /** The menu's groups, in order. */
  groups: readonly { id: string; label: string }[]
  /** The places, in the menu's order. */
  nodes: N[]
  /** Which places the hub may open on (the first one a person has); every place without it. */
  opensOn?: (node: N) => boolean
  /** Only a page with `items` (and a place without pages) takes a further segment; others drop it. */
  strict?: boolean
}

/** The address of a place (and its page) in its hub, as path segments. */
export const nodePath = (node: Pick<NavNode, 'id' | 'path' | 'index'>, page?: string): string[] => [...(node.path ?? (node.index && !page ? [] : [node.id])), ...(page ? [page] : [])]

const withParts = <E extends NavEnv, P extends NavPage<E>>(page: P, env: E): P => (page.parts ? { ...page, parts: page.parts.filter((x) => !refusal(x, env)) } : page)

/**
 * The places this person has, each with the pages and parts they have. A place whose role-bound pages are left out is
 * described by the pages that stay: its own hint and keywords name what the person cannot open.
 */
export const visible = <E extends NavEnv, N extends NavNode<E>>(tree: NavTree<E, N>, env: E): N[] => tree.nodes
  .filter((n) => !refusal(n, env))
  .map((n) => {
    if (!n.pages) return withParts(n, env)
    const pages = n.pages.filter((x) => !refusal(x, env)).map((x) => withParts(x, env))
    const less = n.pages.some((x) => refusal(x, env) === 'access')
    return withParts({ ...n, pages, ...(less ? { hint: pages.map((x) => x.label).join(', '), keywords: undefined } : {}) }, env)
  })
  .filter((n) => !n.pages || n.pages.length > 0)

/** Places by the hub's groups, empty groups left out. */
export const grouped = <N extends NavNode<any>>(tree: Pick<NavTree<any, N>, 'groups'>, nodes: N[]) => tree.groups
  .map((g) => ({ ...g, items: nodes.filter((n) => n.group === g.id) })).filter((g) => g.items.length > 0)

/** Does an address (its segments in the hub) belong to this place? The number of segments that name the place, or 0. */
export function matches(node: Pick<NavNode, 'id' | 'path' | 'also'>, segments: string[]): number {
  if (node.path) return node.path.every((s, i) => segments[i] === s) ? node.path.length : 0
  return segments[0] === node.id || (segments[0] !== undefined && node.also?.includes(segments[0])) ? 1 : 0
}

/** The place and the page an address names, whoever asks (for a title or a breadcrumb, not for access). */
export function locate<E extends NavEnv, N extends NavNode<E>>(tree: NavTree<E, N>, segments: string[]): { node: N; page?: NavPage<E> } | null {
  const node = tree.nodes.find((n) => matches(n, segments))
  return node ? { node, page: node.pages?.find((x) => x.id === segments[matches(node, segments)]) } : null
}

/** What an address answers for a person. */
export type NavAnswer<E extends NavEnv = NavEnv, N extends NavNode<E> = NavNode<E>> =
  /** The place, the page of it that is open (its default page without one in the address) and the segments after them. */
  | { kind: 'page'; node: N; page?: NavPage<E>; rest: string[] }
  /** Its module is off; `to` is where the hub opens. */
  | { kind: 'off'; module: string; to: string[] }
  /** Another address: the person does not have the place (where the hub opens), or it has no such page (its default page). */
  | { kind: 'to'; to: string[] }
  /** No such place. */
  | { kind: 'unknown' }

export function resolve<E extends NavEnv, N extends NavNode<E>>(tree: NavTree<E, N>, segments: string[], env: E): NavAnswer<E, N> {
  const seen = visible(tree, env)
  const start = seen.find((n) => !tree.opensOn || tree.opensOn(n)) ?? seen[0]
  if (!segments.length) return !start ? { kind: 'unknown' } : start.index ? { kind: 'page', node: start, page: start.pages?.[0], rest: [] } : { kind: 'to', to: nodePath(start) }
  const named = locate(tree, segments)
  if (!named) return { kind: 'unknown' }
  const home = start ? nodePath(start) : []
  // A module that is off comes first: whoever opens the address learns why, also without the permission.
  const off = [named.node, named.page].find((x) => x && refusal(x, env) === 'module')
  if (off) return { kind: 'off', module: off.module!, to: home }
  const node = seen.find((n) => n.id === named.node.id)
  if (!node) return { kind: 'to', to: home }
  const depth = matches(node, segments)
  const at = segments.slice(0, depth), after = segments.slice(depth)
  if (!node.pages) return tree.strict && after.length > 1 ? { kind: 'to', to: [...at, after[0]] } : { kind: 'page', node, rest: after }
  const page = after[0] === undefined ? node.pages[0] : node.pages.find((x) => x.id === after[0])
  if (!page) return { kind: 'to', to: at }
  const rest = after.slice(1)
  return tree.strict && rest.length && !page.items ? { kind: 'to', to: [...at, page.id] } : { kind: 'page', node, page, rest }
}

/** One place to go: a place, one of its pages or a part of it. */
export interface NavDestination<N> { key: string; node: N; page?: NavPage<any>; label: string; hint?: string; /** The words it is found by, its label and trail left out. */ keywords: string; /** Where it sits ("Settings › API"). */ trail: string; path: string[]; hash?: string }

/** Every place of the list with its pages and parts, for ⌘K and the searches. */
export const destinations = <N extends NavNode<any>>(tree: Pick<NavTree<any, N>, 'label'>, nodes: N[]): NavDestination<N>[] => nodes.flatMap((node): NavDestination<N>[] => {
  const trail = `${tree.label} › ${node.label}`
  const words = (x: NavPage<any>) => `${x.id} ${x.keywords ?? ''}`.trim()
  const parts = (of: NavPage<any>, key: string, trail: string, path: string[]) => (of.parts ?? []).map((page) => ({ key: `${key}#${page.id}`, node, page, label: page.label, hint: page.hint, keywords: page.keywords ?? '', trail, path, hash: page.id }))
  return [
    { key: node.id, node, label: node.label, hint: node.hint, keywords: words(node), trail: node.within ? `${tree.label} › ${node.within}` : tree.label, path: nodePath(node) },
    ...parts(node, node.id, trail, nodePath(node)),
    // A page named like its place ("Members › Members") is the place itself: only its parts are further destinations.
    ...(node.pages ?? []).flatMap((page) => [
      ...(page.label === node.label ? [] : [{ key: `${node.id}/${page.id}`, node, page, label: page.label, hint: page.hint, keywords: words(page), trail, path: nodePath(node, page.id) }]),
      ...parts(page, `${node.id}/${page.id}`, page.label === node.label ? trail : `${trail} › ${page.label}`, nodePath(node, page.id)),
    ]),
  ]
})
