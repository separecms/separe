// Schema builder: a searchable icon picker (the Content Structure's curated lucide icons, kebab-case names).
import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { STRUCTURE_ICON_NAMES, structureIcon } from '@/components/structure/icons'
import { cn } from '@/lib/utils'
import { EmptyState } from '@/components/app/common'

export function IconPicker({ value, onChange, id }: { value?: string; onChange: (icon: string) => void; id?: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const names = useMemo(() => { const s = q.trim().toLowerCase().replace(/\s+/g, '-'); return s ? STRUCTURE_ICON_NAMES.filter((n) => n.includes(s)) : STRUCTURE_ICON_NAMES }, [q])
  const Icon = structureIcon(value)
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" className="h-9 justify-start gap-2 font-normal" aria-label={`Icon: ${value ?? 'none'}. Change`}>
          <Icon className="size-4" aria-hidden /><span className="truncate font-mono text-xs text-muted-foreground">{value ?? 'file-text'}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(22rem,calc(100vw-2rem))] p-0" align="start">
        <div className="relative border-b p-2">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search icons" aria-label="Search icons" className="h-8 pl-8" />
        </div>
        <div role="group" aria-label="Icons" className="grid max-h-64 grid-cols-8 gap-1 overflow-y-auto p-2" data-testid="icon-grid">
          {names.map((n) => {
            const I = structureIcon(n)
            return (
              <button key={n} type="button" title={n} aria-label={n} aria-pressed={n === value} onClick={() => { onChange(n); setOpen(false) }}
                className={cn('flex aspect-square items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
                  n === value && 'bg-accent text-accent-foreground')}>
                <I className="size-4" aria-hidden />
              </button>
            )
          })}
          {names.length === 0 && <EmptyState size="compact" className="col-span-8 py-6" title="No icon matches" />}
        </div>
      </PopoverContent>
    </Popover>
  )
}
