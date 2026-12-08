// WS-I: status radio group + submission metadata under the editor header, for form types.
// 0.54: a read-only notice instead while the forms module is off.
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Blocks, Inbox } from 'lucide-react'
import { useProject } from '@/lib/project'
import { api } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { formsKey, isFormType, statusesOf, submissionsKey, type SubmissionMeta } from '@/lib/forms'
import type { Doc, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { toastError } from '@/lib/toast'
import { StatusPicker } from './PrivacyBits'

export function SubmissionBar({ typeDef, id, published, onChanged }: { typeDef: TypeDef; id: string; published: Doc | null; onChanged: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  if (!isFormType(typeDef) || !published) return null
  const m = (published._submission ?? {}) as SubmissionMeta
  const statuses = statusesOf(typeDef)
  const meta = [m.receivedAt && `Received ${ago(m.receivedAt)}`, m.formTitle, m.page].filter(Boolean).join(' · ')
  // 0.54: with the forms module off the submission stays readable here, without the Submissions screen and its statuses.
  if (!p.moduleOn('forms')) {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/20 px-3 py-2 text-xs text-muted-foreground sm:px-4" data-testid="forms-module-off">
        <span className="flex items-center gap-1.5 font-medium text-foreground"><Blocks className="size-3.5" />Forms and submissions is off</span>
        <span className="min-w-0 flex-1">This submission stays readable here; the website's form accepts no new ones and the Submissions screen is hidden.{meta && ` ${meta}.`}</span>
      </div>
    )
  }
  const set = async (status: string) => {
    try {
      await api(`${p.papi.base}/forms/${p.ds}/${typeDef.name}/submissions`, { method: 'PATCH', body: { ids: [id], status } })
      qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) })
      qc.invalidateQueries({ queryKey: submissionsKey(p.pid, p.ds, typeDef.name) })
      onChanged()
    } catch (e) { toastError(e) }
  }
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/20 px-3 py-2 sm:px-4">
      <StatusPicker value={m.status} statuses={statuses} locale={p.defaultLocale} onChange={set} disabled={!p.can('content:publish')} />
      <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={fullDate(m.receivedAt)}>
        {meta}
      </p>
      <Button variant="ghost" size="sm" asChild><Link to={p.to('submissions', typeDef.name, id)}><Inbox />Submissions</Link></Button>
    </div>
  )
}
