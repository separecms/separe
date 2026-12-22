// TES-482 (N3): mentions of people in page text (server: src/workspace/mentions.ts, src/server/routes/mentions.ts).
// The "@" menu lists the people who may read the open document (mentionablePeople: editors only); a mention chip
// names a person as the reader may see them (usePersonNames: project members and organization administrators), "Former member" when the
// id is no member any more.
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useProject } from './project'

export interface MentionablePerson { id: string; name: string; email?: string; avatar?: string }

const enc = encodeURIComponent
/** What a person mention whose account is gone, or who left the project, is called (as on the server). */
export const FORMER_MEMBER = 'Former member'

export const mentionKeys = {
  people: (pid: string, ds: string, documentId: string) => ['mention-people', pid, ds, documentId] as const,
}

/** The people who may be mentioned in a document (403 for people who cannot edit it). `type`: for a document not saved yet. */
export const mentionablePeople = (pid: string, ds: string, documentId: string, type?: string) =>
  api<{ people: MentionablePerson[] }>(`/p/${enc(pid)}/v1/mentions/${enc(ds)}/people`, { query: { documentId, ...(type ? { type } : {}) } }).then((r) => r.people)

/** Does a person match the words typed after "@" (each word in the name or the email)? */
export function personMatches(p: MentionablePerson, keyword: string): boolean {
  const words = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = `${p.name} ${p.email ?? ''}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}


/** A person's label as the server gives it (src/content/people.ts): never an email. */
export interface PersonLabel { name: string; avatar?: string; former?: true }

/** The user ids of the person mentions in rich text, sorted (the key of the names request). */
export function personIds(blocks: unknown): string[] {
  const ids = new Set<string>()
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || typeof b !== 'object' || (b as { _type?: unknown })._type !== 'block') continue
    for (const c of (b as { children?: unknown[] }).children ?? []) {
      const m = c as { _type?: unknown; _ref?: unknown; user?: unknown }
      if (m && m._type === 'mention' && m._ref === undefined && typeof m.user === 'string' && m.user) ids.add(m.user)
    }
  }
  return [...ids].sort()
}

/**
 * The names of the people mentioned in a document's text, as this reader may see them (GET …/mentions/:dataset/names:
 * project members and organization administrators by name, anyone else "Former member"). One request per text.
 */
export function usePersonNames(ids: string[]) {
  const p = useProject()
  const key = ids.join(',')
  const q = useQuery({
    queryKey: ['mention-names', p.pid, p.ds, key], enabled: ids.length > 0, staleTime: 60_000, retry: false,
    queryFn: () => api<{ people: Record<string, PersonLabel> }>(`/p/${enc(p.pid)}/v1/mentions/${enc(p.ds)}/names`, { query: { ids: key } }).then((r) => r.people),
  })
  return { names: q.data ?? {}, settled: !ids.length || !q.isLoading }
}
