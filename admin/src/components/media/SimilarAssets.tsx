// TES-548: "Similar images" on the asset detail: library images of the dataset that look like this one (a re-saved,
// resized or recompressed copy). A warning, never a block: flat graphics and gradients can look alike.
import { Link as RouterLink } from 'react-router'
import { Copy } from 'lucide-react'
import { useProject } from '@/lib/project'
import { studioAssetUrl } from '@/lib/schema'
import type { SimilarAsset } from './api'
import { tileThumb } from './shared'
import { formatBytes } from '@/lib/format'

export function SimilarAssets({ id, similar, onNavigate }: { id: string; similar: SimilarAsset[]; onNavigate?: () => void }) {
  const p = useProject()
  return (
    <section className="space-y-2 border-t pt-4" aria-labelledby="asset-similar-title" data-testid="asset-similar">
      <div className="flex items-center justify-between gap-2">
        <h3 id="asset-similar-title" className="flex items-center gap-1.5 text-sm font-medium"><Copy className="size-3.5 text-muted-foreground" />Similar images</h3>
        {similar.length > 0 && <RouterLink to={`${p.to('media')}?similarTo=${encodeURIComponent(id)}`} onClick={onNavigate} className="text-xs text-primary hover:underline">Show all</RouterLink>}
      </div>
      {similar.length === 0
        ? <p className="text-xs text-muted-foreground">No image in the library looks like this one.</p>
        : <>
          <p className="text-xs text-muted-foreground">These look like the same picture: a re-saved, resized or edited copy. Check before deleting one; replacing a file keeps its references.</p>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {similar.map((s) => (
              <li key={s._id} className="min-w-0">
                <RouterLink to={p.to('media', s._id)} onClick={onNavigate} className="group block rounded-md border p-1.5 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50" data-testid="asset-similar-item">
                  <img src={tileThumb(studioAssetUrl(s.url), 200)} alt="" loading="lazy" className="aspect-square w-full rounded bg-muted object-cover" />
                  <span className="mt-1 block truncate text-xs font-medium">{s.title || s.filename || s._id}</span>
                  <span className="block truncate text-[11px] font-medium text-amber-700 tabular-nums dark:text-amber-400">{s.similarity} % alike</span>
                  <span className="block truncate text-[11px] text-muted-foreground tabular-nums">{[s.dimensions && `${s.dimensions.width}×${s.dimensions.height}`, s.size && formatBytes(s.size)].filter(Boolean).join(' · ')}</span>
                </RouterLink>
              </li>
            ))}
          </ul>
        </>}
    </section>
  )
}
