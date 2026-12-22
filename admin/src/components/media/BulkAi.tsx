// TES-892: AI for a selection of images: the same AI actions as a file's ✨ menu (ai.tsx) fill the empty fields of each
// image, one image after another, and save them. Agents do it with run_agent_action and update_assets.
import { useRef, useState, type ReactNode } from 'react'
import { Loader2, Sparkles, X } from 'lucide-react'
import type { AssetMetadataField } from '@separecms/studio'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { errorReason } from '@/lib/toast'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { mediaApi, useInvalidateMedia, type LibraryAsset } from './api'
import { FIELD_LABEL, FILLABLE, planActions, useAssetAiActions, valuesOf } from './ai'
import { formOf } from './AssetMetadata'

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
/** Answers that would be the same for every other image: AI off, no permission, no budget, no model. */
const stops = (e: unknown) => e instanceof ApiError && [401, 402, 403, 409].includes(e.status)

interface Progressing { done: number; filled: number; failed: { asset: LibraryAsset; reason: ReactNode }[]; running: boolean; stopped?: ReactNode }

export function BulkAi({ assets }: { assets: LibraryAsset[] }) {
  const p = useProject()
  const images = assets.filter((a) => a.kind === 'image')
  const [open, setOpen] = useState(false)
  if (!p.moduleOn('ai') || !images.length) return null
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label="Fill metadata with AI" data-testid="bulk-ai"><Sparkles /><span className="hidden sm:inline">AI</span></Button>
      {open && <BulkAiDialog images={images} skipped={assets.length - images.length} onClose={() => setOpen(false)} />}
    </>
  )
}

function BulkAiDialog({ images, skipped, onClose }: { images: LibraryAsset[]; skipped: number; onClose: () => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const { actions, off } = useAssetAiActions('image', true)
  const [fields, setFields] = useState<AssetMetadataField[]>(['altText'])
  const [run, setRun] = useState<Progressing | null>(null)
  const stop = useRef(false)
  const wake = useRef<(() => void) | null>(null)
  const locales = [p.defaultLocale, ...p.locales.map((l) => l.id).filter((l) => l !== p.defaultLocale)]
  const fillable = FILLABLE.filter((f) => actions.some((a) => a.fills.includes(f)))
  const chosen = fields.filter((f) => fillable.includes(f))
  const api = mediaApi(p.papi.base, p.ds)

  /** Fill the empty chosen fields of one image; true when something was saved. */
  const fill = async (asset: LibraryAsset): Promise<boolean> => {
    const values = valuesOf(formOf(asset), p.defaultLocale)
    const altTextLocales = locales.filter((l) => !values.altText?.[l])
    const empty = chosen.filter((f) => (f === 'altText' ? altTextLocales.length : f === 'tags' ? !values.tags?.length : !values[f]))
    const patch: Record<string, unknown> = {}
    for (const [action, own] of planActions(actions, empty)) {
      const { values: v = {} } = await action.run({ projectId: p.pid, dataset: p.ds, asset, kind: 'image', locales, altTextLocales, fields: own, values, missingOnly: true })
      for (const f of own) {
        if (f !== 'altText') { if (v[f] && (!Array.isArray(v[f]) || v[f].length)) patch[f] = v[f]; continue }
        const { [p.defaultLocale]: def, ...others } = v.altText ?? {}
        if (def) patch.altText = def
        if (Object.keys(others).length) patch.altTextI18n = { ...(asset.altTextI18n ?? {}), ...others }
      }
    }
    if (!Object.keys(patch).length) return false
    await api.update(asset._id, patch)
    return true
  }

  const start = async () => {
    stop.current = false
    const s: Progressing = { done: 0, filled: 0, failed: [], running: true }
    const show = () => setRun({ ...s, failed: [...s.failed] })
    show()
    for (const asset of images) {
      for (;;) {
        if (stop.current) break
        try { if (await fill(asset)) s.filled++ } catch (e) {
          // The project's rate of AI calls: wait for the next minute, then the same image again.
          if (e instanceof ApiError && e.status === 429) {
            await new Promise<void>((done) => { const t = setTimeout(done, Math.max(1, Number(e.details?.retryAfter) || 5) * 1000); wake.current = () => { clearTimeout(t); done() } })
            continue
          }
          if (stops(e)) s.stopped = errorReason(e)
          else s.failed.push({ asset, reason: errorReason(e) ?? 'It did not work' })
        }
        break
      }
      if (stop.current || s.stopped) break
      s.done++; show()
    }
    s.running = false
    if (stop.current) s.stopped = 'You stopped it.'
    show(); invalidate()
  }

  const close = () => { if (!run?.running) onClose() }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md" data-testid="bulk-ai-dialog">
        <DialogHeader>
          <DialogTitle>Fill metadata with AI</DialogTitle>
          <DialogDescription>{plural(images.length, 'image')}. AI fills only what is empty and saves it at once.{skipped ? ` ${plural(skipped, 'file')} of the selection ${skipped === 1 ? 'is not an image and is' : 'are not images and are'} left out.` : ''}</DialogDescription>
        </DialogHeader>
        {off ? <Notice data-testid="bulk-ai-off">{off.title} {off.hint}</Notice> : (
          <fieldset disabled={!!run} className="space-y-2.5">
            <legend className="sr-only">What to fill</legend>
            {fillable.map((f) => (
              <label key={f} className="flex items-center gap-2 text-sm">
                <Checkbox checked={fields.includes(f)} disabled={!!run} onCheckedChange={(v) => setFields((x) => (v === true ? [...x, f] : x.filter((y) => y !== f)))} data-testid={`bulk-ai-${f}`} />
                {FIELD_LABEL[f]}{f === 'altText' && locales.length > 1 && <span className="text-muted-foreground">in {locales.length} languages</span>}
              </label>
            ))}
          </fieldset>
        )}
        {run && (
          <div className="space-y-2" data-testid="bulk-ai-progress">
            <Progress value={Math.round((run.done / images.length) * 100)} aria-label="Images done" />
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {run.running ? `${run.done} of ${plural(images.length, 'image')} done` : `${run.stopped ? 'Stopped' : 'Finished'}: ${plural(run.filled, 'image')} filled in${run.failed.length ? `, ${run.failed.length} failed` : ''}.`}
              {run.stopped ? <> {run.stopped}</> : null}
            </p>
            {run.failed.length > 0 && (
              <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
                {run.failed.map((x) => <li key={x.asset._id} className="break-words"><span className="font-medium">{x.asset.title || x.asset.originalFilename || x.asset._id}</span>: <span className="text-destructive">{x.reason}</span></li>)}
              </ul>
            )}
          </div>
        )}
        <DialogFooter>
          {run?.running
            ? <Button type="button" variant="outline" onClick={() => { stop.current = true; wake.current?.() }}><X />Stop</Button>
            : <Button type="button" variant="outline" onClick={onClose}>{run ? 'Close' : 'Cancel'}</Button>}
          {!off && (!run || run.running) && <Button type="button" onClick={() => void start()} disabled={!chosen.length || !!run} data-testid="bulk-ai-start">{run ? <Loader2 className="animate-spin" /> : <Sparkles />}Fill in</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
