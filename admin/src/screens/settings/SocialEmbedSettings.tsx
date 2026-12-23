// TES-388: the Meta app token Instagram and Facebook embeds use (write-only; sealed on the server with
// SEPARE_SECRET_KEY): the project's own in Settings › Media › Embeds and maps, the default for every project in Server
// admin › Site address (TES-971).
// API: GET|PATCH /v1/projects/:pid/embed/settings, GET|PATCH /v1/instance/embed/settings (src/media/embed-settings.ts).
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useProject } from '@/lib/project'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { PageHeader, SectionCard } from '@/components/app/layout'
import { SettingRow } from './shared'
import { toastError } from '@/lib/toast'
import { noAutofill } from '@/lib/autofill'

interface TokenState { set: boolean; hint: string | null; updatedAt: string | null }
interface ProjectView { meta: { project: TokenState; instance: TokenState; effective: 'project' | 'instance' | 'none' } }
interface InstanceView { meta: { instance: TokenState } }

const SOURCE: Record<ProjectView['meta']['effective'], string> = {
  project: 'This project’s token is used.',
  instance: 'The server’s default token is used.',
  none: 'No token: Instagram and Facebook are asked without one, at lower rate limits. If they refuse, add a token.',
}

function TokenForm({ id, label, state, onSave, saving }: { id: string; label: string; state: TokenState; onSave: (token: string | null) => Promise<unknown>; saving: boolean }) {
  const [value, setValue] = useState('')
  const save = async (token: string | null) => { try { await onSave(token); setValue('') } catch { /* shown as a toast */ } }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        {state.set ? <Badge variant="secondary">Set{state.hint ? ` ${state.hint}` : ''}</Badge> : <Badge variant="outline">Not set</Badge>}
      </div>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (value.trim()) save(value.trim()) }}>
          <Input id={id} type="password" {...noAutofill(true)} placeholder={state.set ? 'Replace with a new token' : '<app id>|<client token>'} value={value}
            onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1 font-mono text-xs" aria-label={label} />
          <div className="flex gap-2">
            <Button type="submit" variant="outline" disabled={saving || !value.trim()}>{saving ? <Loader2 className="animate-spin" /> : <KeyRound />}Save token</Button>
            {state.set && <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={saving} onClick={() => save(null)}><Trash2 />Remove</Button>}
          </div>
        </form>
    </div>
  )
}

/** What a token is for, the same on both screens. */
const ABOUT = <>Instagram and Facebook embeds work without a token, at lower rate limits. A token of a Meta app with oEmbed Read (<code className="text-xs">app id|client token</code>) lifts them. It is stored encrypted and never shown again.</>
const loadingToken = <div className="space-y-2" aria-busy="true"><Skeleton className="h-5 w-40" /><Skeleton className="h-9 w-full" /></div>

/** Saves a token (null removes it) and loads both views again: a project shows which of the two is used. */
function useSaveToken(send: (metaToken: string | null) => Promise<unknown>, what: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: send, onError: toastError,
    onSuccess: (_, t) => { toast.success(`${what} ${t ? 'saved' : 'removed'}`); void qc.invalidateQueries({ queryKey: ['embed-settings'] }) },
  })
}

export function SocialEmbedSettings() {
  const p = useProject()
  const admin = p.can('admin') && !p.project.archivedAt
  const q = useQuery({ queryKey: ['embed-settings', p.pid], queryFn: () => p.papi.get<ProjectView>('/embed/settings'), enabled: admin })
  const save = useSaveToken((metaToken) => p.papi.send('/embed/settings', { method: 'PATCH', body: { metaToken } }), 'Meta token')
  if (!admin) return null
  return (
    <section aria-labelledby="media-social" className="space-y-1" data-testid="social-embed-settings">
      <h2 id="media-social" className="text-base font-medium">Social embeds</h2>
      <SettingRow label="Meta app token" htmlFor="embed-meta-token" description={ABOUT}>
        {q.isLoading ? loadingToken : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : q.data && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground" data-testid="embed-token-source">{SOURCE[q.data.meta.effective]}</p>
              <TokenForm id="embed-meta-token" label="This project" state={q.data.meta.project} saving={save.isPending} onSave={(t) => save.mutateAsync(t)} />
            </div>
          )}
      </SettingRow>
    </section>
  )
}

/** Server admin › Site address › Social embeds (TES-971): the token of every project without its own. */
export function InstanceSocialEmbedPanel() {
  const q = useQuery({ queryKey: ['embed-settings', 'instance'], queryFn: () => api<InstanceView>('/v1/instance/embed/settings') })
  const save = useSaveToken((metaToken) => api('/v1/instance/embed/settings', { method: 'PATCH', body: { metaToken } }), 'Default Meta token')
  return (
    <>
      <PageHeader title="Social embeds" description="The Meta app token for Instagram and Facebook posts in every project that has no token of its own." />
      <div data-testid="instance-social-embeds">
        <SectionCard title="Meta app token" description={ABOUT}>
          {q.isLoading ? loadingToken : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
            : q.data && <TokenForm id="embed-meta-token-instance" label="Default for every project" state={q.data.meta.instance} saving={save.isPending} onSave={(t) => save.mutateAsync(t)} />}
        </SectionCard>
      </div>
    </>
  )
}
