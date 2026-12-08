// TES-522: the header of the full-width database: the cover image and description above the title, with "Add cover"
// and "Add description" (on hover, on keyboard focus and always on touch screens). 0.77: both belong to the type (the
// database), so every view shows the same header, as in Notion (src/views/header.ts). Without a description of its own
// the database shows the type's description from the schema, and editing it starts from that text; an empty one shows
// none. They are saved at once (viewState saveHeader); the views and their unsaved changes are not touched. People who
// cannot change shared views (no content:write on the type) see them without the buttons.
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { AlignLeft, Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useRefUrl } from '@/lib/forms'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { ViewState } from './viewState'

const CoverMenu = lazy(() => import('./DatabaseCoverMenu'))
const REVEAL = 'opacity-0 transition-opacity group-hover/dbhead:opacity-100 focus-visible:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100'
const MAX = 2000

export function DatabaseHeader({ s, title }: { s: ViewState; /** The title row (icon, name, badges). */ title: ReactNode }) {
  const p = useProject()
  const header = s.header
  const canEdit = s.canEditHeader
  const cover = useRefUrl(p.pid, p.ds, header?.cover, 'w=2000&auto=format')
  const own = header?.description
  // Until the stored header arrives nothing shows: the type's description could be the one an empty header hides.
  const description = s.headerReady ? own ?? s.typeDef.description ?? '' : ''
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const save = (patch: { cover?: string | null; description?: string | null }) => s.saveHeader(patch)
  const finish = async (text: string | null) => {
    if (text === null) { setEditing(null); return }
    const t = text.trim()
    // Unchanged text (also the schema's description left as it was) is not saved.
    if (t === description.trim()) { setEditing(null); return }
    setSaving(true)
    try { await save({ description: t }) /* empty: no description, not the type's */; setEditing(null) } catch { /* saveHeader shows the error; the text stays */ } finally { setSaving(false) }
  }
  const coverMenu = (cls?: string) => canEdit && (
    <Suspense fallback={<Button type="button" variant="ghost" size="xs" disabled className={cls}><Loader2 className="animate-spin" />Cover</Button>}>
      <CoverMenu typeDef={s.typeDef} cover={header?.cover} onPick={(id) => save({ cover: id })} className={cls} />
    </Suspense>
  )
  return (
    <div className="group/dbhead shrink-0" data-testid="database-header">
      {header?.cover && (
        <div className="relative h-[18vh] max-h-48 min-h-24 w-full overflow-hidden bg-muted" data-testid="database-cover">
          {cover && <img src={cover} alt="" className="size-full object-cover" data-testid="database-cover-image" />}
          {canEdit && <div className={cn('absolute right-3 bottom-3 rounded-lg bg-background/85 p-0.5 shadow-sm backdrop-blur', REVEAL)}>{coverMenu()}</div>}
        </div>
      )}
      <div className="px-4 pt-4 sm:px-6">
        {canEdit && s.headerReady && (!header?.cover || !own) && editing === null && (
          <div className={cn('-ml-2 mb-1 flex flex-wrap gap-1', REVEAL)} data-testid="database-header-actions">
            {!header?.cover && coverMenu('text-muted-foreground')}
            {!own && !description && <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setEditing('')} data-testid="database-add-description"><AlignLeft />Add description</Button>}
          </div>
        )}
        {title}
        {editing !== null ? (
          <div className="mt-1.5 max-w-2xl space-y-1.5" data-testid="database-description-editor">
            <Textarea autoFocus value={editing} maxLength={MAX} rows={Math.min(6, Math.max(2, editing.split('\n').length))} disabled={saving} aria-label="Database description" placeholder="What this database holds…"
              onChange={(e) => setEditing(e.target.value)} onBlur={() => void finish(editing)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void finish(editing) }
              }} data-testid="database-description-input" />
            <p className="text-xs text-muted-foreground">{saving ? 'Saving…' : 'Saved when you leave the field (⌘ Enter). Esc cancels. Empty shows no description.'}</p>
          </div>
        ) : description ? (
          canEdit ? (
            <button type="button" className="mt-1 block max-w-2xl rounded text-left text-sm whitespace-pre-line text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => setEditing(description)} aria-label={`Description: ${description}. Edit`} data-testid="database-description">{description}</button>
          ) : <p className="mt-1 max-w-2xl text-sm whitespace-pre-line text-muted-foreground" data-testid="database-description">{description}</p>
        ) : null}
      </div>
    </div>
  )
}
