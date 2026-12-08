// TES-743 (F1): refused requests of callers from outside a project's organization. A refused write is a
// `request.denied` event in the activity log of the project it aimed at, which its administrators and the
// organization's administrators read. On a server shared by several organizations (an agency and its clients) the
// caller can be a person or a token of another organization, whose name, email address, ids and token labels are
// none of their business ("a client never sees the agency's other clients", docs/guides/organizations.md).
//
// So the event is redacted when it is written (every read path, the export, the archives, live updates, facets and
// filters then hold nothing to leak): the project's copy names "someone outside this organization" or "a token from
// outside this organization", with no id, label, email, IP address or user agent. The full identity goes into a
// second event at the instance level (no project, no organization), which only the instance admin reads, with the
// project and dataset in its details and the same request id.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import { knownToOrganization } from '../organizations/access.ts'
import { actorOf, type ActivityInput } from './log.ts'

export const OUTSIDE_PERSON = 'Someone outside this organization'
export const OUTSIDE_TOKEN = 'A token from outside this organization'

/**
 * Is the principal one the readers of this project's log may know: the server's own administration (an instance admin,
 * an instance token), a member of the project, a member of its organization (or of another of its projects), or a
 * token of the project or its organization?
 */
export function insideProject(app: App, p: Principal, projectId: string): boolean {
  const project = app.admin.project(projectId)
  if (!project) return true
  const oid = project.organizationId ?? null
  const person = (u: Pick<User, 'id'> | null | undefined): boolean => {
    if (!u) return false
    const user = app.admin.userById(u.id)
    return !!user && (user.isInstanceAdmin || !!app.identity.store.grant(projectId, user.id) || knownToOrganization(app, oid, user.id))
  }
  switch (p.kind) {
    case 'user': return p.seeAs ? person(p.seeAs.admin) : person(p.user)
    case 'personal': return person(p.user)
    case 'instance': return true
    case 'organization': return !!oid && p.token.organizationId === oid
    case 'token': {
      const t = p.token
      if (t.credential === 'instance') return true
      if (t.credential === 'personal' && t.userId) return person({ id: t.userId })
      if (t.organizationId) return t.organizationId === oid
      if (t.projectId === projectId) return true
      return !!oid && app.admin.project(t.projectId)?.organizationId === oid
    }
    default: return true
  }
}

/**
 * Record a refused request in a project (`request.denied`): as it is for a caller inside the project's organization,
 * redacted in the project and in full at the instance level for anyone else (see the file comment).
 */
export function recordDenied(app: App, e: ActivityInput & { actor: Principal; projectId: string | null }): void {
  if (!e.projectId || insideProject(app, e.actor, e.projectId)) { app.activity.record(e); return }
  const kind = actorOf(e.actor).kind
  const token = e.actor.kind === 'token' || e.actor.kind === 'organization' || e.actor.kind === 'instance'
  app.activity.record({
    ...e, clientInfo: false, details: { ...e.details, outside: true },
    actor: { kind: token ? 'token' : kind === 'agent' ? 'agent' : 'user', id: null, label: token ? OUTSIDE_TOKEN : OUTSIDE_PERSON },
  })
  app.activity.record({ ...e, projectId: null, organizationId: null, dataset: null, details: { ...e.details, project: e.projectId, ...(e.dataset ? { dataset: e.dataset } : {}) } })
}
