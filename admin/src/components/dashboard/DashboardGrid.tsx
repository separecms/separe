// TES-518: the grid of a dashboard nobody arranged (the organization and instance dashboards, and a project's default;
// TES-725: an arranged project dashboard shows its sections, ./Sections.tsx). The widgets are one ordered list; a
// widget of the whole row (12 columns) takes the row, and a run of narrower widgets fills two columns in turn (first left, second right, …), each column stacking
// its widgets without gaps, like the WordPress dashboard. Below `lg` the columns dissolve (`contents`) and the widgets
// follow the dashboard's order in one column. A widget that renders nothing takes no cell (`empty:hidden`).
// TES-730: the two columns end on one line; the last widget of the shorter column grows to it.
// TES-820: a column whose widgets all render nothing is hidden, and the other one takes the whole row (one track per
// visible column), so a lone widget is never squeezed into one half beside an empty one.
import type { DashboardItem } from './types'

type Cell = DashboardItem & { order: number }
const full = (c: DashboardItem) => c.width >= 12

function WidgetCell({ c }: { c: Cell }) {
  return <div data-widget={c.id} data-key={c.key} data-width={c.width} data-size={full(c) ? 'full' : 'half'} data-order={c.order} style={{ order: c.order }} className="flex min-w-0 flex-col empty:hidden lg:last:flex-1 [&>*]:flex-1">{c.node}</div>
}

export function DashboardGrid({ items, label, testId }: { items: DashboardItem[]; /** accessible name of the group */ label: string; testId?: string }) {
  if (!items.length) return null
  // Rows: a full widget, or the two columns of a run of half widgets.
  const rows: (Cell | [Cell[], Cell[]])[] = []
  items.forEach((item, order) => {
    const c = { ...item, order }
    const last = rows[rows.length - 1]
    if (full(c)) rows.push(c)
    else if (Array.isArray(last)) last[last[0].length > last[1].length ? 1 : 0].push(c)
    else rows.push([[c], []])
  })
  const column = 'contents lg:flex lg:min-w-0 lg:flex-col lg:gap-4 xl:gap-5 lg:[&:not(:has(>:not(:empty)))]:hidden'
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-4 xl:gap-5" data-testid={testId}>
      {rows.map((r) => Array.isArray(r)
        ? (
          <div key={r[0][0].key} className="contents lg:grid lg:auto-cols-fr lg:grid-flow-col lg:items-stretch lg:gap-4 xl:gap-5" style={{ order: r[0][0].order }}>
            <div className={column}>{r[0].map((c) => <WidgetCell key={c.key} c={c} />)}</div>
            <div className={column}>{r[1].map((c) => <WidgetCell key={c.key} c={c} />)}</div>
          </div>
        )
        : <WidgetCell key={r.key} c={r} />)}
    </div>
  )
}
