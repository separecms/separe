// TES-985: what somebody leaves in a project, and handing it over to one person (server: src/identity/handover.ts).
import type { QueryClient } from '@tanstack/react-query'
import { api } from './api'

export interface LeftDocument { dataset: string; id: string; type: string; title: string }
export interface LeftPlan { kind: 'schedule' | 'release'; dataset: string; id: string; title: string; action: string; at: string | null; timezone: string | null; documentId?: string; type?: string; documents?: number }
/** `hidden`: how many more there are that the signed-in person may not read; `total` includes them. */
export interface Left<T> { total: number; hidden: number; items: T[] }
export interface Leaves {
  user: { id: string; name: string; former?: true }
  planned: Left<LeftPlan>
  documents: Left<LeftDocument & { fields: string[] }>
  access: Left<LeftDocument> | null
  automations: Left<{ id: string; title: string }> | null
  agents: Left<{ id: string; slug: string; title: string }>
  authors: Left<LeftDocument & { credits: number }>
  nothing: boolean
}
export interface LeftProject { project: { id: string; name: string; dataset: string | null }; canHandOver: boolean; people: Leaves[] }
export interface Candidate { id: string; name: string; email?: string; projects: string[] }
export interface HandOverView { projects: LeftProject[]; candidates: Candidate[]; notes: boolean }

export interface Kept { kind: 'planned' | 'document' | 'access'; dataset: string; id: string; title: string; code: string; message: string }
export interface HandedOver { user: Leaves['user']; planned: number; documents: number; access: number; kept: Kept[]; hidden: number }
/** What a hand-over did (dry run: would do) in one project; `skipped`: nothing moved there, and why. */
export interface ProjectHandOver { project?: { id: string; name: string }; people: HandedOver[]; skipped?: { code: string; message: string } }
export interface HandOverInput { to: string; documents: boolean }

const enc = encodeURIComponent
const project = (pid: string) => `/v1/projects/${enc(pid)}`
type Answer = { handedOver?: HandedOver[] }
const one = (r: Answer | null | undefined): ProjectHandOver[] => [{ people: r?.handedOver ?? [] }]

export const handOverApi = {
  /** People of one project. */
  view: (pid: string, uids: string[]) => api<HandOverView>(`${project(pid)}/hand-over`, { query: { users: uids.join(',') } }),
  /** Hand over without removing anybody (and the dry run before a removal). */
  handOver: (pid: string, from: string[], input: HandOverInput, dryRun = false) =>
    api<{ people: HandedOver[] }>(`${project(pid)}/hand-over`, { body: { from, ...input, dryRun } }).then((r): ProjectHandOver[] => [{ people: r.people }]),
  removeMember: (pid: string, uid: string, handOver: HandOverInput | null) =>
    api<Answer>(`${project(pid)}/members/${enc(uid)}`, { method: 'DELETE', ...(handOver ? { body: { handOver } } : {}) }).then(one),
  organizationView: (oid: string, uid: string) => api<HandOverView>(`/v1/organizations/${enc(oid)}/members/${enc(uid)}/hand-over`),
  leaveOrganization: (oid: string, uid: string, handOver: HandOverInput | null, dryRun = false) =>
    api<{ handedOver?: ProjectHandOver[] } | null>(`/v1/organizations/${enc(oid)}/members/${enc(uid)}`, { method: 'DELETE', ...(handOver ? { body: { handOver, dryRun } } : {}) }).then((r) => r?.handedOver ?? []),
  accountView: (uid: string) => api<HandOverView>(`/v1/instance/users/${enc(uid)}/hand-over`),
  deleteAccount: (uid: string, handOver: HandOverInput | null, o: { force?: boolean; dryRun?: boolean } = {}) =>
    api<{ handedOver?: ProjectHandOver[] } | null>(`/v1/instance/users/${enc(uid)}`, { method: 'DELETE', ...(o.force ? { query: { force: 'true' } } : {}), ...(handOver ? { body: { handOver, dryRun: !!o.dryRun } } : {}) }).then((r) => r?.handedOver ?? []),
}

export const leavesKey = (pid: string, uid: string) => ['hand-over', pid, uid] as const
/** After a hand-over: the lists that name who planned, who has access and who is in a field. */
export function invalidateHandOver(qc: QueryClient) {
  for (const key of ['hand-over', 'docs', 'releases', 'calendar', 'tasks', 'inbox']) void qc.invalidateQueries({ queryKey: [key] })
}

const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString()} ${x === 1 ? one : many}`
const list = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

/** Sums over projects and people. */
export function handedOverTotals(r: ProjectHandOver[]) {
  const t = { planned: 0, documents: 0, access: 0, kept: [] as Kept[], hidden: 0 }
  for (const h of r.flatMap((p) => p.people)) { t.planned += h.planned; t.documents += h.documents; t.access += h.access; t.hidden += h.hidden; t.kept.push(...h.kept) }
  return t
}
/** "takes over 3 planned publishes, gets full access to 1 restricted document and replaces them in 2 drafts"; '' when nothing moves. */
export function handedOverText(r: ProjectHandOver[], past = false): string {
  const t = handedOverTotals(r)
  return list([
    ...(t.planned ? [`${past ? 'took' : 'takes'} over ${n(t.planned, 'planned publish', 'planned publishes')}`] : []),
    ...(t.access ? [`${past ? 'got' : 'gets'} full access to ${n(t.access, 'restricted document')}`] : []),
    ...(t.documents ? [`${past ? 'replaced' : 'replaces'} them in ${n(t.documents, 'draft')}`] : []),
  ])
}
