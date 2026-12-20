// TES-804: the OAuth consent screen's choices as plain data (screens/oauth/Consent.tsx). Pure (no imports), so
// test/consent-presets.test.ts runs it under node.
//   - Presets: what an app may do, in plain words (Read only; Drafts, reviewed by a person; Drafts and publishing),
//     and Custom for every other set of scopes. A preset ticks the scopes it names that the client asked for; the role
//     still filters what is granted (`available`), exactly as the checkboxes did.
//   - The answer: the body of POST /v1/oauth/requests/:id/approve, built the same way the screen always built it.
//   - The summary of the collapsed "Where" row: the projects and datasets in one line.
//   - TES-805: the preset last chosen for an app, preselected the next time it asks (never sent without Allow).
//   - TES-899: an app connected before (a step-up or a reconnect): its connection's reach and datasets, preselected.

export type PresetId = 'read' | 'drafts' | 'publish' | 'custom'

export interface ConsentPreset {
  id: Exclude<PresetId, 'custom'>
  title: string
  hint: string
  /** Every scope the preset ticks (only the ones the client asked for are ticked). */
  scopes: readonly string[]
  /** The scope that sets this preset apart: offered only when the client asked for it, usable only when the role has it. */
  key: string | null
  recommended?: boolean
  /** Said once, quietly, on the preset that changes what is live. */
  risk?: string
}

export const CONSENT_PRESETS: readonly ConsentPreset[] = [
  { id: 'read', title: 'Read only', hint: 'Reads content, drafts and the schema. Changes nothing.', scopes: ['content:read'], key: null },
  { id: 'drafts', title: 'Drafts, reviewed by a person', recommended: true, hint: 'Also writes drafts and uploads images and files. A person reviews and publishes them.',
    scopes: ['content:read', 'content:write', 'assets:write'], key: 'content:write' },
  { id: 'publish', title: 'Drafts and publishing', hint: 'Also publishes, unpublishes and deletes documents.',
    scopes: ['content:read', 'content:write', 'assets:write', 'content:publish'], key: 'content:publish', risk: 'Makes changes live' },
]

/** The presets this request offers: each one whose distinguishing scope the client asked for (Read only always). */
export const offeredPresets = (requested: readonly string[]) => CONSENT_PRESETS.filter((p) => !p.key || requested.includes(p.key))

/** Whether the person's role in the chosen projects can grant the preset. */
export const presetUsable = (p: ConsentPreset, available: ReadonlySet<string>) => !p.key || available.has(p.key)

/** Preset → the scopes it ticks: the ones it names that the client asked for (content:read is granted anyway). */
export const presetScopes = (p: ConsentPreset, requested: readonly string[]) => p.scopes.filter((s) => requested.includes(s))

/** What a set of ticked scopes grants: the ones the role allows, with content:read, sorted (for comparing). */
const grantedSet = (scopes: readonly string[], available: ReadonlySet<string>) => [...new Set(['content:read', ...scopes.filter((s) => available.has(s))])].sort()
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** Scopes → preset: the first usable preset that grants exactly the same, else Custom. */
export function presetOf(checked: readonly string[], requested: readonly string[], available: ReadonlySet<string>): PresetId {
  const granted = grantedSet(checked, available)
  for (const p of offeredPresets(requested)) {
    if (presetUsable(p, available) && same(grantedSet(presetScopes(p, requested), available), granted)) return p.id
  }
  return 'custom'
}

/** Custom is worth offering only when the client asked for more than reading. */
export const offersCustom = (requested: readonly string[]) => requested.some((s) => s !== 'content:read')

// ------------------------------------------------------------------------------------------------ the last choice

/** How many apps keep their last preset (the oldest goes first). */
export const REMEMBERED_PRESETS_MAX = 20

