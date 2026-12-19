// TES-878: the caller of a route that is served at three levels under each level's prefix:
//
//   /v1/instance               instance admins
//   /v1/organizations/:oid     an organization's callers (orgCaller: outsiders get 404 organization_not_found)
//   /v1/projects/:pid          a project's callers (h.access + h.need)
//
// Routes ask `h.levelCaller(c, level, { write, module, … })` once instead of choosing the level's check themselves.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Helpers } from './shared.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import type { Permission, User } from '../../store/types.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { orgCaller, type OrgCaller, type OrgNeed } from '../../organizations/access.ts'
import { moduleEnabled, moduleOff, type ModuleName } from '../../modules.ts'
import { organizationPrincipal } from './organizations.ts'

export type Level = 'instance' | 'organization' | 'project'

export interface LevelOptions {
  /** The route changes what the level stores. */
  write?: boolean
  /**
   * The module the routes belong to: off where the caller asks (the instance, the organization, the project), the
   * answer is 404 module_disabled (moduleOff). src/modules.ts gates project and instance paths it lists before the
   * route runs; organization paths it cannot see, so this is their only check.
   */
  module?: ModuleName
  /** What a project caller needs (default admin). Anonymous callers get 401 first. */
  project?: Permission
  /** What an organization caller needs (orgCaller; default administrator). */
  organization?: OrgNeed
  /**
   * Organization callers limited to some projects (TES-714) are let in: their answer holds no data of other projects.
   * Default: reads yes, writes no (403 limited_to_projects).
   */
  limited?: boolean
  /**
   * How an organization write is refused. Absent: orgCaller's write check (a read-only agent credential 403, a
   * suspended organization 423). Given: the caller must `manage` (not read-only, not limited), else this error; a
   * suspended organization is not refused.
   */
  refuse?: () => SepareError
  /** An organization token that arrives as its per-project token view counts as the organization token (organizationPrincipal). */
  organizationToken?: boolean
}

export interface LevelCaller {
  level: Level
  /** The project of a project caller, else null. */
  projectId: string | null
  /** The organization of an organization caller, else null. */
  organizationId: string | null
  /**
   * The caller may change what this level stores: the instance admin; a project caller with admin; an organization
   * caller that is neither a read-only agent credential nor limited to some projects.
   */
  manage: boolean
  /** The request's principal (a project caller's access holds the principal as the project sees it: `access.principal`). */
  principal: Principal
  /** A project caller's access. */
  access: Access | null
  /** An organization caller. */
  org: OrgCaller | null
  /** The person: the instance admin, a project's signed-in user, an organization caller's user (null for tokens). */
  user: User | null
}

/** The level caller for `h.levelCaller` (src/server/http.ts builds it with the other helpers). */
export function levelCaller(app: App, h: Pick<Helpers, 'access' | 'need' | 'instanceAdmin'>) {
  const moduleAt = (name: ModuleName | undefined, projectId?: string, organizationId?: string) => {
    if (name && !moduleEnabled(app, name, projectId, organizationId)) throw moduleOff(app, name, projectId)
  }
  return (c: Context<Env>, level: Level, o: LevelOptions = {}): LevelCaller => {
    const write = o.write === true
    if (level === 'project') {
      const a = h.access(c, c.req.param('pid')!)
      if (a.principal.kind === 'anonymous') throw unauthorized()
      moduleAt(o.module, a.projectId)
      h.need(a, o.project ?? 'admin')
      return { level, projectId: a.projectId, organizationId: null, manage: can(a, 'admin'), principal: c.get('principal'), access: a, org: null,
        user: a.principal.kind === 'user' ? a.principal.user : null }
    }
    if (level === 'organization') {
      const principal = o.organizationToken ? organizationPrincipal(app, c.get('principal')) : c.get('principal')
      const caller = orgCaller(app, principal, c.req.param('oid')!, o.organization ?? 'administrator', { write: write && !o.refuse, limited: o.limited ?? !write })
      moduleAt(o.module, undefined, caller.organization.id)
      const manage = !caller.readOnly && !caller.projects
      if (write && !manage && o.refuse) throw o.refuse()
      return { level, projectId: null, organizationId: caller.organization.id, manage, principal, access: null, org: caller, user: caller.user }
    }
    const user = h.instanceAdmin(c)
    moduleAt(o.module)
    return { level, projectId: null, organizationId: null, manage: true, principal: c.get('principal'), access: null, org: null, user }
  }
}
