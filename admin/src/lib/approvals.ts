// TES-890: one approval model at three levels. The rules say who must approve what, how many people, and which calls of
// agents wait at all: GET/PUT {/v1/projects/:pid | /v1/organizations/:oid | /v1/instance}/approval-rules (`inherited`:
// the rules of the levels above, which hold too; a recommended review rule can be switched off or replaced here). What waits outside every project (an agent's call on an organization
// or the server) is a task like any other: GET /v1/inbox/tasks, POST /v1/inbox/tasks/:id/decide.
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useOrganizations } from './organizations'
import type { Task } from './tasks'

export const RULE_ACTIONS = ['publish', 'schema', 'content', 'call', 'instruction', 'automation'] as const
export const RISKS = ['low', 'medium', 'high'] as const
export type RuleLevel = 'instance' | 'organization' | 'project'
export interface ApprovalRule {
  id: string; title?: string; kinds?: string[]; actions?: string[]; types?: string[]; datasets?: string[]; risk?: string[]
  approvers?: { roles?: string[]; users?: string[] }; count?: number
  /** Calls of agents the rule covers wait for a person, whatever the agent's connection or autonomy says. */
  hold?: boolean
  /** TES-584: what people publish needs an approved review of exactly that content. */
  review?: boolean
  /** TES-973, with `review`: a published document is unpublished or deleted only after a review as well. */
  takedown?: boolean
  /** false: not even a project administrator publishes without the review. */
  exception?: boolean
  /** A review rule above projects: recommended means the level below may change it or switch it off. */
  enforcement?: 'required' | 'recommended'
  /** The recommended rule of a level above this rule stands in for. */
  replaces?: string
}
export interface ApprovalSettings { rules: ApprovalRule[]; remindAfterHours?: number; /** Recommended rules of the levels above that are switched off here. */ off?: string[] }
export type InheritedRule = ApprovalRule & { level: RuleLevel; state: 'on' | 'off' | 'replaced' }
export interface RulesAnswer { approvals: ApprovalSettings; /** The rules of the levels above. */ inherited: InheritedRule[]; dryRun?: boolean; affected?: { rule: string; tasks: { id: string; title: string }[] }[] }
/** Whose rules. */
export type RulesAt = { level: 'project' | 'organization'; id: string } | { level: 'instance' }

const enc = encodeURIComponent
const rulesPath = (at: RulesAt) => `/v1/${at.level === 'instance' ? 'instance' : `${at.level}s/${enc(at.id)}`}/approval-rules`
export const rulesApi = (at: RulesAt) => ({
  get: () => api<RulesAnswer>(rulesPath(at)),
  save: (body: ApprovalSettings, dryRun = false) => api<RulesAnswer>(rulesPath(at), { method: 'PUT', body: { ...body, dryRun } }),
})
export const rulesKey = (at: RulesAt) => ['approval-rules', at.level, at.level === 'instance' ? '' : at.id] as const

/** A call that waits outside projects, and the level it waits at. */
export interface OutsideTask extends Task { level: { scope: 'instance' } | { scope: 'organization'; organization: { id: string; name: string } }; url: string }
export const levelLabel = (l: OutsideTask['level']) => (l.scope === 'instance' ? 'Server' : l.organization.name)
export const outsideTasksApi = {
  list: (status: 'open' | 'all') => api<{ tasks: OutsideTask[]; open: number }>('/v1/inbox/tasks', { query: { status } }),
  get: (id: string) => api<{ task: OutsideTask }>(`/v1/inbox/tasks/${enc(id)}`).then((r) => r.task),
  decide: (id: string, decision: 'approve' | 'reject', comment?: string) => api<{ task: OutsideTask }>(`/v1/inbox/tasks/${enc(id)}/decide`, { body: { decision, ...(comment ? { comment } : {}) } }).then((r) => r.task),
}
export const outsideTasksKey = ['outside-tasks'] as const
/** The Studio's Inbox outside projects. */
export const OUTSIDE_INBOX_PATH = '/inbox'

/** How many calls outside projects wait for this person; null for people who administer no level (nothing waits there for them). */
export function useOutsideNeeds(): number | null {
  const { orgs, superadmin } = useOrganizations()
  const admin = superadmin || orgs.some((o) => o.role === 'administrator')
  const q = useQuery({ queryKey: [...outsideTasksKey, 'open'], queryFn: () => outsideTasksApi.list('open'), enabled: admin, refetchInterval: 60_000, retry: false })
  return admin ? (q.data?.tasks.filter((t) => t.canDecide && (t.approval?.mayApprove ?? true)).length ?? 0) : null
}
