// TES-833: Account › Chat accounts. A person links their chat account with a one-time code they send to
// the project's chat app in a direct message (never matched by name or email); the app then answers them with their own
// access. Below the accounts: which notifications also come as a direct message (GET/PATCH /v1/auth/notifications, `chat`).
// Agents: call_api POST /v1/auth/chat-link-codes, GET /v1/auth/chat-links, DELETE /v1/auth/chat-links/<id>.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2, MessagesSquare, Unlink } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { CHAT_LINKS_KEY, chatLinksApi, type ChatLinkCode } from '@/lib/chat'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton, EmptyState, ErrorState } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { Section } from './Shell'

interface ChatPrefs { chat: Record<string, boolean>; kinds: { id: string; label: string; description: string; chat?: boolean }[] }
const PREFS_KEY = ['account', 'notifications']

/** `moduleOn` false: no chat app can answer on the server (the notifications or ai module is off); the person can still see and unlink their accounts. */
export function ChatAccountsSection({ moduleOn = true }: { moduleOn?: boolean }) {
  return (
    <div className="space-y-6" data-testid="account-chat">
      <LinkedAccounts moduleOn={moduleOn} />
      {moduleOn && <ChatNotifications />}
    </div>
  )
}

function LinkedAccounts({ moduleOn }: { moduleOn: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: CHAT_LINKS_KEY, queryFn: chatLinksApi.list })
  const [code, setCode] = useState<ChatLinkCode | null>(null)
  const [busy, setBusy] = useState(false)
  const getCode = async () => {
    setBusy(true)
    try { setCode(await chatLinksApi.code()) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const unlink = async (id: string, label: string) => {
    if (!(await confirmDialog({ title: `Unlink ${label}?`, description: 'The chat app stops answering this account and sends it nothing more. You can link it again with a new code.', confirmLabel: 'Unlink', destructive: true }))) return
    try { await chatLinksApi.unlink(id); toast.success('Chat account unlinked'); void qc.invalidateQueries({ queryKey: CHAT_LINKS_KEY }) } catch (e) { toastError(e) }
  }
  const links = q.data ?? []
  return (
    <Section title="Linked accounts" description={moduleOn ? 'Link your team chat account to ask the AI assistant and decide what waits for you from a direct message with the project\'s chat app. It acts with your own access. Ask a project admin which chat app the project uses.'
      : 'Chat apps are turned off on this server: no chat app answers you or sends you anything. You can still unlink your accounts.'}
      actions={moduleOn && <Button size="sm" variant={links.length ? 'outline' : 'default'} onClick={getCode} disabled={busy} data-testid="chat-link-code">{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}Get a link code</Button>}>
      <div className="space-y-4">
        {code && (
          <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-4" role="status" data-testid="chat-code">
            <p className="text-sm">Send this message to the app in a <span className="font-medium">direct message</span> in your chat. The code works once and ends <TimeAgo date={code.expiresAt} />.</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded-md border bg-background px-3 py-1.5 font-mono text-base tracking-wider" data-testid="chat-code-message">{code.message}</code>
              <CopyButton text={code.message} label="Copy" />
            </div>
          </div>
        )}
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-16 rounded-lg" aria-busy="true" aria-label="Loading your chat accounts" /> : links.length === 0 ? (
          <EmptyState icon={MessagesSquare} title="No chat account linked" size="compact">Get a link code, then send it to the chat app in a direct message.</EmptyState>
        ) : (
          <ul className="divide-y rounded-lg border" data-testid="chat-links">
            {links.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-4 px-4 py-3" data-link={l.id}>
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-medium">{l.displayName || 'Chat account'} <span className="font-normal text-muted-foreground">{l.platformTitle}</span></div>
                  <div className="text-sm text-muted-foreground">Linked <TimeAgo date={l.linkedAt} />{l.lastUsedAt && <> · last used <TimeAgo date={l.lastUsedAt} /></>}</div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => unlink(l.id, l.displayName || l.platformTitle)} aria-label={`Unlink ${l.displayName || l.platformTitle}`}><Unlink />Unlink</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  )
}

function ChatNotifications() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: PREFS_KEY, queryFn: () => api<ChatPrefs>('/v1/auth/notifications') })
  const [saving, setSaving] = useState<string | null>(null)
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-40 rounded-xl" aria-busy="true" aria-label="Loading your chat notifications" />
  const kinds = q.data.kinds.filter((k) => typeof k.chat === 'boolean')
  const toggle = async (id: string, on: boolean) => {
    setSaving(id)
    try {
      const next = await api<ChatPrefs>('/v1/auth/notifications', { method: 'PATCH', body: { chat: { [id]: on } } })
      qc.setQueryData(PREFS_KEY, next)
    } catch (e) { toastError(e) } finally { setSaving(null) }
  }
  return (
    <Section title="Direct messages" description="Which notifications the chat app also sends you, once you linked an account. Approvals come with Approve and Reject buttons. Your Inbox and your emails are not affected.">
      {kinds.length === 0 ? <p className="text-sm text-muted-foreground">None of your notifications can come by chat.</p> : (
        <ul className="divide-y" data-testid="chat-kinds">
          {kinds.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-4 py-2.5" data-kind={k.id}>
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor={`chat-kind-${k.id}`} className="text-sm font-medium">{k.label}</Label>
                <p className="text-sm text-muted-foreground">{k.description}</p>
              </div>
              <div className="flex items-center gap-2">
                {saving === k.id && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
                <Switch id={`chat-kind-${k.id}`} checked={!!k.chat} disabled={saving !== null} onCheckedChange={(v) => toggle(k.id, v)} data-testid={`chat-kind-${k.id}`} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
