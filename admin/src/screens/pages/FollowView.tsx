// TES-843: follow a saved view from its menu (the view tab's ⋯ and the desk list's ⋯): a document that newly matches the
// view sends the person an Inbox update (views.matched). One query of the person's followed views per project
// (GET …/inbox/subscriptions); Follow and Unfollow are PUT …/inbox/subscriptions, the agent path is call_api on the same
// route (docs/guides/inbox.md#follow-a-saved-view).
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, BellOff } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { inboxApi, inboxKeys } from '@/lib/inbox'
import { toastError } from '@/lib/toast'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

/** The views this person follows in the project (by view id). */
export function useFollowedViews() {
  const p = useProject()
  return useQuery({ queryKey: inboxKeys.subscriptions(p.pid), queryFn: () => inboxApi(p.pid).subscriptions(), staleTime: 60_000, retry: false })
}

/** Follow or Unfollow the view, as a menu item. */
export function FollowViewItem({ viewId, name }: { viewId: string; name: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const q = useFollowedViews()
  if (!q.data) return null // loading, or no Inbox (an agent's session): nothing to offer
  const following = q.data.subscriptions.some((s) => s.viewId === viewId)
  const toggle = async () => {
    try {
      await inboxApi(p.pid).subscribe({ dataset: p.ds, viewId, on: !following })
      await qc.invalidateQueries({ queryKey: inboxKeys.subscriptions(p.pid) })
      toast.success(following ? `You no longer follow “${name}”` : `You follow “${name}”`, { description: following ? undefined : 'Documents that newly match it show in your Inbox, under Updates.' })
    } catch (e) { toastError(e) }
  }
  return (
    <DropdownMenuItem onSelect={() => void toggle()} data-testid="view-follow" data-following={following}>
      {following ? <BellOff /> : <Bell />}{following ? 'Unfollow view' : 'Follow view'}
    </DropdownMenuItem>
  )
}
