// TES-835: the two-factor policy of a level and who lacks it, the same card in Server admin › Sign-in methods,
// Organization settings › Two-factor and Project settings › Members.
//   TwoFactorPolicyCard  require it (everyone here, or some roles), the grace period, Save with a preview of who is
//                        affected (the server's dry run), the counts, and the people without it: Remind everyone, a
//                        selection with Remind selected (TES-846), and one person from the row's menu.
//   TwoFactorChip        the members lists' chip: only the exception ("2FA off", "2FA: 4 days left"), in
//                        their Status column (MemberStatusCell, TES-846).
//   useTwoFactorReminder Send a reminder to some people or to everyone here without it.
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Mail, MoreHorizontal, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { ago } from '@/lib/time'
import { deadlineDate, levelBase, twoFactorApi, twoFactorChip, twoFactorKey, type PolicyLevel, type TwoFactorLevelView, type TwoFactorPerson, type TwoFactorState } from '@/lib/two-factor'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, SectionCard } from '@/components/app/layout'
import { ErrorState } from '@/components/app/common'
import { SaveBar } from '@/components/app/SaveBar'
import { ACCOUNT_STATUS, StatusChip, ToneBadge } from '@/components/app/ToneBadge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PersonCell } from '@/components/app/UserAvatar'
import { confirmDialog } from '@/components/app/confirm'

const WHERE: Record<PolicyLevel, string> = { instance: 'on this server', organization: 'in this organization', project: 'in this project' }

export function TwoFactorChip({ member, className }: { member: { twoFactor?: boolean; twoFactorRequired?: { state: TwoFactorState; deadline: string | null } }; className?: string }) {
  const c = twoFactorChip(member)
  if (!c) return null
  return <ToneBadge tone={c.tone} title={c.title} className={className} data-testid="two-factor-chip">{c.label}</ToneBadge>
}

/** TES-846: a members list's Status cell: the account's status and, for admins, the two-factor exception next to it. */
export function MemberStatusCell({ member }: { member: { status?: string; twoFactor?: boolean; twoFactorRequired?: { state: TwoFactorState; deadline: string | null } } }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="member-status">
      <StatusChip status={member.status ?? 'active'} map={ACCOUNT_STATUS} />
      <TwoFactorChip member={member} />
    </div>
  )
}

/** The members lists' "Two-factor: on / off" filter, kept in the URL (?twoFactor=on|off). */
export function useTwoFactorFilter(): ['on' | 'off' | undefined, (v: 'on' | 'off' | undefined) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get('twoFactor')
  const value = raw === 'on' || raw === 'off' ? raw : undefined
  const set = (v: 'on' | 'off' | undefined) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('twoFactor', v); else n.delete('twoFactor'); n.delete('page'); return n }, { replace: true })
  return [value, set]
}

export function TwoFactorFilter({ value, onChange }: { value: 'on' | 'off' | undefined; onChange: (v: 'on' | 'off' | undefined) => void }) {
  return (
    <Select value={value ?? 'all'} onValueChange={(v) => onChange(v === 'all' ? undefined : (v as 'on' | 'off'))}>
      <SelectTrigger size="sm" className="w-40" aria-label="Filter by two-factor authentication" data-testid="two-factor-filter"><SelectValue>{value === 'on' ? 'Two-factor: on' : value === 'off' ? 'Two-factor: off' : 'Two-factor: any'}</SelectValue></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">Two-factor: any</SelectItem>
        <SelectItem value="on">Two-factor: on</SelectItem>
        <SelectItem value="off">Two-factor: off</SelectItem>
      </SelectContent>
    </Select>
  )
}

/** Send a reminder (to the people named, or to everyone here without two-factor authentication when `userIds` is left out). */
export function useTwoFactorReminder(level: PolicyLevel, id?: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (userIds?: string[]) => twoFactorApi.remind(levelBase(level, id), userIds ? { userIds } : {}),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: twoFactorKey(level, id) })
      const recent = r.skipped.filter((s) => s.reason === 'reminded_recently').length
      if (r.sent.length) toast.success(`Reminder sent to ${r.sent.length === 1 ? r.sent[0].email : `${r.sent.length} people`}`, recent ? { description: `${recent} reminded in the last day were skipped.` } : undefined)
      else toast.info(recent ? 'Already reminded in the last day' : 'Nobody to remind', { description: recent ? 'Each person gets at most one reminder a day.' : 'Everyone here has two-factor authentication on.' })
    },
    onError: toastError,
  })
}

