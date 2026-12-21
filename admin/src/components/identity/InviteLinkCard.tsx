// The new link of an invitation that was sent again, over the list of invitations: a person sends it themselves when the
// server delivers no email. Members of a project and the server's users show the same card.
import { CodeBlock } from '@/components/app/common'
import { Button } from '@/components/ui/button'

export interface InviteLink { email: string; url: string }

export function InviteLinkCard({ link, onDismiss }: { link: InviteLink | null; onDismiss: () => void }) {
  if (!link) return null
  return (
    <section className="space-y-2 rounded-xl border bg-card p-4" aria-label={`Invite link for ${link.email}`} data-testid="invite-link">
      <h3 className="text-sm font-medium [overflow-wrap:anywhere]">Invite link for {link.email}</h3>
      <CodeBlock code={link.url} copyLabel="Copy link" />
      <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
    </section>
  )
}
