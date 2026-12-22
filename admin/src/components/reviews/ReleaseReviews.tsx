// TES-584: the reviews a release waits for: which of its versions an approval rule holds, which are asked about already,
// and one button that asks for the rest. A version goes live with the release once exactly its content is approved.
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Send, UserRoundSearch } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { ReleaseReport } from '@/lib/releases'
import { tasksApi, taskKeys } from '@/lib/tasks'
import { tasksTo } from '@/lib/inbox'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { RequestReviewDialog } from './DocumentReview'

const REVIEW = 'review_required'
/** The versions that only miss an approval, and whether nothing else is wrong with the release. */
export function reviewsOf(report: ReleaseReport | undefined): { ids: string[]; only: boolean } {
  const bad = report?.documents.filter((d) => !d.valid) ?? []
  const ids = bad.filter((d) => d.errors.every((e) => e.code === REVIEW)).map((d) => d.id)
  return { ids, only: ids.length > 0 && ids.length === bad.length && !report?.error }
}

export function ReleaseReviews({ releaseId, ids, canWrite, onException, onChanged }: { releaseId: string; ids: string[]; canWrite: boolean; /** Publish without the reviews (a project administrator). */ onException?: () => void; onChanged: () => void }) {
  const p = useProject()
  const [asking, setAsking] = useState(false)
  const q = useQuery({ queryKey: [...taskKeys.all(p.pid), 'publish_review', 'open'], queryFn: () => tasksApi(p.pid).list({ kind: ['publish_review'], status: 'open', limit: 500 }), refetchInterval: 15_000 })
  const asked = new Set((q.data?.tasks ?? []).filter((t) => t.details.releaseId === releaseId).map((t) => t.document?.id))
  const rest = ids.filter((id) => !asked.has(id))
  const waiting = ids.length - rest.length
  // A decided request leaves the list: check the release again.
  const before = useRef(asked.size)
  useEffect(() => { if (asked.size < before.current) onChanged(); before.current = asked.size }, [asked.size]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Notice tone="info" icon={UserRoundSearch} data-testid="release-reviews" title={ids.length === 1 ? '1 document is published only after a review' : `${ids.length} documents are published only after a review`} actions={<>
      {waiting > 0 && <Button size="sm" variant="ghost" asChild><Link to={tasksTo(p.to, 'publishing')}>See the requests</Link></Button>}
      {onException && <Button size="sm" variant="ghost" onClick={onException} data-testid="release-exception">Publish without a review…</Button>}
      {rest.length > 0 && canWrite && <Button size="sm" variant="outline" className="bg-background" onClick={() => setAsking(true)} disabled={q.isLoading} data-testid="release-request-reviews"><Send />Request {rest.length === 1 ? 'the review' : `${rest.length} reviews`}</Button>}
    </>}>
      <span className="text-muted-foreground">{waiting ? `${waiting === ids.length ? (waiting === 1 ? 'It waits' : 'All wait') : `${waiting} ${waiting === 1 ? 'waits' : 'wait'}`} for an approver. ` : ''}The release can be published or scheduled once each version is approved as it is now.</span>
      <RequestReviewDialog ids={rest} releaseId={releaseId} open={asking} onOpenChange={setAsking} onDone={() => { void q.refetch(); onChanged() }} />
    </Notice>
  )
}
