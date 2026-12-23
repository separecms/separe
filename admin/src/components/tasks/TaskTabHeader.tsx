// TES-796: the list header of Tasks' per-kind tabs (Agent drafts, Requests, AI agents, Automations, Planned publishing),
// the same one Tasks › All uses: the tab's own Show filter first, the search (`q` in the URL), Display with Refresh,
// the count, Copy link, and the bulk bar while rows are selected. The tab's intro sits under it. The search runs over
// the rows the tab already loaded (a tab lists at most a few hundred open tasks).
import type { ReactNode } from 'react'
import { ListHeader, useListUrlState, type ListHeaderProps, type ListViewSpec } from '@/components/app/list-header'

const SPEC = { dims: [] } satisfies ListViewSpec

/** The tab's search, from and to the URL. */
export const useTaskTabView = () => useListUrlState(SPEC)

/** Does any of the texts contain the search (any case)? An empty search matches everything. */
export function matchesSearch(q: string, ...texts: (string | null | undefined)[]) {
  const s = q.trim().toLowerCase()
  return !s || texts.some((t) => !!t && t.toLowerCase().includes(s))
}

export function TaskTabHeader({ id, view, intro, show, count, noun, refresh, selection, placeholder }: {
  id: string
  view: ReturnType<typeof useTaskTabView>
  intro: ReactNode
  /** The tab's Show filter (Waiting / All, For me / All open / Closed). */
  show?: ReactNode
  /** Rows shown (after the search); undefined while loading. */
  count?: number
  /** The rows' noun, singular ("request"). */
  noun: string
  refresh?: ListHeaderProps['refresh']
  selection?: ListHeaderProps['selection']
  placeholder?: string
}) {
  return (
    <div className="space-y-2">
      <ListHeader id={id} view={view} leading={show} search={{ placeholder: placeholder ?? 'Search…', label: `Search ${noun}s` }} refresh={refresh} selection={selection}
        count={count === undefined ? undefined : `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`} />
      <p className="text-sm text-muted-foreground">{intro}</p>
    </div>
  )
}
