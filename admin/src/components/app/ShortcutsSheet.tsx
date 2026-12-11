// TES-786: the `?` sheet: every keyboard shortcut of the registry (lib/shortcuts.ts), grouped by area, with a search.
// Opened with `?`, from the palette (Keyboard shortcuts) and from Help. A lazy chunk (CommandPalette.tsx mounts it).
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Keyboard, Search } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SHORTCUTS, SHORTCUT_AREAS, shortcutsIn, type ShortcutId } from '@/lib/shortcuts'
import { useOptionalProject } from '@/lib/project'
import { SearchField } from './SearchField'
import { ShortcutKeys } from './ShortcutKeys'
import { modKey } from './common'
import { shortcutsSheetStore } from './CommandPalette'

const matches = (id: ShortcutId, q: string) => {
  const s = SHORTCUTS[id]
  const hay = `${s.label} ${s.where} ${s.area} ${s.keys.join(' ')}`.toLowerCase()
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))
}

export default function ShortcutsSheet() {
  const open = shortcutsSheetStore.use()
  const p = useOptionalProject()
  const [q, setQ] = useState('')
  const areas = useMemo(() => SHORTCUT_AREAS.map((area) => ({ area, ids: shortcutsIn(area).filter((id) => (area !== 'Go to' || p) && matches(id, q)) })).filter((g) => g.ids.length), [q, p])
  const help = `${p ? p.to('help') : '/help'}/guides/studio#keyboard-shortcuts`
  return (
    <Dialog open={open} onOpenChange={(o) => { shortcutsSheetStore.set(o); if (!o) setQ('') }}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-3 p-0 sm:max-w-2xl" data-testid="shortcuts-sheet">
        <DialogHeader className="px-4 pt-4 sm:px-5 sm:pt-5">
          <DialogTitle className="flex items-center gap-2"><Keyboard className="size-4 text-muted-foreground" aria-hidden />Keyboard shortcuts</DialogTitle>
          <DialogDescription>{modKey === '⌘' ? '⌘ is Ctrl on Windows and Linux.' : 'Ctrl is ⌘ on a Mac.'} Single keys work in lists, away from text fields and the editor's form.</DialogDescription>
        </DialogHeader>
        <div className="px-4 sm:px-5">
          <SearchField value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search shortcuts…" aria-label="Search shortcuts" autoFocus inputClassName="h-9" data-testid="shortcuts-search" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-5 sm:pb-5">
          {areas.length === 0 ? (
            <div className="flex flex-col items-center gap-1 py-10 text-center" role="status">
              <Search className="mb-1 size-5 text-muted-foreground" aria-hidden />
              <p className="text-sm font-medium">No shortcut matches “{q.trim()}”</p>
              <p className="text-xs text-muted-foreground">Try a key (“J”) or what it does (“publish”).</p>
            </div>
          ) : areas.map(({ area, ids }) => (
            <section key={area} className="mt-3 first:mt-0" aria-labelledby={`sc-${area}`}>
              <h3 id={`sc-${area}`} className="mb-1 text-xs font-medium text-muted-foreground">{area}</h3>
              <ul className="divide-y rounded-lg border" data-testid="shortcuts-area" data-area={area}>
                {ids.map((id) => (
                  <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid="shortcut-row" data-id={id}>
                    <span className="min-w-0 flex-1 basis-40">
                      <span className="block text-sm">{SHORTCUTS[id].label}</span>
                      <span className="block text-xs text-muted-foreground">{SHORTCUTS[id].where}</span>
                    </span>
                    <ShortcutKeys id={id} all className="flex-wrap justify-end" />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="mt-4 text-xs text-muted-foreground">
            The same list is in the <Link to={help} className="underline underline-offset-2" onClick={() => shortcutsSheetStore.set(false)}>Studio guide</Link>.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
