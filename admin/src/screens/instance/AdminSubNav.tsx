// The sub-pages of a Server admin item as links below lg (the sidebar lists them from lg up): AI, Backups.
import { Link } from 'react-router'
import { cn } from '@/lib/utils'
import { locate } from '@/lib/nav-tree'
import { adminHref, SERVER_ADMIN } from './nav'

export function AdminSubNav({ item, current, label }: { item: string; current: string; /** the nav's accessible name, "AI pages" */ label: string }) {
  const subs = locate(SERVER_ADMIN, [item])?.node.pages ?? []
  return (
    <nav aria-label={label} className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 lg:hidden">
      <div className="inline-flex h-9 items-center gap-0.5 rounded-lg bg-muted p-[3px]">
        {subs.map((s) => (
          <Link key={s.id} to={adminHref(item, s.id)} aria-current={s.id === current ? 'page' : undefined} data-testid={`${item}-subnav-${s.id}`}
            className={cn('inline-flex h-full items-center rounded-md px-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              s.id === current ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{s.label}</Link>
        ))}
      </div>
    </nav>
  )
}
