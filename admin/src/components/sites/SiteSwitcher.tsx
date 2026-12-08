// WS-C: top-bar site switcher. Filters the desk to one site's documents (or all sites) and picks preview targets.
import { useNavigate } from 'react-router'
import { Check, ChevronsUpDown, Globe } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export function SiteSwitcher() {
  const p = useProject()
  const navigate = useNavigate()
  if (!p.sites.length) return null
  const current = p.sites.find((s) => s.id === p.site)
  return (
    <>
      <span className="hidden text-muted-foreground/40 sm:inline">/</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="gap-1.5 px-2 font-medium" aria-label={`Site: ${current?.name ?? 'All sites'}`}>
            <Globe className="hidden size-3.5 opacity-60 sm:block" />
            <span className="max-w-24 truncate sm:max-w-32">{current?.name ?? 'All sites'}</span>
            <ChevronsUpDown className="size-3.5 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Sites</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => p.setSite(null)}>
            <span className="flex-1">All sites</span>{!p.site && <Check />}
          </DropdownMenuItem>
          {p.sites.map((s) => (
            <DropdownMenuItem key={s.id} onSelect={() => p.setSite(s.id)}>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{s.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{s.url.replace(/^https?:\/\//, '')}{s.i18n?.languages?.length ? ` · ${s.i18n.languages.join(', ')}` : ''}</span>
              </span>
              {p.site === s.id && <Check />}
            </DropdownMenuItem>
          ))}
          {p.can('admin') && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate(p.to('settings', 'websites'))}>Manage sites</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
