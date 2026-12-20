// TES-483: the account part of a profile (the profiles module): picture, display name, title, pronouns, bio and links,
// each with its audience. Account › Profile edits your own; Server admin › Users › a user › Profile lets an instance admin
// edit anyone's. The project part (public on a website, custom fields) is edited in each project.
// TES-513: the fields are grouped (Identity, Contact and links), "Who sees this?" is explained once above them
// and every field's picker names the audience in plain words; one Save with the unsaved state and Discard; the
// projects where the profile has a project part are listed under the form. Language and time zone are gone.
// TES-825: one audience for the profile with "Customise per field"; on Account › Profile the account's name and email
// are in the same card and saved with the same Save (the profile's own display name only when set or asked for).
// 2026-12-20: a settings layout: each group is a row with its title on the left and its fields on the right (stacked below
// lg), the picture first, the job title and pronouns side by side, one field width, About split from Identity.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FolderKanban, Globe, Loader2, Lock, Plus, Trash2, Upload, Users } from 'lucide-react'
import { toast } from 'sonner'
import { AUDIENCES, BASIC_FIELDS, BASIC_LABEL, NEVER_PUBLIC, accountProfileKey, audienceText, issuesOf, profilesApi, type AccountProfile, type Audience, type AudienceText, type BasicData, type BasicField, type ProfileIssue, type ProfileLink } from '@/lib/profiles'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ErrorState } from '@/components/app/common'
import { SectionCard, SettingsGroup } from '@/components/app/layout'
import { cn } from '@/lib/utils'
import { SaveBar } from '@/components/app/SaveBar'
import { UserAvatar } from '@/components/app/UserAvatar'
import { ProfileVisibilityBadge } from './ProfileVisibility' // TES-824

export const AUDIENCE_ICON = { public: Globe, members: Users, private: Lock } as const
const MAX_LINKS = 12
const BIO_MAX = 2000
/** The field on the left, "Who sees it" on the right; stacked on phones. */
const ROW = 'grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_13.5rem] sm:items-start'

/**
 * Who sees a field. The trigger names the audience in plain words; each option says who that is. The stored values
 * are `public`, `members` and `private`.
 */
