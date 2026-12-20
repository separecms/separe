// TES-881: "Search or jump to…" in the top bar, the same at every level (a project, an organization, Server admin):
// the search box from 1440 px, an icon with the shortcut in its tooltip below (TES-779: so the breadcrumb has the room).
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { paletteStore } from '@/components/app/CommandPalette'
import { ShortcutKeys, ariaKeys } from '@/components/app/ShortcutKeys'

export function TopbarSearch() {
  return (
    <>
      <Button variant="outline" size="sm" className="hidden w-64 shrink-0 justify-start gap-2 text-muted-foreground min-[1440px]:inline-flex" aria-keyshortcuts={ariaKeys('palette')} onClick={() => paletteStore.set(true)} data-tour="search">
        <Search className="size-3.5" /><span className="flex-1 text-left font-normal">Search or jump to…</span><ShortcutKeys id="palette" />
      </Button>
      <Tooltip><TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="min-[1440px]:hidden" aria-label="Search or jump to…" aria-keyshortcuts={ariaKeys('palette')} onClick={() => paletteStore.set(true)} data-testid="topbar-search" data-tour="search"><Search /></Button>
      </TooltipTrigger><TooltipContent>Search or jump to… <ShortcutKeys id="palette" /></TooltipContent></Tooltip>
    </>
  )
}
