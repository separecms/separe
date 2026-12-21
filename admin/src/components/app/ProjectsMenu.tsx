// 2026-12-09: "Projects" in the organization bar is a menu: All projects (the organization's home, where the link went
// before) and the projects of the current organization, so a project is one click away from any organization-level
// page. It searches when there are many.
// TES-881: it is the project switcher of the top bar outside a project (organization / Projects, as organization /
// project inside one), styled like it; with no project to list it is not there (the sidebar has Dashboard and Projects).
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { ChevronDown, FolderKanban, LayoutGrid } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { projectOrgId, useCurrentOrg } from '@/lib/organizations'
import { roleTitle } from '@/components/identity/roles'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { EntityMark } from '@/components/branding/BrandImages' // TES-830
import { needsDocumentLoad } from '@/lib/csp' // TES-311

/** Searching starts to help from this many projects. */
const SEARCH_FROM = 6
export function ProjectsMenu({ orgId, icon }: { /** the organization the page is about; otherwise the last one used */ orgId?: string; /** after the label (the switcher's chevrons) */ icon?: ReactNode }) {
  const { me } = useAuth()
  const { supported, current } = useCurrentOrg(orgId)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  // The current organization's projects (every project on a server without organizations), by name; archived ones stay on the home.
  const projects = (me?.projects ?? [])
    .filter((p) => !p.archivedAt && (!supported || !current || projectOrgId(p) === current.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  if (!projects.length) return null
  const go = (to: string) => { setOpen(false); navigate(to) }
  // TES-724: a project that needs its preview origins opens with one page load (lib/csp.ts), as from the project switcher
  // and ⌘K; inside the Studio it loaded, then loaded the page again for its CSP, and Back raced that second load.
  const openProject = (p: (typeof projects)[number]) => { if (needsDocumentLoad(p.id, p.settings)) window.location.assign(`/admin/p/${p.id}`); else go(`/p/${p.id}`) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Open a project" data-testid="projects-switcher"
          className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent')}>
          <FolderKanban className="size-4 opacity-60" aria-hidden />Projects{icon ?? <ChevronDown className="size-3.5 opacity-60" aria-hidden />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0" data-testid="projects-menu">
        <Command>
          {projects.length >= SEARCH_FROM && <CommandInput placeholder="Search projects…" aria-label="Search projects" />}
          <CommandList className="max-h-[min(30rem,70svh)]">
            <CommandEmpty>No project matches.</CommandEmpty>
            <CommandGroup>
              <CommandItem value="__all all projects home dashboard" onSelect={() => go('/projects')} className="gap-2" data-testid="projects-menu-all">
                <LayoutGrid className="size-4" />All projects
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading={supported && current ? current.name : 'Projects'} className="**:[[cmdk-group-heading]]:truncate">
              {projects.map((p) => (
                <CommandItem key={p.id} value={`${p.name} ${p.id}`} onSelect={() => openProject(p)} className="gap-2" data-testid={`projects-menu-${p.id}`}>
                  <EntityMark brand={p.brand} name={p.name} className="size-4 rounded-[4px]" fallback={<FolderKanban className="size-4 shrink-0" />} />{/* TES-830 */}
                  <span className="min-w-0 flex-1 truncate" title={p.name}>{p.name}</span>
                  {(p.customRole?.name ?? p.role) && <span className="shrink-0 text-xs text-muted-foreground">{p.customRole?.name ?? roleTitle(String(p.role))}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
