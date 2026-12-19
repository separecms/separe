// TES-725: an arranged project dashboard: its sections, each a titled grid of 12 columns on a desktop where a widget
// takes its width (3 to 12 columns); the cards of a row share its height, so a row has no ragged bottom edge. Tablets show widgets of up to half the row side by side, phones one column in the
// dashboard's order. A widget that renders nothing takes no cell, and a section none of whose widgets shows anything
// is left out with its title.
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** The grid classes of a width (Tailwind needs the class names written out). */
const LG: Record<number, string> = {
  3: 'lg:col-span-3', 4: 'lg:col-span-4', 5: 'lg:col-span-5', 6: 'lg:col-span-6', 7: 'lg:col-span-7', 8: 'lg:col-span-8',
  9: 'lg:col-span-9', 10: 'lg:col-span-10', 11: 'lg:col-span-11', 12: 'lg:col-span-12',
}
export const widthClass = (width: number) => cn(width <= 6 ? 'md:col-span-6' : 'md:col-span-12', LG[width] ?? 'lg:col-span-6')
export const GRID_CLASS = 'grid min-w-0 grid-cols-1 items-stretch gap-4 md:grid-cols-12 xl:gap-5'
/** A section's title: the heading with a hairline to the row's end (the editor's title field matches it). */
export const SECTION_TITLE_CLASS = 'text-[0.9375rem] font-semibold tracking-tight'

export interface SectionCell { id: string; key: string; width: number; node: ReactNode }
export interface SectionOut { key: string; title: string | null; cells: SectionCell[] }

export function DashboardSections({ sections, label, testId }: { sections: SectionOut[]; label: string; testId?: string }) {
  let order = 0
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-10" data-testid={testId} data-layout="sections">
      {sections.map((s) => (
        <section key={s.key} aria-labelledby={s.title ? `dashboard-section-${s.key}` : undefined} aria-label={s.title ? undefined : 'Widgets'}
          className="hidden min-w-0 space-y-4 has-[[data-widget]:not(:empty)]:block" data-section={s.key}>
          {s.title && (
            <div className="flex items-center gap-4">
              <h2 id={`dashboard-section-${s.key}`} className={SECTION_TITLE_CLASS}>{s.title}</h2>
              <span className="h-px flex-1 bg-border" aria-hidden />
            </div>
          )}
          <div className={GRID_CLASS}>
            {s.cells.map((c) => (
              <div key={c.key} data-widget={c.id} data-key={c.key} data-width={c.width} data-order={order++} className={cn('flex min-w-0 flex-col empty:hidden [&>*]:flex-1', widthClass(c.width))}>{c.node}</div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
