// WS-O: helper for management tools that map onto one HTTP route (run in-process as the agent, see ../dispatch.ts).
import type { Tool, ToolHints, ToolContext } from '../registry.ts'
import { ANN, toolHelpers } from '../registry.ts'
import { callApi, type ApiCall } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'

interface ApiToolDef {
  name: string
  title: string
  group: string
  /** TES-713: the one toolset that lists the tool (Tool.toolset). */
  toolset: Tool['toolset']
  perm: string
  ann: keyof typeof ANN | ToolHints
  confirm?: boolean
  /** TES-893: write routes the call below does not show (Tool.covers). */
  covers?: string[]
  /** Arguments shown only as their length and a hash in logs, activity and held-call cards (secrets, prompts). */
  sensitiveArgs?: string[]
  /** 0.54: the module the tool belongs to (hidden while it is off). */
  module?: Tool['module']
  description: string
  props?: Record<string, unknown>
  required?: string[]
  /** The policy group of one call, when it depends on the arguments (Tool.policyFor). */
  policyFor?: Tool['policyFor']
  /** Whether one call needs confirm: true, when it depends on the arguments (Tool.confirmFor). */
  confirmFor?: Tool['confirmFor']
  /** TES-551: runtime facts for the autonomy floor (src/ai/autonomy.ts). */
  egress?: boolean
  untrustedOutput?: boolean | 'documents'
  /** TES-699: one call in a person's words, for the approver (Tool.explain). */
  explain?: Tool['explain']
  /** The HTTP call for the arguments; `pid` is the project id. */
  call: (a: any, pid: string) => ApiCall
  /** Shape the HTTP response for the agent (drop noise, hide secrets). */
  out?: (r: any, a: any) => unknown
}

/** Does the request carry the dry run, go to a route that is one (…/dry-run), or change nothing anyway? */
const saysDryRun = (c: ApiCall) => c.method === 'GET' || c.path.endsWith('/dry-run') || [c.body, c.query].some((x) => { const v = (x as { dryRun?: unknown } | null | undefined)?.dryRun; return v === true || v === 'true' || v === '1' || v === 1 })

export function apiTool(tc: ToolContext, d: ApiToolDef): Tool {
  const ann = typeof d.ann === 'string' ? ANN[d.ann] : d.ann
  return {
    name: d.name, title: d.title, group: d.group, toolset: d.toolset, perm: d.perm, confirm: d.confirm, description: d.description, ...(d.sensitiveArgs ? { sensitiveArgs: d.sensitiveArgs } : {}), ...(d.covers ? { covers: d.covers } : {}), ...(d.module ? { module: d.module } : {}), ...(d.policyFor ? { policyFor: d.policyFor } : {}), ...(d.confirmFor ? { confirmFor: d.confirmFor } : {}), ...(d.egress ? { egress: true } : {}), ...(d.untrustedOutput ? { untrustedOutput: d.untrustedOutput } : {}), ...(d.explain ? { explain: d.explain } : {}),
    annotations: { title: d.title, ...ann },
    inputSchema: toolHelpers.obj(d.props ?? {}, d.required ?? []),
    run: async (a) => {
      const call = d.call(a, tc.project.id)
      // A call that says dryRun skipped the confirmation and the approval (src/mcp/server.ts), so it must reach the route as one.
      if (a.dryRun === true && !saysDryRun(call)) throw new SepareError(400, 'dry_run_unsupported', `${d.name} has no dry run for these arguments`, { hint: `Call ${d.name} without dryRun` })
      const r = await callApi(tc.app, tc.access.principal, call)
      return d.out ? d.out(r, a) : r
    },
  }
}

export const enc = encodeURIComponent
export const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra })
export const bool = (description: string) => ({ type: 'boolean', description })
export const int = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'integer', description, ...extra })
export const strs = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'array', items: { type: 'string', ...extra }, description })
export const objectArg = (description: string) => ({ type: 'object', description })
export const PERMISSION_ENUM = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin', 'content:create', 'analytics:read', 'firewall:write', 'automations:read', 'automations:write', 'automations:run', 'email:read', 'email:manage', 'dictionary:register', 'activity:read', 'files:manage', 'ai:use', 'discussions:read', 'discussions:write', 'preview:share', 'content:private-fields', 'mcp:manage']
export const policyArg = {
  type: 'object', description: 'Agent policy: { requireApproval: [tool names, group names, or "writes" for every change] }: those calls wait for a person in the Inbox. Groups: see get_project_context or GET /v1/agent/tool-groups. A policy you set always keeps your own approvals. What the token may do at all is its role.',
  properties: {
    requireApproval: { type: 'array', items: { type: 'string' } },
  },
}

/**
 * TES-364: the paging arguments of a list tool (the HTTP paging contract): the answer is always one page with `page`,
 * `pageSize`, `total`, `pages`, `sort` and `order` (TES-517: no unpaged answer, no `limit` / `offset` / `cursor`).
 */
export const pagingProps = (sorts: readonly string[], defaultSize = 50, maxSize = 500) => ({
  page: int('Page to return, from 1 (default 1). The answer has page, pageSize, total and pages', { minimum: 1 }),
  pageSize: int(`Rows per page (default ${defaultSize}, max ${maxSize})`, { minimum: 1, maximum: maxSize }),
  sort: str(`Sort by (default ${sorts[0]})`, { enum: [...sorts] }),
  order: str('asc or desc', { enum: ['asc', 'desc'] }),
})
/**
 * TES-715: page and pageSize of a tool whose route answers every row up to its own cap: the arguments, and one page
 * of the rows with `page`, `pageSize`, `total` and `pages` (the paging contract of every list).
 */
export const pageProps = (rows: string, defaultSize = 50, maxSize = 500) => ({
  page: int('From 1', { minimum: 1 }),
  pageSize: int(`${rows} per page (default ${defaultSize})`, { minimum: 1, maximum: maxSize }),
})
export function pageOf<T>(rows: T[], a: { page?: unknown; pageSize?: unknown }, defaultSize = 50, maxSize = 500) {
  const pageSize = Math.min(Math.max(Math.trunc(Number(a.pageSize)) || defaultSize, 1), maxSize)
  const page = Math.max(Math.trunc(Number(a.page)) || 1, 1)
  return { items: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / pageSize)) }
}
/** The paging arguments of a tool call, as HTTP query parameters. */
export const pagingQuery = (a: { page?: number; pageSize?: number; sort?: string; order?: string }) => ({ page: a.page, pageSize: a.pageSize, sort: a.sort, order: a.order })