const asMap = (stored: unknown) => new Map(stored && typeof stored === 'object' && !Array.isArray(stored)
  ? Object.entries(stored as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string') : [])

/**
 * TES-805: the preset this app was given last time (stored by client id in this browser), when the request still offers
 * it and the role can grant it. Only a preselection: the screen sends nothing until the person presses Allow, and
 * choosing it gives exactly what clicking the preset gives.
 */
export function rememberedPreset(stored: unknown, clientId: string, requested: readonly string[], available: ReadonlySet<string>): ConsentPreset | null {
  const id = asMap(stored).get(clientId)
  const p = offeredPresets(requested).find((x) => x.id === id)
  return p && presetUsable(p, available) ? p : null
}

/** The stored choices after Allow with `chosen` (Custom forgets the app's entry); the newest last, at most 20. */
export function rememberPreset(stored: unknown, clientId: string, chosen: PresetId): Record<string, string> {
  const map = asMap(stored)
  map.delete(clientId)
  if (chosen !== 'custom') map.set(clientId, chosen)
  return Object.fromEntries([...map].slice(-REMEMBERED_PRESETS_MAX))
}

// ------------------------------------------------------------------------------------------------ the answer

export interface ScopedProject { id: string; datasets: readonly unknown[] }
export interface DatasetChoice { datasets: string[] | null; projectDatasets?: Record<string, string[]> | null }

/**
 * The datasets part of the answer. Not limited: every dataset the role can use (`datasets: null`). Limited: one
 * project sends its list as `datasets`; several send `projectDatasets` for the projects that are really narrowed.
 */
export function datasetChoice(limit: boolean, scoped: readonly ScopedProject[], chosen: Record<string, string[]>, singleId?: string): DatasetChoice {
  if (!limit) return { datasets: null }
  const narrowed = scoped.filter((p) => (chosen[p.id] ?? []).length < p.datasets.length)
  if (singleId) return { datasets: narrowed.length ? chosen[singleId] : null }
  return { datasets: null, projectDatasets: narrowed.length ? Object.fromEntries(narrowed.map((p) => [p.id, chosen[p.id]])) : null }
}

/**
 * The body of POST /v1/oauth/requests/:id/approve: where (one project, or the organizations), the ticked permissions
 * the role allows, the datasets, and "Ask me before admin changes" only when admin is granted.
 */
export function approveBody<T extends { projectId: string } | { organizations: unknown }>(target: T, checked: readonly string[], available: ReadonlySet<string>, datasets: DatasetChoice, askAdmin: boolean) {
  const granted = checked.filter((x) => available.has(x))
  return { ...target, permissions: granted, ...datasets, requireApproval: granted.includes('admin') ? askAdmin : undefined }
}

// ------------------------------------------------------------------------------------------------ the summary

export interface SummaryOrg { id: string; name: string }
export interface SummaryProject { id: string; name: string; organizationId: string | null; archived?: boolean }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "All my projects", "Blog and Shop", "Acme: all projects; Beta: 2 projects". */
export function reachSummary(reach: { all: boolean; orgs: Record<string, string[] | null> }, organizations: readonly SummaryOrg[], projects: readonly SummaryProject[], instanceAdmin = false): string {
  if (reach.all) return instanceAdmin ? 'All projects on this server' : 'All my projects'
  const parts = Object.entries(reach.orgs).map(([oid, list]) => {
    const org = organizations.find((o) => o.id === oid)
    const mine = projects.filter((p) => p.organizationId === oid && !p.archived)
    const names = list === null ? null : mine.filter((p) => list.includes(p.id)).map((p) => p.name)
    return { org: org?.name ?? oid, names }
  })
  if (!parts.length) return 'No projects chosen yet'
  const words = (names: string[]) => (names.length <= 2 ? names.join(' and ') : plural(names.length, 'project'))
  if (organizations.length <= 1) {
    const [p] = parts
    return p.names === null ? 'All projects' : p.names.length ? words(p.names) : 'No projects chosen yet'
  }
  return parts.map((p) => `${p.org}: ${p.names === null ? 'all projects' : p.names.length ? words(p.names) : 'none yet'}`).join('; ')
}

/** "Every dataset my role can use", "production", "Chosen datasets per project". */
export function datasetSummary(limit: boolean, chosen: Record<string, string[]>, singleId?: string): string {
  if (!limit) return 'Every dataset my role can use'
  if (singleId) return (chosen[singleId] ?? []).join(', ') || 'No dataset chosen yet'
  return 'Chosen datasets per project'
}

// ------------------------------------------------------------------------------------------------ an existing connection

/** TES-899: the connection a person already gave this app (GET /v1/oauth/requests/:id `existing`). */
export interface ExistingReach { all: boolean; organizations: readonly { id: string; projects: readonly string[] | null }[] }
export interface ReachOrg { id: string; personalAgentAccess: boolean }
export interface ReachProjectRef { id: string; organizationId: string | null }

/**
 * TES-899: the existing connection's reach as the screen's reach, within what the request can grant now: organizations
 * that turned off personal agent access and projects the person left are left out. Never wider: when nothing of it is
 * left, no organization is chosen (the person picks; Allow waits), never "All my projects".
 */
export function reachOfExisting(existing: ExistingReach, organizations: readonly ReachOrg[], projects: readonly ReachProjectRef[]): { all: boolean; orgs: Record<string, string[] | null> } {
  if (existing.all) return { all: true, orgs: {} }
  const orgs: Record<string, string[] | null> = {}
  for (const o of existing.organizations) {
    if (!organizations.some((x) => x.id === o.id && x.personalAgentAccess)) continue
    orgs[o.id] = o.projects === null ? null : o.projects.filter((pid) => projects.some((p) => p.id === pid && p.organizationId === o.id))
  }
  return { all: false, orgs }
}

/**
 * TES-899: the existing connection's datasets as the screen's choice: limited when it was limited; each project gets its
 * own list, else the list for every project, else all of its datasets (only names the project still has).
 */
export function datasetsOfExisting(existing: { datasets: readonly string[] | null; projectDatasets: Readonly<Record<string, readonly string[]>> | null },
  projects: readonly { id: string; datasets: readonly { name: string }[] }[]): { limit: boolean; chosen: Record<string, string[]> } {
  const limit = !!existing.datasets?.length || !!(existing.projectDatasets && Object.keys(existing.projectDatasets).length)
  const chosen = Object.fromEntries(projects.map((p) => {
    const names = p.datasets.map((d) => d.name)
    const list = existing.projectDatasets?.[p.id] ?? existing.datasets ?? names
    return [p.id, names.filter((n) => list.includes(n))]
  }))
  return { limit, chosen }
}
