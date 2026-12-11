// TES-517 (C5), TES-551 (W-G2): saved AI actions in the Studio, called **Actions** (server: src/ai/saved-actions.ts,
// routes /v1/projects/:pid/ai/actions in src/server/routes/project-ai.ts). They show in the editor's ✨ menus; "Manage
// actions…" opens their editor (components/agent/AiActions.tsx). The placeholder picker lists the project's
// instructions a prompt can name ({{instruction:<slug>}}).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { AgentActionResult } from './agent'

export type ActionTarget = 'field' | 'document' | 'arrayItem'
export const ACTION_ICONS = ['Sparkles', 'Pencil', 'FileText', 'Search', 'Globe', 'Image', 'Tag', 'Zap', 'Star', 'Send'] as const
export interface AiAction {
  id: string; title: string; icon: string; prompt: string; type: string; path: string; target: ActionTarget; fields: string[] | null
  visibility: 'private' | 'shared'; mine: boolean; ownerLabel: string | null; needsInput: boolean; createdAt: string; updatedAt: string
}
/** An instruction a prompt can name: `slug` is what {{instruction:<slug>}} takes. */
export interface NamedInstruction { slug: string; title: string; activation: string }
export interface ActionList { dataset: string; actions: AiAction[]; instructions: NamedInstruction[]; canWrite: boolean; canShare: boolean }
export interface ActionBody { title: string; prompt: string; icon: string; visibility: 'private' | 'shared'; type: string; path?: string; target: ActionTarget; fields?: string[] | null }
export type ActionRun = Omit<AgentActionResult, 'action' | 'dryRun'> & { savedAction: { id: string; title: string }; dryRun: boolean; written: boolean; transactionId: string | null }

const base = (pid: string) => `/v1/projects/${pid}/ai/actions`
interface ServerList { dataset: string; actions: AiAction[]; canWrite: boolean; canShare: boolean }
interface ProjectInstructions { instructions: { slug: string; title: string; activation: string; state?: string }[]; inherited: { slug: string; title: string; activation: string; state?: string }[] }

/** The saved actions and the instructions their prompts can name. */
async function listOf(pid: string, dataset: string, q: { type?: string; path?: string }): Promise<ActionList> {
  const [a, i] = await Promise.all([
    api<ServerList>(base(pid), { query: { dataset, ...(q.type ? { type: q.type } : {}), ...(q.path !== undefined ? { path: q.path } : {}) } }),
    api<ProjectInstructions>(`/v1/projects/${pid}/ai/instructions`, { query: { dataset } }).catch(() => ({ instructions: [], inherited: [] })),
  ])
  const named = [...i.inherited, ...i.instructions].filter((x) => (x.state ?? 'active') === 'active')
  return { dataset: a.dataset, actions: a.actions, canWrite: a.canWrite, canShare: a.canShare,
    instructions: [...new Map(named.map((x) => [x.slug, { slug: x.slug, title: x.title, activation: x.activation }])).values()] }
}
export const actionKeys = { all: (pid: string, ds: string) => ['ai-actions', pid, ds] as const }

export const actionsApi = (pid: string, dataset: string) => ({
  list: (q: { type?: string; path?: string } = {}) => listOf(pid, dataset, q),
  create: (body: ActionBody) => api<AiAction>(base(pid), { method: 'POST', body: { ...body, dataset } }),
  update: (id: string, body: ActionBody) => api<AiAction>(`${base(pid)}/${encodeURIComponent(id)}`, { method: 'PUT', body: { ...body, dataset } }),
  remove: (id: string) => api<{ deleted: boolean }>(`${base(pid)}/${encodeURIComponent(id)}`, { method: 'DELETE', query: { dataset } }),
  run: (id: string, body: { documentId: string; locale?: string; input?: string }) =>
    api<ActionRun>(`${base(pid)}/${encodeURIComponent(id)}/run`, { method: 'POST', body: { ...body, dataset, dryRun: true } }),
  /** TES-770: "Save as action": a saved action drafted from one of your assistant conversations (nothing is saved). */
  draft: (body: { conversationId: string; type?: string }) => api<ActionDraft>(`${base(pid)}/draft`, { method: 'POST', body: { ...body, dataset } }),
})
/** TES-770: a drafted action (POST …/ai/actions/draft): the fields to review, what Separe changed, and whether the chat read untrusted input. */
export interface ActionDraft {
  draft: { title: string; type: string; target: 'document' | 'field'; path: string; fields: null; prompt: string; icon: string; visibility: 'private' }
  notes: string[]; tainted: boolean; model: string | null
}

/** The actions of a type in the dataset (every path; filter by path in the caller). */
export function useActions(pid: string, dataset: string, type: string | null, enabled = true) {
  return useQuery({
    queryKey: [...actionKeys.all(pid, dataset), type ?? ''], enabled: enabled && !!type, staleTime: 15_000, retry: false,
    queryFn: () => actionsApi(pid, dataset).list({ type: type ?? undefined }),
  })
}
