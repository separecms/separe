// TES-699: what a held tool call would do, for the person who decides it (Tasks › Requests, list_tasks). Universal: the
// tool's own title, what it does, how strong it is and its arguments as labelled values come from the tool registry, so
// every tool has a preview without code of its own; a tool adds what only it knows with `explain` (src/mcp/registry.ts).
// Computed when the task is read, never stored: it follows the tool and the target as they are now.
import type { App } from '../server/context.ts'
import type { ApprovalRequest } from './credentials.ts'
import { approvalTool } from '../mcp/server.ts'
import type { ToolExplain } from '../mcp/registry.ts'

export interface CallPreview extends ToolExplain {
  /** The tool's title ("Enable or disable automation"). */
  title: string
  /** What the tool does: the first sentence of its description. */
  about: string
  /** read: changes nothing; change: writes; destructive: deletes, overwrites or switches something on or off. */
  effect: 'read' | 'change' | 'destructive'
  /** It can reach outside Separe (email, HTTP, an AI provider). */
  external: boolean
  /** The arguments as labelled values, in the order of the tool's input schema. */
  facts: { name: string; label: string; value: string }[]
}

/** Arguments that say nothing to an approver: the project is the page they are on, confirm is the agent's own tick. */
const SKIP = new Set(['project', 'confirm'])
const MAX_VALUE = 200

/** "ifVersion" → "If version", "project_ids" → "Project ids". */
export function argLabel(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function argValue(v: unknown): string {
  const cut = (s: string) => (s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE - 1)}…` : s)
  if (v === true) return 'Yes'
  if (v === false) return 'No'
  if (v === null) return 'None'
  if (typeof v === 'string') return cut(v)
  if (typeof v === 'number') return String(v)
  if (Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')) return cut(v.join(', ') || 'None')
  return cut(JSON.stringify(v))
}

/**
 * TES-791: an id an approver knows by its name: "Organization: Demo organization", not "Organization id: org_default".
 * Only the organization the request belongs to (where it waits, or the organization of its project) and that
 * organization's projects are named, so a preview never reveals the name of something outside it. The raw arguments
 * keep the id.
 */
function knownNames(app: App, r: ApprovalRequest): (key: string, v: unknown) => CallPreview['facts'][number] | null {
  const orgId = r.organizationId ?? (r.projectId ? app.admin.project(r.projectId)?.organizationId ?? null : null)
  return (key, v) => {
    if (typeof v !== 'string' || !orgId) return null
    if (key === 'organizationId' || key === 'organization') {
      const o = v === orgId ? app.identity.orgs.get(v) : undefined
      return o ? { name: key, label: 'Organization', value: argValue(o.name) } : null
    }
    if (key === 'projectId') {
      const p = app.admin.project(v)
      return p && p.organizationId === orgId ? { name: key, label: 'Project', value: argValue(p.name) } : null
    }
    return null
  }
}

/** The first sentence of a tool description, without the instructions to the agent that follow it. */
function firstSentence(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  const end = one.search(/[.!?](\s|$)/)
  const s = end < 0 ? one : one.slice(0, end + 1)
  return s.length > 240 ? `${s.slice(0, 239)}…` : s
}

/**
 * The preview of a held call. `args` are the arguments the caller may see (already redacted); null when the caller
 * may not read what the call changes: the preview then says what the tool is, never what it was called with.
 */
export function callPreview(app: App, r: ApprovalRequest, args: Record<string, unknown> | null): CallPreview | null {
  let found: ReturnType<typeof approvalTool>
  try { found = approvalTool(app, r) } catch { return null }
  if (!found) return null
  const t = found.tool
  const ann = t.annotations
  const base: CallPreview = {
    title: t.title ?? t.name, about: firstSentence(t.description),
    effect: ann.readOnlyHint ? 'read' : ann.destructiveHint ? 'destructive' : 'change', external: !!ann.openWorldHint, facts: [],
  }
  if (!args) return base
  const props = Object.keys(((t.inputSchema as { properties?: Record<string, unknown> }).properties) ?? {})
  const names = [...props.filter((k) => k in args), ...Object.keys(args).filter((k) => !props.includes(k))]
  const named = knownNames(app, r)
  base.facts = names.filter((k) => !SKIP.has(k) && args[k] !== undefined).map((k) => named(k, args[k]) ?? { name: k, label: argLabel(k), value: argValue(args[k]) })
  if ('explain' in t && t.explain) {
    try {
      const e = t.explain(r.args)
      if (e) Object.assign(base, { ...(e.headline ? { headline: e.headline } : {}), ...(e.subject ? { subject: e.subject } : {}), ...(e.points?.length ? { points: e.points.slice(0, 20) } : {}) })
    } catch { /* a preview never breaks the queue */ }
  }
  return base
}
