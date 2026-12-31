// The invitations of a project (Settings › Members) or of the server (Server admin › Users): the list with its status,
// Resend (with the new link when the server delivers no email) and Revoke. The level brings its data and its requests.
import { useState, type ReactNode } from 'react'
import { Mail, MoreHorizontal, RotateCw, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import type { Invitation, InviteResult } from '@/lib/identity'
import { ago, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { DataTable, type Column } from '@/components/app/data-table'
import { InviteLinkCard, type InviteLink } from './InviteLinkCard'
import { InvitationStatusBadge } from './badges'

/** The question before an invitation is revoked, the same on every level (an organization lists its own in OrgMembers). */
export const confirmRevokeInvitation = (email: string) => confirmDialog({ title: `Revoke the invitation for ${email}?`, description: 'The invite link stops working immediately.', confirmLabel: 'Revoke invitation', destructive: true })

export function InvitationsTable({ query: q, resend, revoke, onChanged, empty }: {
  query: { data?: Invitation[]; isLoading: boolean; error: unknown; refetch: () => unknown }
  /** Send it again; undefined: the person cancelled the confirmation. Left out: nothing may be sent (a suspended organization). */
  resend?: (i: Invitation) => Promise<InviteResult | undefined>
  revoke: (i: Invitation) => Promise<unknown>
  onChanged: () => void
  empty: { title: string; text: ReactNode }
}) {
  const [link, setLink] = useState<InviteLink | null>(null)
  const sendAgain = async (i: Invitation) => {
    if (!resend) return
    try {
      const r = await resend(i)
      if (!r) return
      if (r.inviteUrl) setLink({ email: i.email, url: r.inviteUrl })
      toast.success(r.emailSent && !r.inviteUrl ? `Invitation re-sent to ${i.email}` : 'New invite link created', { description: 'The previous link no longer works.' })
      onChanged()
    } catch (e) { toastError(e) }
  }
  const askRevoke = async (i: Invitation) => {
    if (!(await confirmRevokeInvitation(i.email))) return
    try { await revoke(i); toast.success('Invitation revoked'); onChanged() } catch (e) { toastError(e) }
  }
  return (
    <div className="space-y-4">
      <InviteLinkCard link={link} onDismiss={() => setLink(null)} />
      <DataTable label="Invitations" rows={q.data} rowKey={(i) => i.id} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} maxHeight={null} hidePager
        empty={<EmptyState icon={Mail} title={empty.title}>{empty.text}</EmptyState>}
        columns={[
          { id: 'email', header: 'Email', cell: (i) => <><div className="font-medium [overflow-wrap:anywhere]">{i.email}</div>{i.invitedByName && <div className="text-xs text-muted-foreground">by {i.invitedByName}</div>}</> },
          { id: 'role', header: 'Role', cell: (i) => <span className="capitalize">{i.roleLabel}</span> },
          { id: 'status', header: 'Status', cell: (i) => <InvitationStatusBadge status={i.status} /> },
          { id: 'sent', header: 'Sent', showFrom: '2xl', className: 'text-muted-foreground', cell: (i) => <span title={fullDate(i.lastSentAt ?? i.createdAt)}>{ago(i.lastSentAt ?? i.createdAt)}{i.sendCount > 1 && <span className="text-xs"> · {i.sendCount}×</span>}</span> },
          { id: 'expires', header: 'Expires', showFrom: '3xl', className: 'text-muted-foreground', cell: (i) => <span title={fullDate(i.expiresAt)}>{i.status === 'pending' ? ago(i.expiresAt) : '—'}</span> },
          { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (i) => (i.status === 'pending' || (i.status === 'expired' && resend)) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${i.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {resend && <DropdownMenuItem onSelect={() => sendAgain(i)}><RotateCw />Resend</DropdownMenuItem>}
                {i.status === 'pending' && <DropdownMenuItem variant="destructive" onSelect={() => askRevoke(i)}><XCircle />Revoke</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          ) },
        ] satisfies Column<Invitation>[]} />
    </div>
  )
}
