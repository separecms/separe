// TES-936: publish translations: its own, confirmed step apart from Accept, for one or many (the Review tab and a job's
// page). It asks the server first what publishing would do (validation, embargo, locks), names what cannot be published
// and why, and publishes the rest. A draft goes live whole, so other languages waiting in the same draft go with it.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { trKeys, translationApi, type JobItem } from '@/lib/translation'
import { useLanguageName } from './dialogs'
import { toastError } from '@/lib/toast'
import { ConfirmDialog } from '@/components/app/confirm'
import { ActionError } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { Skeleton } from '@/components/ui/skeleton'

const refOf = (i: JobItem) => ({ jobId: i.jobId, documentId: i.documentId, locale: i.targetLocale })
const SHOWN = 8

export function PublishTranslationsDialog({ items, onClose, onDone }: { items: JobItem[]; onClose: () => void; onDone: () => void }) {
  const p = useProject()
  const language = useLanguageName()
  const nameOf = (i: JobItem) => `${i.title || i.documentId} (${language(i.targetLocale)})`
  const qc = useQueryClient()
  const tr = translationApi(p.papi, p.ds)
  const [busy, setBusy] = useState(false)
  const refs = items.map(refOf)
  const check = useQuery({ queryKey: [...trKeys.review(p.pid, p.ds), 'publish-dry-run', refs], queryFn: () => tr.decide('publish', refs, { dryRun: true }), gcTime: 0, staleTime: 0, retry: false })
  // One result per item, in the order asked.
  const checked = check.data ? items.map((item, n) => ({ item, error: check.data.results[n]?.error })) : []
  const ready = checked.filter((x) => !x.error).map((x) => x.item)
  const refused = checked.filter((x) => x.error)
  const one = items.length === 1
  const publish = async () => {
    setBusy(true)
    try {
      const r = await tr.decide('publish', ready.map(refOf))
      const failed = r.results.filter((x) => x.error)
      if (failed.length) toast.error(`${failed.length} could not be published`, { description: failed[0].error?.message })
      if (r.summary.ok) toast.success(r.summary.ok === 1 ? 'Translation published' : `Published ${r.summary.ok} translations`)
      onDone()
      onClose()
    } catch (e) { toastError(e) } finally {
      setBusy(false)
      void qc.invalidateQueries({ queryKey: ['docs', p.pid] })
    }
  }
  return (
    <ConfirmDialog open onOpenChange={(o) => { if (!o) onClose() }} busy={busy} disabled={!ready.length} onConfirm={() => void publish()}
      title={one ? <>Publish “{nameOf(items[0])}”?</> : `Publish ${items.length} translations?`}
      confirmLabel={refused.length && ready.length ? `Publish ${ready.length}` : 'Publish'} testId="translations-publish-dialog" confirmTestId="translations-publish-confirm"
      description="The whole draft of each document goes live, with any other unpublished change or language in it.">
      <div className="space-y-3 text-sm">
        {check.error ? <ActionError error={check.error} />
          : !check.data ? <Skeleton className="h-4 w-2/3" aria-label="Checking the drafts" />
          : <>
            {!one && ready.length > 0 && (
              <ul className="space-y-0.5" aria-label="Goes live">
                {ready.slice(0, SHOWN).map((i) => <li key={`${i.jobId}:${i.documentId}:${i.targetLocale}`} className="truncate">{nameOf(i)}</li>)}
                {ready.length > SHOWN && <li className="text-muted-foreground">and {ready.length - SHOWN} more</li>}
              </ul>
            )}
            {refused.length > 0 && (
              <Notice tone="bad" size="sm" title={one ? 'It cannot be published yet' : `${refused.length} cannot be published yet`} data-testid="translations-publish-refused">
                <ul className="space-y-0.5">
                  {refused.slice(0, SHOWN).map(({ item, error }) => <li key={`${item.jobId}:${item.documentId}:${item.targetLocale}`} className="[overflow-wrap:anywhere]">{!one && <span className="font-medium">{nameOf(item)}: </span>}{error!.message}</li>)}
                  {refused.length > SHOWN && <li>and {refused.length - SHOWN} more</li>}
                </ul>
              </Notice>
            )}
          </>}
      </div>
    </ConfirmDialog>
  )
}
