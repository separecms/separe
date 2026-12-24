// TES-770: the person's own conversations of the assistant here: search (words in a title or a message), open, rename,
// delete. The side panel's list.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, History, Loader2, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { assistantApi, assistantKeys, scopeId, totalsLabel, type AssistantScope, type Conversation } from '@/lib/assistant'
import { EmptyState, Kbd, NoMatches } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { SearchField } from '@/components/app/SearchField'
import { ErrorState } from '@/components/app/StateScreen'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useDebounced } from '@/lib/hooks'
import { fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'

export function ConversationList({ scope, current, onPick, onNew }: { scope: AssistantScope; current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const sid = scopeId(scope)
  const qc = useQueryClient()
  const aapi = assistantApi(scope)
  const [q, setQ] = useState('')
  const term = useDebounced(q.trim())
  const search = useRef<HTMLInputElement>(null)
  const list = useQuery({ queryKey: [...assistantKeys.list(sid), term], queryFn: () => aapi.conversations(term), staleTime: 15_000, placeholderData: (prev) => prev })
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  // `/` or ⌘F / Ctrl+F focuses the search while the list is open.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if ((e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f')) { e.preventDefault(); search.current?.focus(); search.current?.select() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const remove = async (c: Conversation) => {
    if (!(await confirmDialog({ title: 'Delete this conversation?', description: `“${c.title}” and its messages are deleted, with the files sent in it. Changes you applied stay in the drafts.`, confirmLabel: 'Delete', destructive: true }))) return
    try {
      await aapi.remove(c.id)
      if (c.id === current) onNew()
      qc.invalidateQueries({ queryKey: assistantKeys.list(sid) })
    } catch (e) { toastError(e) }
  }
  const rename = async () => {
    if (!editing?.title.trim()) { setEditing(null); return }
    try { await aapi.rename(editing.id, editing.title.trim()); qc.invalidateQueries({ queryKey: assistantKeys.list(sid) }); qc.invalidateQueries({ queryKey: assistantKeys.one(sid, editing.id) }) }
    catch (e) { toastError(e) }
    setEditing(null)
  }
  const rows = list.data?.conversations ?? []
  const searching = !!term
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b p-2">
        <SearchField ref={search} autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search conversations" aria-label="Search your conversations" maxLength={200} inputClassName="h-8 pr-14 text-sm" data-testid="assistant-search"
          onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ('') } }}>
          {list.isFetching && searching ? <Loader2 className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Searching" />
            : !q && <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">/</Kbd>}
        </SearchField>
      </div>
      {list.isLoading ? <div className="space-y-2 p-3" aria-label="Loading conversations">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        : list.error ? <div className="p-3"><ErrorState size="compact" title="Could not load conversations" error={list.error} onRetry={() => list.refetch()} /></div>
        : !rows.length && searching ? (
          <div className="flex flex-1 items-center justify-center p-2" data-testid="assistant-search-empty">
            <NoMatches query={term} size="compact" onClear={() => { setQ(''); search.current?.focus() }}>The search looks at the titles and messages of your own conversations here.</NoMatches>
          </div>
        ) : !rows.length ? (
          <EmptyState icon={History} size="compact" title="No conversations yet" className="flex-1 p-2" data-testid="assistant-list-empty"
            action={<Button size="xs" variant="outline" onClick={onNew}><MessageSquarePlus />New conversation</Button>}>
            Your conversations are private to you and kept while you use them.
          </EmptyState>
        ) : (
          <ul className="min-h-0 flex-1 divide-y overflow-y-auto" data-testid="assistant-conversations" aria-busy={list.isFetching}>
            {rows.map((c) => (
              <li key={c.id} className={cn('group flex items-center gap-1 px-2 py-1.5', c.id === current && 'bg-muted/60')}>
                {editing?.id === c.id ? (
                  <form className="flex flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename() }}>
                    <Input autoFocus value={editing.title} maxLength={200} aria-label="Conversation title" className="h-8 text-sm" onChange={(e) => setEditing({ id: c.id, title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null) } }} />
                    <Button type="submit" size="icon-sm" variant="ghost" aria-label="Save title"><Check /></Button>
                  </form>
                ) : (
                  <>
                    <button type="button" onClick={() => onPick(c.id)} className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-current={c.id === current || undefined} data-testid="assistant-conversation">
                      <span className="block truncate text-sm">{c.title}</span>
                      <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span>{fullDate(c.updatedAt)}</span>
                        {scope.kind === 'project' && c.dataset !== scope.ds && <Badge variant="outline" className="h-4 px-1 text-[10px]">{c.dataset}</Badge>}
                        <span className="ml-auto tabular-nums">{totalsLabel(c)}</span>
                      </span>
                    </button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Rename “${c.title}”`} className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setEditing({ id: c.id, title: c.title })}><Pencil /></Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Delete “${c.title}”`} className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => void remove(c)}><Trash2 /></Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}
