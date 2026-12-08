// WS-P (TES-228): deep-linkable asset detail, /p/:pid/:ds/media/:assetId. Library filters in the query string
// (when opened from the library) give ←/→ the same order as the grid.
import { useMemo } from 'react'
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ScreenTitle } from '@/components/app/common'
import { Button } from '@/components/ui/button'
import { AssetDetailView } from '@/components/media/AssetDetail'
import { filtersFromParams, useMediaList } from '@/components/media/api'

export function AssetPage() {
  const p = useProject()
  const { assetId = '' } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const filters = useMemo(() => filtersFromParams(params), [params])
  const list = useMediaList(filters)
  const assets = useMemo(() => list.data?.pages.flatMap((pg) => pg.assets) ?? [], [list.data])
  const qs = params.toString() ? `?${params}` : ''
  const libraryHref = `${p.to('media')}${qs}`
  const go = (id: string) => navigate(`${p.to('media', id)}${qs}`, { replace: true })
  const i = assets.findIndex((a) => a._id === assetId)
  const total = list.data?.pages[0]?.total
  const nav = i < 0 ? undefined : {
    prev: i > 0 ? () => go(assets[i - 1]._id) : undefined,
    next: i < assets.length - 1 ? () => go(assets[i + 1]._id) : list.hasNextPage ? () => { list.fetchNextPage().then((r) => { const n = r.data?.pages.flatMap((pg) => pg.assets)[i + 1]; if (n) go(n._id) }) } : undefined,
    position: total ? `${i + 1} / ${total}` : undefined,
  }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl">
        <ScreenTitle>Media asset</ScreenTitle>
        <div className="px-3 pt-3 sm:px-4">
          <Button size="sm" variant="ghost" asChild className="-ml-2"><RouterLink to={libraryHref}><ArrowLeft />Media library</RouterLink></Button>
        </div>
        <AssetDetailView id={assetId} variant="page" nav={nav} onGone={(newId) => (newId ? go(newId) : navigate(libraryHref, { replace: true }))} />
      </div>
    </div>
  )
}
