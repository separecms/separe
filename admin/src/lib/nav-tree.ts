// TES-882: the Studio's one gating rule and its one navigation resolver. A place of the Studio (a project tool, a page of
// Settings, Server admin, an organization or Account) says who may open it on its own definition; every list, menu,
// search and route asks here. A page's children are its tabs or sub-pages, one level deep.
// No imports at run time: node's test runner loads it.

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
