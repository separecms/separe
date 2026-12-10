// 0.32 (TES-362, TES-364): the Studio's paged table, for every list that can grow (analytics first; M3 moves the
// other lists onto it). Keep this API stable: other screens build on it.
//
//   const t = useTableState({ defaultSort: 'time', resetOn: filters })        // page, pageSize, sort, order in the URL
//   const q = useQuery({ queryKey: [..., filters, t.query], queryFn: () => api.list({ ...filters, ...t.query }),
//                        placeholderData: (prev) => prev })                  // keep rows while the next page loads
//   <DataTable label="Requests" columns={cols} rows={q.data?.items} total={q.data?.total} rowKey={(r) => String(r.id)}
//     state={t} loading={q.isLoading} fetching={q.isFetching} error={q.error} onRetry={() => q.refetch()}
//     empty={<EmptyState … />} rowHref={(r) => detailPath(r.id)} itemLabel="requests" />
//
// useTableState(options) → TableState
//   key        URL prefix for a second table on the page ('tools.' → tools.page, tools.sort, …); default ''.
//   local      keep the state in memory (dialogs, cards), not in the URL.
//   defaultSort, defaultOrder ('desc'), defaultPageSize (50), pageSizes ([25, 50, 100, 250, 500]).
//   resetOn    any value (filters, search); when it changes the table returns to page 1.
//   Returns { page, pageSize, sort, order, pageSizes, setPage, setPageSize, setSort, toggleSort, query }, where
//   `query` is `{ page, pageSize, sort?, order }`, the paging contract of the API (`{ items, page, pageSize, total, pages }`).
//   Defaults are left out of the URL. Changing the sort or the page size returns to page 1.
//
// pageRows(rows, state, sortValue?) pages and sorts a whole list on the client (small reports the server returns whole).
//
// DataTable props (see DataTable.tsx for each one's comment):
//   label (accessible name), columns, rows (undefined while loading), rowKey, total (all pages; omit if unknown),
//   state (from useTableState; omit for a plain table), loading, fetching, error + onRetry, empty (an EmptyState),
//   rowHref (rows are links: the primary cell is a <Link>, the row is clickable, ⌘/Ctrl-click opens a new tab),
//   rowLabel (accessible name of a row), onRowClick (rows act instead of navigate), rowProps (data-* for tests),
//   selectedKey + onRowFocus (remember the row), renderExpanded + isExpanded (a detail row under a row),
//   pageKeys (j / k from anywhere on the page), maxHeight (sticky header in a box this tall from sm up; '70svh' by
//   default, null for none), itemLabel ("requests" in "1–50 of 230 requests"), hidePager, dense, className, footer,
//   selection (TES-468: { selected, onChange, label?, allLabel?, disabled? }: a checkbox column, "select all on this
//   page" in the header, Shift-click for a range, selected rows highlighted), flush (no outer border, for a table that
//   fills a card or a dialog section), testId (data-testid of the table's box), cards (TES-767: { render(row), below?
//   'md' | 'lg' | 'xl' }: rows become cards while the table's box is narrower, e.g. on phones).
//
// Column<T>: { id, header, cell(row, i), sortable?, sortKey? (server sort key, default id), firstOrder? (desc),
//   align? ('right' for numbers), showFrom? ('sm' … '5xl': hidden while the table is narrower; phones see the key
//   columns), width?, title? (what the number means), primary? (the cell that holds the row link), className?, headerClassName? }
//
// Behaviour: sticky header, server paging (first / previous / numbers / next / last, page size, "51–100 of 1,234"),
// sortable headers with aria-sort, skeleton rows on the first load, dimmed rows and a progress line while the next page
// loads, error with retry, empty state, a page past the end jumps to the last page. Keyboard: Tab enters the table at
// one row (roving tab stop), ↑ ↓ (or j k) move, Home / End jump, Enter opens. The table scrolls sideways inside its
// own box, so pages never scroll horizontally at 375 px.
export { DataTable, type Column, type DataTableProps, type DataTableSelection, type ShowFrom } from './DataTable'
export { Pagination, pageWindow } from './Pagination'
export { useTableState, pageRows, DEFAULT_PAGE_SIZES, type TableState, type TableStateOptions, type SortOrder } from './use-table-state'
