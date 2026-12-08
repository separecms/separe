// TES-736: the words of the snapshot list and page (Settings › Data › Backups): what a snapshot holds, who made it,
// what its sizes mean, and a readable title for the labels the server gives the snapshots it takes on its own.
// No imports: node's test runner loads it (test/snapshot-words.test.ts), so the shapes it reads are spelled out here
// (lib/dataops.ts Snapshot).

export interface WordsSnapshot {
  id: string; kind: string; label: string; createdAt: string
  summary: { datasets: { name: string; documents: number; drafts: number }[]; assets: number; bytes: number; totalBytes?: number; rescanned?: boolean }
  createdBy?: { kind: string; name: string } | null
  schedule?: { name: string | null } | null
  restoreOf?: { id: string; createdAt: string | null; label: string | null } | null
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/** The kinds a snapshot can be, in words, with what made it; `quiet` ones are taken by the server on its own. */
export const SNAPSHOT_KINDS: Record<string, { label: string; plural: string; hint: string; quiet: boolean }> = {
  manual: { label: 'Manual', plural: 'Manual', hint: 'Made by a person or an agent with Create snapshot', quiet: false },
  scheduled: { label: 'Scheduled', plural: 'Scheduled', hint: 'Made by a backup schedule', quiet: false },
  safety: { label: 'Safety', plural: 'Safety', hint: 'Taken by the server before a restore, an import that overwrites documents, or a promote, so it can be undone', quiet: true },
  deploy: { label: 'Copy to server', plural: 'Copies to a server', hint: 'Taken to copy the project to another Separe server', quiet: true },
  migration: { label: 'Migration', plural: 'Migrations', hint: 'Taken before a migration or a field rename changed documents', quiet: true },
}
export const kindLabel = (kind: string) => SNAPSHOT_KINDS[kind]?.label ?? kind
export const isQuietKind = (kind: string) => !!SNAPSHOT_KINDS[kind]?.quiet

/** The moment in a snapshot id (20261202T072124404Z-a6a6f9), or null: a deleted snapshot still has its time. */
export function snapshotIdTime(id: string): string | null {
  const m = /^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{0,3})Z-/.exec(id)
  if (!m) return null
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${(m[7] || '0').padEnd(3, '0')}Z`)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/** "4 documents (1 draft)": a dataset's documents; drafts are counted among them. */
export function documentWords(d: { documents: number; drafts: number }): string {
  return `${count(d.documents, 'document')}${d.drafts ? ` (${count(d.drafts, 'draft')})` : ''}`
}

/** "18 files": the asset files a snapshot references (stored once per target, shared with its other snapshots). */
export const fileWords = (n: number) => count(n, 'file')

/** One line for phones: "production 4 documents, staging 2 documents · 18 files". */
export function contentLine(s: Pick<WordsSnapshot, 'summary'>): string {
  const ds = s.summary.datasets.map((d) => `${d.name} ${count(d.documents, 'document')}`).join(', ')
  return [ds || 'No datasets', s.summary.assets ? fileWords(s.summary.assets) : ''].filter(Boolean).join(' · ')
}

/**
 * The title of a snapshot: its label as a person wrote it; the labels the server gives its own snapshots ("before
 * restore of <id>", "before import (overwrite)", "before promote a → b") in words; a name for one without a label.
 * `when` formats the restored snapshot's time.
 */
export function snapshotTitle(s: Pick<WordsSnapshot, 'kind' | 'label' | 'schedule' | 'restoreOf'>, when: (iso: string) => string): string {
  if (s.restoreOf) {
    const at = s.restoreOf.createdAt ?? snapshotIdTime(s.restoreOf.id)
    return `Before restoring the snapshot ${s.restoreOf.label ? `“${s.restoreOf.label}”` : at ? `of ${when(at)}` : s.restoreOf.id}`
  }
  const label = s.label.trim()
  if (!label) {
    if (s.kind === 'scheduled') return s.schedule?.name ?? 'Scheduled snapshot'
    return s.kind === 'manual' ? 'Snapshot' : `${kindLabel(s.kind)} snapshot`
  }
  if (!isQuietKind(s.kind)) return label
  if (label === 'before import (overwrite)') return 'Before an import that overwrote documents'
  const promote = /^before promote (.+) → (.+)$/.exec(label)
  if (promote) return `Before promoting ${promote[1]} to ${promote[2]}`
  return label.charAt(0).toUpperCase() + label.slice(1)
}

/** "Jan Horecny", "CI (API token)", "Weekly snapshot (schedule)", "The server": who made it, or null when nothing recorded it. */
export function creatorWords(c: WordsSnapshot['createdBy']): string | null {
  if (!c) return null
  if (c.kind === 'token') return `${c.name} (API token)`
  if (c.kind === 'schedule') return `${c.name} (schedule)`
  if (c.kind === 'system') return 'The server'
  return c.name
}

/** The size a person reads first: the full size when it is known, else what it added (older snapshots). */
export function sizeWords(s: Pick<WordsSnapshot, 'summary'>, bytes: (n: number) => string): { full: string | null; added: string | null } {
  const { totalBytes, bytes: added, rescanned } = s.summary
  return { full: typeof totalBytes === 'number' ? bytes(totalBytes) : null, added: rescanned ? null : bytes(added) }
}

/** What the two sizes mean, for a header, a tooltip and the page. */
export const SIZE_HELP = {
  full: 'What a restore brings back: its documents and every file it uses.',
  added: 'What this snapshot stored on its target. Files are stored once per target and shared by its snapshots, so a new snapshot usually adds only its documents.',
}
/** Both, for a tooltip. */
export const SIZE_TOOLTIP = `Full size: ${SIZE_HELP.full} Added: ${SIZE_HELP.added}`
