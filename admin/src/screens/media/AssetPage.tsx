// TES-837: a media file's page, /p/:pid/:ds/media/:assetId. The library opens files here; its query string (filters,
// sort, folder, view) rides along, so ← / → step through the list the person came from (the order the library showed,
// library-nav.ts, or the list query of the same filters after a reload) and Back (or Esc) returns to that list at the
// same scroll position.
import { useEffect, useMemo } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useProject } from '@/lib/project'
import { ScreenTitle } from '@/components/app/common'
import { AssetDetailView } from '@/components/media/AssetDetail'
import { filtersFromParams, useMediaList } from '@/components/media/api'
import { libraryState, rememberLast } from '@/components/media/library-nav'

export function AssetPage() {
  const p = useProject()
  const { assetId = '' } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const filters = useMemo(() => filtersFromParams(params), [params])
  const list = useMediaList(filters)
  const loaded = useMemo(() => list.data?.pages.flatMap((pg) => pg.assets.map((a) => a._id)) ?? [], [list.data])
  // The library's own order (its grouping too) while it has the file; else the list query's.
  const remembered = libraryState(params)?.ids
  const ids = remembered?.includes(assetId) && remembered.length >= loaded.length ? remembered : loaded
  const qs = params.toString() ? `?${params}` : ''
  const libraryHref = `${p.to('media')}${qs}`
  useEffect(() => { rememberLast(params, assetId) }, [params, assetId])
  // Opened from the library (MediaPage sets fromLibrary): Back is a step back in history, so the library comes back
  // as it was; a shared link or a reload goes to the library's address instead.
  const fromLibrary = !!(useLocation().state as { fromLibrary?: boolean } | null)?.fromLibrary
  const go = (id: string) => navigate(`${p.to('media', id)}${qs}`, { replace: true, state: { fromLibrary } })
  const i = ids.indexOf(assetId)
  const total = list.data?.pages[0]?.total
  const nav = i < 0 ? undefined : {
    prev: i > 0 ? () => go(ids[i - 1]) : undefined,
    next: i < ids.length - 1 ? () => go(ids[i + 1]) : list.hasNextPage ? () => { list.fetchNextPage().then((r) => { const n = r.data?.pages.flatMap((pg) => pg.assets)[i + 1]; if (n) go(n._id) }) } : undefined,
    position: total ? `${i + 1} / ${total}` : undefined,
  }
  const back = { to: libraryHref, label: 'Media library', onBack: () => (fromLibrary ? navigate(-1) : navigate(libraryHref)) }
  return (
    <div className="h-full min-h-0" data-testid="asset-page">
      <ScreenTitle>Media file</ScreenTitle>
      <AssetDetailView id={assetId} variant="page" nav={nav} back={back} onGone={(newId) => (newId ? go(newId) : navigate(libraryHref, { replace: true }))} />
    </div>
  )
}