export function AudienceSelect({ value, onChange, field, name, text, disabled, className, options = AUDIENCES }: {
  value: Audience; onChange: (v: Audience) => void
  /** The field's label, for the accessible name */ field: string
  /** The field's key */ name: string
  text: Record<Audience, AudienceText>; disabled?: boolean; className?: string
  /** The audiences offered (contact details: never `public`). */ options?: readonly Audience[]
}) {
  const Icon = AUDIENCE_ICON[value]
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Audience)} disabled={disabled}>
      <SelectTrigger size="sm" className={cn('w-full', className)} aria-label={`Who sees ${field}`} title={text[value].hint} data-testid={`audience-${name}`} data-audience={value}>
        <SelectValue><span className="flex min-w-0 items-center gap-1.5"><Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate">{text[value].label}</span></span></SelectValue>
      </SelectTrigger>
      <SelectContent align="end" className="max-w-[min(22rem,calc(100vw-2rem))]">
        {options.map((a) => {
          const I = AUDIENCE_ICON[a]
          return (
            <SelectItem key={a} value={a} className="items-start py-2 *:[span]:last:items-start" data-testid={`audience-option-${a}`}>
              <I className="mt-0.5" aria-hidden />
              <span className="flex min-w-0 flex-col gap-0.5"><span className="font-medium">{text[a].label}</span><span className="text-xs whitespace-normal text-muted-foreground">{text[a].hint}</span></span>
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}

/** The picker with its caption and, under it, what the choice does in a few words. */
function WhoSees({ value, onChange, field, name, text, disabled }: { value: Audience; onChange: (v: Audience) => void; field: BasicField; name: string; text: Record<Audience, AudienceText>; disabled?: boolean }) {
  return (
    <div className="min-w-0 space-y-2">
      <div className="text-sm leading-none font-medium text-muted-foreground" aria-hidden>Who sees it</div>
      <AudienceSelect value={value} onChange={onChange} field={`the ${BASIC_LABEL[field].toLowerCase()}`} name={name} text={text} disabled={disabled} options={NEVER_PUBLIC.has(field) ? AUDIENCES.filter((a) => a !== 'public') : AUDIENCES} />
      <p className="text-xs text-muted-foreground" data-testid={`audience-${name}-effect`}>{text[value].effect}</p>
    </div>
  )
}

function Row({ label, htmlFor, audience, error, hint, children }: { label: string; htmlFor?: string; audience: ReactNode; error?: ProfileIssue[]; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className={audience ? ROW : 'min-w-0'}>
      <div className="min-w-0 space-y-2">
        {htmlFor ? <Label htmlFor={htmlFor}>{label}</Label> : <div className="text-sm leading-none font-medium">{label}</div>}
        {children}
        {hint && !error?.length && <p className="text-xs text-muted-foreground">{hint}</p>}
        {error?.map((e, i) => <p key={i} role="alert" className="text-xs text-destructive">{e.message}{e.hint ? `. ${e.hint}` : ''}</p>)}
      </div>
      {audience}
    </div>
  )
}

type ProjectPart = NonNullable<AccountProfile['projects']>[number]

/** The fields one audience covers: the profile itself. Pronouns and the phone keep their own (more private) defaults. */
const CORE: BasicField[] = ['displayName', 'avatar', 'title', 'bio', 'links']
/** The audience most of the core fields have (the first of the most common, in the order public, members, private). */
export function mainAudience(vis: Record<BasicField, Audience>): Audience {
  const count = (a: Audience) => CORE.filter((f) => vis[f] === a).length
  return AUDIENCES.reduce((best, a) => (count(a) > count(best) ? a : best), AUDIENCES[0])
}

/**
 * TES-825 "Who sees this?": one audience for the profile, the fields that differ from it in a line, and Customise for a
 * picker per field. Under it, what the websites of the person's projects show today.
 */
function AudienceBlock({ text, self, projects, vis, setVis, customise, onCustomise, disabled }: {
  text: Record<Audience, AudienceText>; self: boolean; projects: ProjectPart[]
  vis: Record<BasicField, Audience>; setVis: (v: Record<BasicField, Audience>) => void
  customise: boolean; onCustomise: () => void; disabled?: boolean
}) {
  const id = useId()
  const main = mainAudience(vis)
  const others = BASIC_FIELDS.filter((f) => vis[f] !== main)
  const publicIn = projects.filter((p) => p.public)
  const [your, You] = self ? ['your', 'Your'] : ['their', 'Their']
  const names = publicIn.slice(0, 3).map((p) => p.name).join(', ') + (publicIn.length > 3 ? ` and ${publicIn.length - 3} more` : '')
  const choose = (a: Audience) => setVis({ ...vis, ...Object.fromEntries(CORE.map((f) => [f, a])) })
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-lg border bg-muted/40 p-4" data-testid="audience-legend">
      <div className="space-y-0.5">
        <h3 id={id} className="text-sm font-semibold">Who sees this?</h3>
        <p className="text-sm text-muted-foreground">{self ? 'You choose' : 'They choose (and you, as an instance admin)'} who sees {your} profile. An email address is never part of a profile.</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <AudienceSelect value={main} onChange={choose} field={`${your} profile`} name="profile" text={text} disabled={disabled} className="w-auto min-w-56 bg-background" />
        <span className="text-xs text-muted-foreground">{text[main].effect}</span>
        {!customise && <Button type="button" variant="link" size="sm" className="ml-auto h-auto px-0" onClick={onCustomise} disabled={disabled} data-testid="audience-customise">Customise per field</Button>}
      </div>
      {!customise && others.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="audience-exceptions">Except {others.map((f, i) => <span key={f}>{i ? ', ' : ''}{BASIC_LABEL[f].toLowerCase()}: <span className="text-foreground">{text[vis[f]].label}</span></span>)}.</p>
      )}
      <p className="border-t pt-3 text-xs text-muted-foreground" data-testid="audience-preview" data-public={publicIn.length}>
        {publicIn.length > 0 ? <>{You} profile is public in <span className="font-medium text-foreground">{names}</span>: {publicIn.length === 1 ? 'its' : 'their'} websites may show the fields set to Everyone, for example on {self ? 'your' : 'an'} author page.</>
          : projects.length > 0 ? <>{You} profile is not public in any project yet, so websites show nothing, whatever is chosen here. It is switched on per project, under “In {your} projects”.</>
          : <>No project of {self ? 'yours' : 'theirs'} uses profiles yet, so websites show nothing. The fields set to Everyone are ready for when one does.</>}
      </p>
    </section>
  )
}

/**
 * The form. `uid` is a user id or "me"; `self` says whose words to use ("your team" or "their team"). `accountName` is
 * the name of the account (the display name's placeholder). Loads its own data; `onSaved` runs after a successful save
 * (the caller refreshes what shows the name or picture).
 */
export function AccountProfileForm({ uid, self = uid === 'me', accountName, onSaved, account }: { uid: string; self?: boolean; accountName?: string; onSaved?: () => void
  /** TES-825 (Account › Profile): the account's name and email in the same card, saved with the same Save. */ account?: AccountSlot }) {
  const q = useQuery({ queryKey: accountProfileKey(uid), queryFn: () => profilesApi.account(uid) })
  if (q.error) return <SectionCard title="Profile"><ErrorState error={q.error} onRetry={() => q.refetch()} /></SectionCard>
  if (!q.data) return <SectionCard title="Profile"><div className="space-y-4" aria-busy="true" aria-label="Loading the profile"><Skeleton className="h-28" /><Skeleton className="h-16" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div></SectionCard>
  return <Loaded key={q.data.profile._id} uid={uid} self={self} data={q.data} accountName={accountName} onSaved={onSaved} account={account} />
}

/** The account's own name and email, given by Account › Profile: shown first, saved before the profile. */
export interface AccountSlot { /** the name in parts */ names: ReactNode; /** the sign-in email */ email: ReactNode; dirty: boolean; busy: boolean; reset: () => void; save: (quiet?: boolean) => Promise<boolean> }

function Loaded({ uid, self, data, accountName, onSaved, account }: { uid: string; self: boolean; data: AccountProfile; accountName?: string; onSaved?: () => void; account?: AccountSlot }) {
  const qc = useQueryClient()
  const id = useId()
  const edit = data.edit
  const canEdit = !!edit?.can.account
  const text = useMemo(() => audienceText(self), [self])
  const [basic, setBasic] = useState<BasicData>(edit?.basic ?? {})
  const [links, setLinks] = useState<ProfileLink[]>(edit?.basic.links ?? [])
  const [vis, setVis] = useState<Record<BasicField, Audience>>(edit?.visibility ?? ({} as Record<BasicField, Audience>))
  const [issues, setIssues] = useState<Map<string, ProfileIssue[]>>(new Map())
  const [busy, setBusy] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const text4 = (b: BasicData) => ({ displayName: b.displayName ?? '', title: b.title ?? '', bio: b.bio ?? '', pronouns: b.pronouns ?? '', phone: b.phone ?? '' })
  const saved = useMemo(() => JSON.stringify({ b: text4(edit?.basic ?? {}), l: edit?.basic.links ?? [], v: edit?.visibility }), [edit])
  const profileDirty = JSON.stringify({ b: text4(basic), l: links, v: vis }) !== saved
  const dirty = profileDirty || !!account?.dirty
  // TES-825: one audience for the profile; a picker per field only after Customise (open when the fields already differ).
  const [customise, setCustomise] = useState(() => !!edit && new Set(CORE.map((f) => edit.visibility[f])).size > 1)
  // With the account's name in the card, the profile's own display name shows only when it is set or asked for.
  const [otherName, setOtherName] = useState(() => !account || !!edit?.basic.displayName)
  const reset = () => { account?.reset(); if (!edit) return; setBasic(edit.basic); setLinks(edit.basic.links ?? []); setVis(edit.visibility); setIssues(new Map()) }
  // After a save the server's values come back (trimmed text, a link label from its host): show those.
  // A new picture changes nothing here, so unsaved text survives an upload.
  useEffect(reset, [saved])

  const reload = () => { qc.invalidateQueries({ queryKey: accountProfileKey(uid) }); qc.invalidateQueries({ queryKey: ['profiles'] }); onSaved?.() }
  const set = (k: keyof BasicData, v: string) => setBasic((b) => ({ ...b, [k]: v }))
  const audience = (f: BasicField) => customise && <WhoSees value={vis[f]} onChange={(v) => setVis((x) => ({ ...x, [f]: v }))} field={f} name={f} text={text} disabled={!canEdit} />

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      if (account?.dirty && !(await account.save(true))) return
      if (!profileDirty) { toast.success('Profile saved'); return }
      // Empty strings clear a field; link rows without an address are dropped.
      const patch = { ...text4(basic), links: links.filter((l) => l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() })), visibility: vis }
      await profilesApi.updateAccount(uid, patch)
      setIssues(new Map())
      toast.success('Profile saved')
      reload()
    } catch (err) {
      const found = issuesOf(err)
      setIssues(found)
      if (found.size) toast.error('Check the marked fields'); else toastError(err)
    } finally { setBusy(false) }
  }
  const upload = async (f: File | undefined) => {
    if (!f) return
    setAvatarBusy(true)
    try { await profilesApi.setAvatar(uid, f); toast.success('Picture updated'); reload() } catch (err) { toastError(err) } finally { setAvatarBusy(false); if (file.current) file.current.value = '' }
  }
  const removeAvatar = async () => {
    setAvatarBusy(true)
    try { await profilesApi.removeAvatar(uid); toast.success('Picture removed'); reload() } catch (err) { toastError(err) } finally { setAvatarBusy(false) }
  }
  const name = data.profile.name ?? accountName ?? ''
  const linkIssues = [...issues.entries()].filter(([p]) => p.startsWith('links')).flatMap(([, v]) => v)
  const projects = data.projects ?? []
  const your = self ? 'your' : 'their'

  if (!edit) return null
  return (
    <>
      <form onSubmit={save} data-testid="profile-form" noValidate>
        <SectionCard title="Profile" description={self ? 'What other people see about you, the same in every project.' : 'What this person shares about themselves, the same in every project.'}
          footer={canEdit && <SaveBar variant="inline" dirty={dirty} saving={busy || !!account?.busy} onReset={reset} resetLabel="Discard" label="Save profile" saveTestId="profile-save" />}>
          <div className="space-y-6">
            <SettingsGroup title="Identity" wide={customise} description={`Who ${self ? 'you are' : 'they are'}: on an author page, in bylines and for the team.`}>
              <div className={customise ? ROW : 'min-w-0'}>
                <div className="flex min-w-0 flex-wrap items-center gap-4">
                  <UserAvatar name={name} src={edit.avatar?.url} className="size-20 ring-1 ring-border" fallbackClassName="text-xl" data-testid="profile-avatar" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="text-sm leading-none font-medium">Picture</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => upload(e.target.files?.[0])} data-testid="profile-avatar-input" />
                      {canEdit && <Button type="button" variant="outline" size="sm" disabled={avatarBusy} onClick={() => file.current?.click()}>{avatarBusy ? <Loader2 className="animate-spin" /> : <Upload />}{edit.avatar ? 'Change picture' : 'Upload a picture'}</Button>}
                      {canEdit && edit.avatar && <Button type="button" variant="ghost" size="sm" disabled={avatarBusy} onClick={removeAvatar}><Trash2 />Remove</Button>}
                    </div>
                    <p className="text-xs text-muted-foreground">A square picture works best. PNG, JPEG or WebP, up to 5 MB. Saved at once.</p>
                  </div>
                </div>
                {audience('avatar')}
              </div>
              {account?.names}
              {otherName ? (
                <Row label={account ? 'Name on your profile' : 'Display name'} htmlFor={`${id}-name`} audience={audience('displayName')} error={issues.get('displayName')} hint={`The name on ${your} profile. Empty: the account name.`}>
                  <Input id={`${id}-name`} value={basic.displayName ?? ''} onChange={(e) => set('displayName', e.target.value)} placeholder={accountName} maxLength={120} disabled={!canEdit} autoComplete="off" />
                </Row>
              ) : canEdit && (
                <Button type="button" variant="link" size="sm" className="-mt-2 h-auto self-start px-0" onClick={() => setOtherName(true)} data-testid="profile-other-name">Use another name on your profile</Button>
              )}
              {account?.email}
            </SettingsGroup>

            <SettingsGroup divided title="About" wide={customise} description={`What ${self ? 'you do' : 'they do'}, in a few words: shown next to ${your} name.`}>
              <div className={cn(!customise && 'grid gap-5 sm:grid-cols-[minmax(0,1fr)_12rem]', customise && 'space-y-5')}>
              <Row label={BASIC_LABEL.title} htmlFor={`${id}-title`} audience={audience('title')} error={issues.get('title')}>
                <Input id={`${id}-title`} value={basic.title ?? ''} onChange={(e) => set('title', e.target.value)} placeholder="Managing editor" maxLength={120} disabled={!canEdit} />
              </Row>
              <Row label="Pronouns" htmlFor={`${id}-pronouns`} audience={audience('pronouns')} error={issues.get('pronouns')}>
                <Input id={`${id}-pronouns`} value={basic.pronouns ?? ''} onChange={(e) => set('pronouns', e.target.value)} placeholder="she/her" maxLength={40} disabled={!canEdit} className={cn(customise && 'sm:max-w-56')} />
              </Row>
              </div>
              <Row label="Bio" htmlFor={`${id}-bio`} audience={audience('bio')} error={issues.get('bio')} hint={`${(basic.bio ?? '').length.toLocaleString('en')} of ${BIO_MAX.toLocaleString('en')} characters. Plain text.`}>
                <Textarea id={`${id}-bio`} value={basic.bio ?? ''} onChange={(e) => set('bio', e.target.value)} placeholder="A few sentences about the work." maxLength={BIO_MAX} disabled={!canEdit} className="max-h-80 min-h-28" />
              </Row>
            </SettingsGroup>

            <SettingsGroup divided title="Contact and links" wide={customise} description={`How to reach ${self ? 'you' : 'them'}, and where to find ${self ? 'you' : 'them'}: a website, social profiles, a portfolio. One audience for all the links.`}>
              <Row label="Phone" htmlFor={`${id}-phone`} audience={audience('phone')} error={issues.get('phone')} hint="Never on a website. Digits, spaces and + - ( ) . /">
                <Input id={`${id}-phone`} value={basic.phone ?? ''} onChange={(e) => set('phone', e.target.value)} placeholder="+421 2 5550 0101" maxLength={40} disabled={!canEdit} type="tel" inputMode="tel" autoComplete="off" className="sm:max-w-64" data-testid="profile-phone" />
              </Row>
              <Row label="Links" audience={audience('links')} error={linkIssues}>
                {links.length > 0 && (
                  <ul className="space-y-2" data-testid="profile-links">
                    {links.map((l, i) => (
                      <li key={i} className="flex min-w-0 flex-wrap items-center gap-2 lg:flex-nowrap">
                        <Input value={l.label} onChange={(e) => setLinks((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} placeholder="Label" aria-label={`Label of link ${i + 1}`} maxLength={60} disabled={!canEdit} className="min-w-0 basis-full lg:basis-36" />
                        <Input value={l.url} onChange={(e) => setLinks((x) => x.map((y, j) => (j === i ? { ...y, url: e.target.value } : y)))} placeholder="https://example.com" aria-label={`Address of link ${i + 1}`} type="url" inputMode="url" disabled={!canEdit} className="min-w-0 flex-1" />
                        {canEdit && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove link ${i + 1}`} onClick={() => setLinks((x) => x.filter((_, j) => j !== i))}><Trash2 /></Button>}
                      </li>
                    ))}
                  </ul>
                )}
                {links.length === 0 && <p className="text-sm text-muted-foreground">No links yet.</p>}
                {canEdit && links.length < MAX_LINKS && <Button type="button" variant="outline" size="sm" onClick={() => setLinks((x) => [...x, { label: '', url: '' }])}><Plus />Add a link</Button>}
              </Row>
            </SettingsGroup>
            <AudienceBlock text={text} self={self} projects={projects} vis={vis} setVis={setVis} customise={customise} onCustomise={() => setCustomise(true)} disabled={!canEdit} />
          </div>
        </SectionCard>
      </form>

      <SectionCard title={`In ${your} projects`} description="Each project decides whether its websites may show the profile, and can add fields of its own. Open one to change that part." bodyClassName={projects.length ? 'p-0 sm:p-0' : undefined}>
        {!projects.length ? <p className="text-sm text-muted-foreground">{self ? 'None of your projects uses profiles yet.' : 'None of their projects uses profiles yet.'}</p> : (
          <ul className="divide-y" data-testid="account-profile-projects">
            {projects.map((p) => (
              <li key={p.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 sm:px-5">
                <FolderKanban className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <Link to={`/p/${encodeURIComponent(p.id)}/settings/members/profiles/${encodeURIComponent(data.profile._id)}`} className="min-w-0 flex-1 basis-40 truncate rounded-sm text-sm font-medium outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring">{p.name}</Link>
                <span className="shrink-0 text-xs text-muted-foreground">{p.customFields > 0 ? `${p.customFields} custom field${p.customFields === 1 ? '' : 's'}` : 'No custom fields'}</span>
                <ProfileVisibilityBadge isPublic={!!p.public} className="shrink-0" />
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </>
  )
}