interface Draft { required: boolean; everyone: boolean; roles: string[]; graceDays: string }
const draftOf = (v: TwoFactorLevelView): Draft => ({ required: v.policy.required, everyone: !v.policy.roles, roles: v.policy.roles ?? [], graceDays: String(v.policy.graceDays) })
const same = (a: Draft, b: Draft) => a.required === b.required && (!a.required || (a.everyone === b.everyone && (a.everyone || [...a.roles].sort().join() === [...b.roles].sort().join()) && a.graceDays === b.graceDays))

export function TwoFactorPolicyCard({ level, id, canManage, peopleTo, title = 'Two-factor authentication', description }: {
  level: PolicyLevel; id?: string | null; canManage: boolean; /** Another page lists the people without it: the count links there. Without it the card lists them. */ peopleTo?: string; /** "Policy" under a page header that already names it */ title?: string
  /** TES-846: null under a page header that already says what the policy does. */ description?: string | null
}) {
  const qc = useQueryClient()
  const base = levelBase(level, id)
  const q = useQuery({ queryKey: twoFactorKey(level, id), queryFn: () => twoFactorApi.level(base) })
  const v = q.data
  const [draft, setDraft] = useState<Draft | null>(null)
  useEffect(() => { if (v) setDraft(draftOf(v)) }, [v])
  const [preview, setPreview] = useState<TwoFactorLevelView | null>(null)
  const [saving, setSaving] = useState(false)
  const remind = useTwoFactorReminder(level, id)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v || !draft) return <div aria-busy="true" aria-label="Loading two-factor authentication"><Skeleton className="h-56" /></div>
  const dirty = !same(draft, draftOf(v))
  const days = Number(draft.graceDays)
  const invalid = draft.required && ((!draft.everyone && !draft.roles.length) || !/^\d+$/.test(draft.graceDays) || days > 90)
  const body = () => (draft.required ? { required: true, roles: draft.everyone ? null : draft.roles, graceDays: days } : { required: false })
  const save = async () => {
    setSaving(true)
    try {
      if (!draft.required) {
        if (await confirmDialog({ title: 'Stop requiring two-factor authentication?', description: `People ${WHERE[level]} may then sign in without it (unless another policy requires it). Those who have it keep it.`, confirmLabel: 'Stop requiring' })) {
          qc.setQueryData(twoFactorKey(level, id), await twoFactorApi.change(base, body())); toast.success('Two-factor authentication is no longer required')
        }
        return
      }
      setPreview(await twoFactorApi.change(base, { ...body(), dryRun: true }))
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  const confirm = async () => {
    const wasRequired = !!v?.policy.required
    setSaving(true)
    try {
      const r = await twoFactorApi.change(base, body())
      qc.setQueryData(twoFactorKey(level, id), r); setPreview(null)
      void qc.invalidateQueries({ queryKey: ['me'] })
      const n = r.counts.coveredOff, who = n === 1 ? '1 person' : `${n} people`
      toast.success(wasRequired ? 'Two-factor policy saved' : 'Two-factor authentication is required', { description: !n ? 'Everyone it covers has it already.'
        : r.counts.overdue ? `${who} without it ${n === 1 ? 'sets' : 'set'} it up at their next sign-in${r.counts.overdue < n ? ' or within the grace period' : ''}.`
        : `${who} without it ${n === 1 ? 'has' : 'have'} until the deadline to set it up.` })
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  const c = v.counts
  const missing = v.people
  const chosen = missing.filter((p) => picked.has(p.id))
  const remindSome = (ids: string[]) => remind.mutate(ids, { onSuccess: () => setPicked((s) => new Set([...s].filter((x) => !ids.includes(x)))) })
  const allPicked = missing.length > 0 && chosen.length === missing.length
  const toggleRole = (r: string, on: boolean) => setDraft({ ...draft, roles: on ? [...draft.roles, r] : draft.roles.filter((x) => x !== r) })
  const ro = !canManage
  return (
    <div className="space-y-6">
      <SectionCard title={title} id={`two-factor-${level}`}
        description={description === null ? undefined : description ?? `Require people ${WHERE[level]} to sign in with an authenticator app. When several policies apply, the strictest wins.`}
        footer={canManage && <SaveBar variant="inline" dirty={dirty} saving={saving} disabled={invalid} onSave={() => void save()} onReset={() => setDraft(draftOf(v))} label={draft.required ? 'Review and save' : 'Save'} testId="two-factor-save" />}>
        <div className="space-y-5" data-testid="two-factor-policy">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor={`tf-required-${level}`} className="text-sm font-medium">Require two-factor authentication</Label>
              <p className="text-sm text-muted-foreground">{v.policy.required && v.policy.since ? `Required since ${deadlineDate(v.policy.since)}.` : 'Off: people choose for themselves in Account › Security.'}
                {v.policy.demo && <span data-testid="two-factor-demo"> The demo's policy: its grace period starts again every {Math.max(1, Math.floor(v.policy.graceDays / 3))} days, so nobody is locked out. Saving it makes it an ordinary policy.</span>}</p>
            </div>
            <Switch id={`tf-required-${level}`} checked={draft.required} disabled={ro} onCheckedChange={(on) => setDraft({ ...draft, required: on })} data-testid="two-factor-required-switch" />
          </div>
          {draft.required && (
            <>
              <fieldset className="space-y-2" disabled={ro}>
                <legend className="text-sm font-medium">Who</legend>
                <RadioGroup value={draft.everyone ? 'all' : 'roles'} onValueChange={(x) => setDraft({ ...draft, everyone: x === 'all' })} className="gap-2">
                  <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" />Everyone {WHERE[level]}</label>
                  <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="roles" />Only these roles</label>
                </RadioGroup>
                {!draft.everyone && (
                  <div className="ml-6 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3" data-testid="two-factor-roles">
                    {v.roleOptions.map((r) => (
                      <label key={r.id} className="flex items-center gap-2 text-sm"><Checkbox checked={draft.roles.includes(r.id)} onCheckedChange={(on) => toggleRole(r.id, on === true)} /><span className="truncate">{r.name.charAt(0).toUpperCase() + r.name.slice(1)}</span></label>
                    ))}
                    {!draft.roles.length && <p className={cn('col-span-full text-xs', TONE_TEXT.warn)}>Pick at least one role.</p>}
                  </div>
                )}
              </fieldset>
              <div className="space-y-1.5">
                <Label htmlFor={`tf-grace-${level}`}>Days to set it up</Label>
                <Input id={`tf-grace-${level}`} type="number" min={0} max={90} className="w-28" value={draft.graceDays} disabled={ro} onChange={(e) => setDraft({ ...draft, graceDays: e.target.value })} data-testid="two-factor-grace" />
                <p className="text-xs text-muted-foreground" title="Until then people are reminded after sign-in. Someone who joins later gets the same number of days. Agent tokens and connected apps they have keep working, but they cannot add new ones until they set it up.">0 to 90 days. Then sign-in goes straight to the setup.</p>
              </div>
            </>
          )}
          <p className="text-sm" data-testid="two-factor-counts">
            <strong className="font-semibold">{c.twoFactorOn} of {c.people}</strong> {c.people === 1 ? 'person has' : 'people have'} two-factor authentication on.
            {c.coveredOff > 0 && <> {!peopleTo
              ? <strong className="font-semibold">{c.coveredOff} without it</strong>
              : <Link to={peopleTo} className="font-semibold underline underline-offset-4 hover:text-foreground" data-testid="two-factor-off-link">{c.coveredOff} without it</Link>} {c.coveredOff === 1 ? 'is' : 'are'} required to set it up{c.overdue ? `, ${c.overdue} past the deadline` : ''}.</>}
          </p>
        </div>
      </SectionCard>

      {!peopleTo && (
        <SectionCard title="Without two-factor authentication" description="People here who have not set it up yet. A reminder is an email that links to Account › Security; each person gets at most one a day."
          actions={canManage && missing.length > 0 && <Button size="sm" variant="outline" disabled={remind.isPending} onClick={() => remind.mutate(undefined)} data-testid="two-factor-remind-all">{remind.isPending && remind.variables === undefined ? <Loader2 className="animate-spin" /> : <Mail />}Remind everyone</Button>}
          bodyClassName="p-0 sm:p-0">
          {!missing.length ? (
            <EmptyState icon={ShieldCheck} title="Everyone has two-factor authentication on" size="compact" className="m-4" />
          ) : (
            <>
              {canManage && (
                // TES-846: one action for the people ticked; one person is also in the row's menu.
                <div role="region" aria-label="Selection" className="flex min-h-11 flex-wrap items-center gap-3 border-b bg-muted/30 px-4 py-1.5 text-sm sm:px-5" data-testid="two-factor-selection">
                  <label className="flex items-center gap-2.5">
                    <Checkbox checked={allPicked ? true : chosen.length ? 'indeterminate' : false} onCheckedChange={(on) => setPicked(on === true ? new Set(missing.map((p) => p.id)) : new Set())} aria-label="Select everyone listed" data-testid="two-factor-select-all" />
                    <span className="text-muted-foreground">{chosen.length ? `${chosen.length} selected` : `${missing.length} ${missing.length === 1 ? 'person' : 'people'}`}</span>
                  </label>
                  {chosen.length > 0 && (
                    <div className="ml-auto flex items-center gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
                      <Button size="sm" disabled={remind.isPending} onClick={() => remindSome(chosen.map((p) => p.id))} data-testid="two-factor-remind-selected">
                        {remind.isPending && (remind.variables?.length ?? 0) > 1 ? <Loader2 className="animate-spin" /> : <Mail />}Remind {chosen.length === 1 ? '1 person' : `${chosen.length} people`}
                      </Button>
                    </div>
                  )}
                </div>
              )}
              <ul className="divide-y" data-testid="two-factor-people">
                {missing.map((p) => <PersonRow key={p.id} p={p} canManage={canManage} picked={picked.has(p.id)} onPick={(on) => setPicked((s) => { const n = new Set(s); if (on) n.add(p.id); else n.delete(p.id); return n })}
                  busy={remind.isPending && remind.variables?.length === 1 && remind.variables[0] === p.id} onRemind={() => remindSome([p.id])} />)}
                {v.truncated && <li className="px-4 py-3 text-xs text-muted-foreground sm:px-5">Only the first 1000 are listed.</li>}
              </ul>
            </>
          )}
        </SectionCard>
      )}

      <Dialog open={!!preview} onOpenChange={(o) => { if (!o) setPreview(null) }}>
        <DialogContent className="sm:max-w-lg" data-testid="two-factor-preview">
          <DialogHeader>
            <DialogTitle>{v.policy.required ? 'Save the two-factor policy?' : 'Require two-factor authentication?'}</DialogTitle>
            <DialogDescription>{preview && (preview.counts.coveredOff
              ? <><strong className="font-semibold text-foreground">{preview.counts.coveredOff} {preview.counts.coveredOff === 1 ? 'person' : 'people'}</strong> without it will be asked to set it up{preview.policy.graceDays ? <> within <strong className="font-semibold text-foreground">{preview.policy.graceDays} day{preview.policy.graceDays === 1 ? '' : 's'}</strong>. Each deadline is below.</> : <> <strong className="font-semibold text-foreground">at their next sign-in</strong>.</>}</>
              : 'Everyone it covers has it already: nobody is asked to do anything now.')}</DialogDescription>
          </DialogHeader>
          {preview && preview.counts.coveredOff > 0 && (
            <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border text-sm">
              {preview.people.filter((p) => p.covered).map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="min-w-0 truncate">{p.name || p.email}<span className="ml-1.5 text-muted-foreground">{p.name ? p.email : ''}</span></span>
                  <span className="shrink-0 text-xs text-muted-foreground">{p.state === 'overdue' ? 'at next sign-in' : `by ${deadlineDate(p.deadline)}`}</span>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreview(null)}>Cancel</Button>
            <Button onClick={() => void confirm()} disabled={saving} data-testid="two-factor-confirm">{saving && <Loader2 className="animate-spin" />}{v.policy.required ? 'Save policy' : 'Require two-factor authentication'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function PersonRow({ p, canManage, picked, onPick, busy, onRemind }: { p: TwoFactorPerson; canManage: boolean; picked: boolean; onPick: (on: boolean) => void; busy: boolean; onRemind: () => void }) {
  return (
    <li className="flex items-center gap-3 px-4 py-2.5 sm:px-5" data-testid="two-factor-person">
      {canManage && <Checkbox checked={picked} onCheckedChange={(on) => onPick(on === true)} aria-label={`Select ${p.name || p.email}`} />}
      <div className="min-w-0 flex-1"><PersonCell name={p.name} email={p.email} /></div>
      {p.covered && <TwoFactorChip member={{ twoFactor: false, twoFactorRequired: { state: p.state, deadline: p.deadline } }} className="shrink-0" />}
      <span className="hidden w-32 shrink-0 text-right text-xs text-muted-foreground md:inline">{p.remindedAt ? `Reminded ${ago(p.remindedAt)}` : 'Not reminded'}</span>
      {canManage && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Actions for ${p.email}`} data-testid="two-factor-person-menu">{busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onRemind} data-testid="two-factor-remind-one"><Mail />Send a reminder</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  )
}

/** True when an error is the server's "a policy requires two-factor authentication first" (agent tokens, app connections). */
export const isTwoFactorRequired = (e: unknown) => e instanceof ApiError && e.code === 'two_factor_required'
