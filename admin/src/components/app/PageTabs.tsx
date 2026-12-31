// TES-824: the one tab strip under a page's title (Analytics, Activity, Email log, Translations, Tasks). A tab has an
// icon, a label and an optional count, shown only when it is above 0 (TES-825: no "0" chips). A module page puts its
// Settings tab last (SETTINGS_TAB) and its title above the tabs (PageHeader first). The strip scrolls sideways when
// the tabs do not fit, instead of wrapping.
import { SlidersHorizontal, TriangleAlert, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

export interface PageTab<T extends string = string> { id: T; label: string; icon?: LucideIcon; count?: number; hint?: string; testId?: string
  /** Something on the tab needs a look: said to screen readers, marked for the eye. */ alert?: string }

/** The Settings tab of a module page: always the last one. */
export const SETTINGS_TAB = { id: 'settings' as const, label: 'Settings', icon: SlidersHorizontal }

export function PageTabs<T extends string>({ tabs, value, onChange, label, testId, testIdPrefix, className }: {
  tabs: PageTab<T>[]; value: T; onChange: (id: T) => void; label: string
  testId?: string
  /** Each trigger's testid is `${testIdPrefix}${id}` unless the tab names its own. */
  testIdPrefix?: string
  className?: string
}) {
  return (
    <div className={cn('min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none]', className)}>
      <Tabs value={value} onValueChange={(v) => onChange(v as T)}>
        <TabsList aria-label={label} data-testid={testId}>
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className="gap-1.5" title={t.hint} aria-label={t.alert ? `${t.label}, ${t.alert}` : undefined} data-testid={t.testId ?? (testIdPrefix ? `${testIdPrefix}${t.id}` : undefined)}>
              {t.icon && <t.icon className="size-4" />}{t.label}
              {t.alert && <TriangleAlert className="size-3.5 text-amber-600 dark:text-amber-400" aria-hidden />}
              {!!t.count && t.count > 0 && <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px] tabular-nums" aria-label={`${t.count} open`}>{t.count}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  )
}
