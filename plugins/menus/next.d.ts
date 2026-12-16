// SPDX-License-Identifier: MIT
// Types of separe/next/menus (plugins/menus/next.js).

/** One item of a menu as the website gets it. */
export interface MenuItem {
  key: string
  /** The item's label in the language, else the linked page's title. */
  label: string
  /** The URL resolved for the language and site; null for a heading that only opens its sub-items. */
  href: string | null
  /** The link's kind: internal (a page), external, email, phone, anchor or file; null for a heading. */
  kind: 'internal' | 'external' | 'email' | 'phone' | 'anchor' | 'file' | null
  newTab: boolean
  /** An absolute http(s) URL of another website. */
  external: boolean
  /** The linked document (internal links). */
  id?: string
  type?: string
  children: MenuItem[]
}

/** An item the website leaves out, for callers with content:read. */
export interface MenuIssue {
  key: string
  path: string
  problem: 'target_missing' | 'target_unpublished' | 'no_url' | 'no_label'
  label: string | null
  target?: string
  message: string
}

export interface MenuLocation {
  location: string
  title: string
  site: string | null
  lang: string
  menu: { id: string; title: string | null; updatedAt: string | null } | null
  items: MenuItem[]
  issues?: MenuIssue[]
  others?: { id: string; title: string | null }[]
}

export interface MenusSource {
  apiHost: string
  projectId: string
  dataset?: string
  token?: string
  /** Called with a URL string (a client's `fetch` option fits). */
  fetch?: (input: string, init?: any) => Promise<Response>
  /** Retries of a read that failed on the way (default 3; 0: off), as in createClient. */
  maxRetries?: number
  retryDelay?: (attempt: number) => number
}

export interface LocationOptions {
  site?: string
  lang?: string
  /** Read the drafts (needs a token with content:read). */
  draft?: boolean
  token?: string
  /** Next's fetch cache options; default: revalidate every 300 s with the menu's cache tags. */
  next?: { revalidate?: number | false; tags?: string[] }
  cache?: RequestCache
  /** Returned instead of throwing when the read fails, such as `{ items: [] }`. */
  fallback?: Partial<MenuLocation> | null
}

export interface Menus {
  location(name: string, opts?: LocationOptions): Promise<MenuLocation>
  /** The cache tags of menu reads (revalidateTag). */
  tags: string[]
}

export function createMenus(source: MenusSource | { config(): MenusSource }, defaults?: Omit<LocationOptions, 'token'>): Menus
export function flattenMenu(items: MenuItem[] | undefined, depth?: number): (MenuItem & { depth: number })[]
export function isActive(item: MenuItem | undefined, pathname: string | undefined): boolean
