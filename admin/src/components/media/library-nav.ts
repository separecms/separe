// TES-837: the media library and a file's page hand each other the list the person browses. The library records the
// order it shows (its filters, sort, folder and the list layout's grouping) and its scroll position under its query
// string; the file page steps ← / → through that order, and Back returns to the same list at the same place.
// In memory only: a reload or a shared link falls back to the list query of the same filters.

interface LibraryState { ids: string[]; scrollTop: number; lastId?: string }
const states = new Map<string, LibraryState>()

/** The library's query string without the parts that are not the list (an old `asset=` link). */
export const libraryKey = (search: URLSearchParams | string) => {
  const p = new URLSearchParams(search)
  p.delete('asset')
  p.sort()
  return p.toString()
}

/** The library: the order it shows now. */
export function rememberOrder(search: URLSearchParams, ids: string[]) {
  const key = libraryKey(search)
  states.set(key, { ...(states.get(key) ?? { scrollTop: 0 }), ids })
}

/** The library: where it was scrolled when a file opened. */
export function rememberScroll(search: URLSearchParams, scrollTop: number, lastId?: string) {
  const key = libraryKey(search)
  states.set(key, { ...(states.get(key) ?? { ids: [] }), scrollTop, lastId })
}

/** The file page: the file it shows now (Back focuses it in the list). */
export function rememberLast(search: URLSearchParams, lastId: string) {
  const key = libraryKey(search)
  const s = states.get(key)
  if (s) states.set(key, { ...s, lastId })
}

export const libraryState = (search: URLSearchParams | string): LibraryState | undefined => states.get(libraryKey(search))
