// Members and profiles: one person of the project. settings/members/members/<user id> (a row of
// the Members table) and settings/members/profiles/<user id> (a card of Profiles) open this page.
//
//   header      a large picture (the person and admins with the right change it here), name, role, status, actions
//   Basics      name, job title, pronouns, bio, links            (the profiles module)
//   Contact     email (whoever may list the members), phone          (the phone: the profiles module, its audience)
//   On the website / Team profile: the project part of the profile   (the profiles module)
//   Details     role, organization role, member since, last sign-in, two-factor, the user id
//
// Without the profiles module the page still shows the account: name, email, role and the details. Quick edits (name,
// title, pronouns, bio, phone) follow the profile rules: the person, instance admins and the administrator of the
// person's only organization change the account part; the person and project admins change the project part. The
// full edit stays in Account › Profile (yourself) and Server admin › Users (instance admins).
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Camera, ExternalLink, IdCard, Loader2, Mail, MoreHorizontal, Pencil, Phone, ShieldCheck, ShieldOff, SlidersHorizontal, Trash2, Upload, UserCog, UserMinus, UserRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { ApiError, api } from '@/lib/api'
import type { FieldDef, TypeDef, ValidationIssue } from '@/lib/types'
import { accountApi, memberKey, membersApi, type MemberDetail } from '@/lib/identity'
import { nameDraft, namesBody, sameDraft, type NameDraft } from '@/lib/names'
import { NameFields, nameErrorOf } from '@/components/identity/NameFields'
import { AUDIENCE_LABEL, BASIC_LABEL, issuesOf, profilesApi, projectProfileKey, projectProfilesKey, type Audience, type BasicData, type ProfileIssue, type ProjectProfile } from '@/lib/profiles'
import { ORG_ROLE_INFO, type OrgRole } from '@/lib/organizations'
import { slugify } from '@/lib/slug'
import { fullDate } from '@/lib/time'
import { FormCtx, type FormContextValue } from '@/fields/context'
import { FieldList } from '@/fields/Field'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { CopyButton, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { BackLink, DetailMissing, DetailSkeleton, FactList, FactRow, IdRow } from '@/components/app/detail-page'
import { SaveBar } from '@/components/app/SaveBar'
import { SlugField, type SlugCheck } from '@/components/app/SlugField'
import { UserAvatar } from '@/components/app/UserAvatar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ACCOUNT_STATUS, StatusChip } from '@/components/app/ToneBadge' // TES-824
import { ProfileVisibilityBadge } from '@/components/profiles/ProfileVisibility'
import { YouMarker } from '@/components/app/UserAvatar'
import { SeeAsMenuItem } from '@/components/app/SeeAs'
import { handOverApi, leavesKey } from '@/lib/handover'
import { HandOverCard, handOverDialog, memberRemoved, removeMemberRequest } from '@/components/identity/HandOver'
import { RoleSourceBadge, roleTitle } from '@/components/identity/roles'
import { ChangeRoleDialog, canChangeRole } from '@/components/identity/ChangeRoleDialog'
import { AccountProfileForm } from '@/components/profiles/AccountProfileForm'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'

const AUDIENCE_SHORT: Record<Audience, string> = { public: 'Everyone (websites)', members: 'The team', private: 'Only the person and admins' }
type Basics = Pick<BasicData, 'displayName' | 'title' | 'pronouns' | 'bio' | 'phone'>
const BASIC_KEYS = ['displayName', 'title', 'pronouns', 'bio', 'phone'] as const

/** settings/members/<members|profiles>/<user id>: one member, with the profile when the module is on. */
export function MemberPage({ uid, from }: { uid: string; from: 'members' | 'profiles' }) {
  const p = useProject()
  const listTo = p.to('settings', 'members', from === 'profiles' ? 'profiles' : undefined)
  const back = <BackLink to={listTo}>{from === 'profiles' ? 'Profiles' : 'Members'}</BackLink>
  const profilesOn = p.moduleOn('profiles')
  const navigate = useNavigate()
  const memberQ = useQuery({ queryKey: memberKey(p.pid, uid), queryFn: () => membersApi.one(p.pid, uid), retry: false })
  const profileQ = useQuery({ queryKey: projectProfileKey(p.pid, uid), queryFn: () => profilesApi.one(p.pid, uid), retry: false, enabled: profilesOn })
  const error = memberQ.error
  const leftQ = useQuery({ queryKey: leavesKey(p.pid, uid), queryFn: () => handOverApi.view(p.pid, [uid]), retry: false, enabled: p.can('admin') && error instanceof ApiError && error.status === 404 })
  if (error) {
    const missing = error instanceof ApiError && error.status === 404
    // TES-985: somebody who left the project, with things nobody took over yet.
    if (missing && leftQ.isLoading) return <DetailSkeleton back={back} label="Loading the member" testId="member-loading" cards={1} />
    const left = leftQ.data?.projects[0]?.people[0]
    if (missing && left && !left.nothing) return (
      <div className="space-y-6" data-testid="member-former">
        {back}
        <div className="space-y-1"><h1 className="text-xl font-semibold tracking-tight">{left.user.name}</h1><p className="text-sm text-muted-foreground">Not a member of this project any more.</p></div>
        <HandOverCard pid={p.pid} uid={uid} former onDone={(done) => { if (!done.left) navigate(listTo) }} />
      </div>
    )
    return <DetailMissing back={back} testId="member-missing" missing={missing} icon={UserRound} title="No such member" backTo={listTo} backLabel={from === 'profiles' ? 'All profiles' : 'All members'} heading="Member" error={error} onRetry={() => memberQ.refetch()}>
      This person is not a member of the project, or not yours to see.</DetailMissing>
  }
  if (!memberQ.data || (profilesOn && profileQ.isLoading)) return <DetailSkeleton back={back} label="Loading the member" testId="member-loading" cards={3} />
  return <MemberDetailView key={uid} member={memberQ.data} profile={profilesOn ? profileQ.data ?? null : null} profileError={profilesOn ? profileQ.error : null}
    onRetryProfile={() => profileQ.refetch()} back={back} from={from} listTo={listTo} />
}

function MemberDetailView({ member: m, profile: data, profileError, onRetryProfile, back, from, listTo }: {
  member: MemberDetail; profile: ProjectProfile | null; profileError: unknown; onRetryProfile: () => void; back: ReactNode; from: 'members' | 'profiles'; listTo: string
}) {
  const p = useProject()
  const auth = useAuth()
  const { me } = auth
  const qc = useQueryClient()
  const navigate = useNavigate()
  const profilesOn = p.moduleOn('profiles')
  const profile = data?.profile
  const edit = data?.edit
  const definition = data?.definition ?? null
  const self = me?.user.id === m.id
  const canAccount = !!edit?.can.account
  const canProject = !!edit?.can.project
  const isAdmin = p.can('admin')
  // 2026-12-04: the account's name in parts. The same people as for the name: the person (PATCH /v1/auth/me) and instance
  // admins (PATCH /v1/instance/users/:id). An organization administrator changes the profile's name, not the account's.
  const canName = self || !!me?.user.isInstanceAdmin
  const nameStart = useMemo(() => nameDraft(m.name, m.names), [m.name, m.names])
  const [names, setNames] = useState<NameDraft>(nameStart.draft)
  useEffect(() => setNames(nameStart.draft), [nameStart])
  const [nameError, setNameError] = useState<{ field: string; message: string } | null>(null)

  // ---------------------------------------------------------------- quick edit of the account part
  const storedBasics = useMemo<Basics>(() => {
    const b = edit?.basic ?? {}
    return { displayName: b.displayName ?? (profile && profile.name !== m.name ? profile.name ?? '' : ''), title: b.title ?? profile?.title ?? '', pronouns: b.pronouns ?? profile?.pronouns ?? '', bio: b.bio ?? profile?.bio ?? '', phone: b.phone ?? profile?.phone ?? '' }
  }, [edit, profile, m.name])
  const [editing, setEditing] = useState(false)
  const [basics, setBasics] = useState<Basics>(storedBasics)
  // ---------------------------------------------------------------- the project part
  const [isPublic, setPublic] = useState(!!profile?.public)
  const [slug, setSlug] = useState(profile?.slug ?? '')
  const [values, setValues] = useState<Record<string, any>>(profile?.fields ?? {})
  const [issues, setIssues] = useState<Map<string, ProfileIssue[]>>(new Map())
  const [slugTaken, setSlugTaken] = useState<{ slug: string; suggestion?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const savedKey = useMemo(() => JSON.stringify({ p: !!profile?.public, s: profile?.slug ?? '', f: profile?.fields ?? {}, b: storedBasics }), [profile, storedBasics])
  useEffect(() => { setPublic(!!profile?.public); setSlug(profile?.slug ?? ''); setValues(profile?.fields ?? {}); setBasics(storedBasics) }, [savedKey]) // the server's values after a save
  const accountPatch = useMemo(() => {
    if (!editing) return {}
    const out: Record<string, string | null> = {}
    for (const k of BASIC_KEYS) if ((basics[k] ?? '').trim() !== (storedBasics[k] ?? '')) out[k] = (basics[k] ?? '').trim() || null
    return out
  }, [editing, basics, storedBasics])
  const projectDirty = !!profile && (isPublic !== !!profile.public || slug !== (profile.slug ?? '') || JSON.stringify(values) !== JSON.stringify(profile.fields ?? {}))
  const namesDirty = editing && canName && !sameDraft(names, nameStart.draft)
  const dirty = Object.keys(accountPatch).length > 0 || projectDirty || namesDirty

  // The project's profile type, as the editor's inputs need it. Fields the viewer may not see are left out by the server.
  const typeDef = useMemo(() => p.schema.types.find((t) => t.type === 'object' && (t as TypeDef).profile === true) as TypeDef | undefined, [p.schema])
  const fields = useMemo<FieldDef[]>(() => {
    const visible = new Map((definition?.fields ?? []).map((f) => [f.name, f]))
    const seesAll = !!edit
    return (typeDef?.fields ?? []).filter((f) => f.hidden !== true && visible.has(f.name) && (seesAll || visible.get(f.name)!.audience !== 'private'))
      .map((f) => ({ ...f, description: [f.description, `Who sees it: ${AUDIENCE_LABEL[visible.get(f.name)!.audience].toLowerCase()}.`].filter(Boolean).join(' ') }))
  }, [typeDef, definition, edit])
  const issueMap = useMemo(() => {
    const map = new Map<string, ValidationIssue[]>()
    for (const [path, list] of issues) {
      if (!path.startsWith('fields.')) continue
      map.set(path.slice(7), list.map((i) => ({ path: path.slice(7), keyedPath: path.slice(7), code: i.code, level: 'error' as const, message: i.message, hint: i.hint })))
    }
    return map
  }, [issues])
  const ctx: FormContextValue | null = typeDef && profile ? {
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef, locale: p.defaultLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap, focus: null, readOnly: !canProject, doc: { _id: `profile.${profile._id}`, _type: typeDef.name, ...values }, to: p.to,
  } : null

  const refresh = (r?: ProjectProfile) => {
    if (r) qc.setQueryData(projectProfileKey(p.pid, m.id), { profile: r.profile, edit: r.edit, definition: r.definition })
    else qc.invalidateQueries({ queryKey: projectProfileKey(p.pid, m.id) })
    qc.invalidateQueries({ queryKey: projectProfilesKey(p.pid), exact: true })
    qc.invalidateQueries({ queryKey: ['members', p.pid, 'page'] })
  }
  const saveNames = async () => {
    const body = { names: namesBody(names) }
    if (self) await accountApi.update(body)
    else await api(`/v1/instance/users/${encodeURIComponent(m.id)}`, { method: 'PATCH', body })
    setNameError(null)
    qc.invalidateQueries({ queryKey: ['members', p.pid] })
    if (self) void auth.refresh()
  }
  const save = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!dirty) return
    setBusy(true)
    try {
      if (namesDirty) {
        try { await saveNames() } catch (err) { const ne = nameErrorOf(err); if (ne) { setNameError(ne); toast.error('Check the name'); return } throw err }
      }
      if (!profile || (Object.keys(accountPatch).length === 0 && !projectDirty)) { setEditing(false); toast.success('Name saved'); return }
      const patch: Record<string, unknown> = { ...accountPatch }
      if (isPublic !== !!profile.public) patch.public = isPublic
      if (slug !== (profile.slug ?? '')) patch.slug = slug || null
      const before = profile.fields ?? {}
      const changed: Record<string, unknown> = {}
      for (const k of new Set([...Object.keys(before), ...Object.keys(values)])) {
        if (JSON.stringify(before[k] ?? null) !== JSON.stringify(values[k] ?? null)) changed[k] = values[k] ?? null
      }
      if (Object.keys(changed).length) { patch.fields = changed; patch.dataset = p.ds }
      const r = await profilesApi.update(p.pid, m.id, patch)
      setIssues(new Map()); setSlugTaken(null); setEditing(false)
      refresh(r)
      toast.success('Profile saved')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'profile_slug_taken') { setSlugTaken({ slug, suggestion: err.details?.suggestion }); toast.error('That slug is taken'); return }
      const found = issuesOf(err)
      setIssues(found)
      if (found.size) toast.error('Check the marked fields'); else toastError(err)
    } finally { setBusy(false) }
  }
  const reset = () => { setNames(nameStart.draft); setNameError(null); setBasics(storedBasics); setPublic(!!profile?.public); setSlug(profile?.slug ?? ''); setValues(profile?.fields ?? {}); setIssues(new Map()); setSlugTaken(null); setEditing(false) }
  // The profile slug's collision check: a dry run of the change (409 profile_slug_taken names a free one).
  const checkSlug = useMemo(() => canProject ? async (s: string): Promise<SlugCheck | null> => {
    try { await profilesApi.update(p.pid, m.id, { slug: s, dryRun: true }); return null } catch (err) {
      if (err instanceof ApiError && err.code === 'profile_slug_taken') return { taken: true, suggestion: err.details?.suggestion, message: `Another profile of this project uses “${s}”.` }
      return null
    }
  } : undefined, [canProject, p.pid, m.id])

  const removeMember = async () => {
    const done = await handOverDialog(removeMemberRequest(p.pid, m))
    if (!done) return
    memberRemoved(done, () => navigate(p.to('settings', 'members', 'members', m.id)))
    qc.removeQueries({ queryKey: memberKey(p.pid, m.id) }) // its page is a former member's now
    qc.invalidateQueries({ queryKey: ['members', p.pid] })
    navigate(listTo)
  }

  const name = profile?.name || m.name || m.email
  const roleLabel = m.roleName ?? roleTitle(m.role)
  const fullEdit = self ? { to: '/account/profile', label: 'Full profile' }
    : canAccount && me?.user.isInstanceAdmin ? { to: `/instance/users/${encodeURIComponent(m.id)}?tab=profile`, label: 'Full profile' } : null
  const menu = p.canTakeAway('admin') && !self
  const mayChangeRole = canChangeRole(p, me, m)
  const [roleOpen, setRoleOpen] = useState(false)
  const canSeeAs = isAdmin && !me?.seeAs && m.status === 'active' && !(m.role === 'owner' && !m.roleId && p.role !== 'owner')
  const err = (k: string) => issues.get(k)?.map((i, n) => <p key={n} role="alert" className="text-xs text-destructive">{i.message}{i.hint ? `. ${i.hint}` : ''}</p>)

  return (
    <>
    <form onSubmit={save} noValidate className="space-y-6" data-testid="member-page" data-user={m.id}>
      {back}
      {/* ---------------------------------------------------------------- header */}
      <header className="relative rounded-xl border bg-card p-4 sm:p-6" data-testid="member-header">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
          <AvatarEdit uid={m.id} name={name} email={m.email} src={profile?.avatar?.url} canEdit={canAccount && profilesOn} onDone={() => refresh()} />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="space-y-0.5">
              <h1 className="text-xl leading-tight font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">{name}</h1>
              {(profile?.title || profile?.pronouns) && <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{[profile.title, profile.pronouns].filter(Boolean).join(' · ')}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5" data-testid="member-badges">
              <Badge variant="secondary">{roleLabel}</Badge>
              {m.roleSource === 'organization' && <RoleSourceBadge source="organization" />}
              {m.status && <StatusChip status={m.status} map={ACCOUNT_STATUS} data-testid="member-status" />}
              {profile && <ProfileVisibilityBadge isPublic={!!profile.public} />}
              {self && <YouMarker />}
            </div>
          </div>
          <div className={cn('flex shrink-0 flex-wrap items-center gap-2 sm:self-start', menu && 'sm:pr-10')} data-testid="detail-actions">
            {((canAccount && profilesOn) || canName) && !editing && <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="member-quick-edit"><Pencil />Quick edit</Button>}
            {profilesOn && fullEdit && <Button type="button" variant="ghost" size="sm" asChild><Link to={fullEdit.to}><IdCard />{fullEdit.label}</Link></Button>}
            {profilesOn && !fullEdit && canAccount && <Button type="button" variant="ghost" size="sm" onClick={() => setAccountOpen(true)} data-testid="profile-edit-account"><IdCard />Full profile</Button>}
          </div>
          {menu && (
            <div className="absolute top-3 right-3 sm:top-5 sm:right-5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${m.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {mayChangeRole && <DropdownMenuItem onSelect={() => setRoleOpen(true)} data-testid="member-menu-change-role"><UserCog />Change role…</DropdownMenuItem>}
                  {canSeeAs && <><SeeAsMenuItem target={{ user: m, projectId: p.pid, role: roleLabel }} /><DropdownMenuSeparator /></>}
                  <DropdownMenuItem variant="destructive" onSelect={removeMember}><UserMinus />Remove from project</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          {/* ---------------------------------------------------------------- Basics */}
          <SectionCard title="Basics" id="member-basics" description={profilesOn ? (self ? 'The same in every project. You choose who sees each field.' : 'What this person shares with you, the same in every project.') : 'The account in this project.'}
            actions={editing && <Button type="button" variant="ghost" size="sm" onClick={reset}><X />Close</Button>}>
            {editing ? (
              <div className="space-y-5" data-testid="member-basics-edit">
                {canName && <NameFields id="qe-names" value={names} onChange={setNames} withMiddle={false} suggested={nameStart.suggested && !m.names} error={nameError} />}
                {profilesOn && canAccount && !profileError && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    {!canName && (
                      <Field id="qe-name" label="Name on profiles" hint={`Empty: the account name (${m.name || m.email}).`} error={err('displayName')}>
                        <Input id="qe-name" value={basics.displayName ?? ''} onChange={(e) => setBasics((b) => ({ ...b, displayName: e.target.value }))} placeholder={m.name} maxLength={120} autoComplete="off" />
                      </Field>
                    )}
                    <Field id="qe-title" label={BASIC_LABEL.title} error={err('title')}>
                      <Input id="qe-title" value={basics.title ?? ''} onChange={(e) => setBasics((b) => ({ ...b, title: e.target.value }))} placeholder="Managing editor" maxLength={120} />
                    </Field>
                    <Field id="qe-pronouns" label="Pronouns" error={err('pronouns')}>
                      <Input id="qe-pronouns" value={basics.pronouns ?? ''} onChange={(e) => setBasics((b) => ({ ...b, pronouns: e.target.value }))} placeholder="she/her" maxLength={40} />
                    </Field>
                    <Field id="qe-bio" label="Bio" wide hint="Plain text, up to 2,000 characters." error={err('bio')}>
                      <Textarea id="qe-bio" value={basics.bio ?? ''} onChange={(e) => setBasics((b) => ({ ...b, bio: e.target.value }))} maxLength={2000} className="max-h-72 min-h-20" />
                    </Field>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">{canName ? 'The middle name, links' : 'Links'}, the picture's and each field's audience: {fullEdit ? <Link to={fullEdit.to} className="underline underline-offset-4">{fullEdit.label}</Link> : 'the full profile'}.</p>
              </div>
            ) : (
              <Rows>
                <Row label="Display name">{m.name || <Empty>No name yet</Empty>}</Row>
                {m.names ? (
                  <>
                    <Row label="First name">{m.names.firstName ?? <Empty>Not set</Empty>}</Row>
                    {m.names.middleName && <Row label="Middle name">{m.names.middleName}</Row>}
                    <Row label="Last name">{m.names.lastName ?? <Empty>Not set</Empty>}</Row>
                    <Row label="Nickname">{m.names.nickname ?? <Empty>Not set</Empty>}</Row>
                  </>
                ) : <Row label="Name parts"><Empty>{canName ? 'A single name. Quick edit splits it into first and last name.' : 'A single name'}</Empty></Row>}
                {profilesOn && (profileError ? <Row label="Profile" wide><ErrorState error={profileError} onRetry={onRetryProfile} /></Row> : (
                  <>
                    {profile?.name && profile.name !== m.name && <Row label="Name on profiles">{profile.name}</Row>}
                    <Row label={BASIC_LABEL.title}>{profile?.title ?? <Empty>Not shared</Empty>}</Row>
                    <Row label="Pronouns">{profile?.pronouns ?? <Empty>Not shared</Empty>}</Row>
                    <Row label="Bio" wide>{profile?.bio ? <span className="whitespace-pre-line">{profile.bio}</span> : <Empty>{self ? 'Nothing yet. Add a few sentences with Quick edit.' : 'Not shared'}</Empty>}</Row>
                    <Row label="Links" wide>
                      {profile?.links?.length ? (
                        <ul className="flex flex-wrap gap-x-4 gap-y-1">{profile.links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline underline-offset-4">{l.label}<ExternalLink className="size-3" aria-hidden /></a></li>)}</ul>
                      ) : <Empty>No links</Empty>}
                    </Row>
                  </>
                ))}
              </Rows>
            )}
          </SectionCard>

          {/* ---------------------------------------------------------------- Contact */}
          <SectionCard title="Contact" id="member-contact" description="How to reach this person. Never shown on a website.">
            <Rows>
              <Row label="Email" wide>
                {m.email ? (
                  <span className="flex min-w-0 flex-wrap items-center gap-2" data-testid="member-email">
                    <a href={`mailto:${m.email}`} className="inline-flex min-w-0 items-center gap-1.5 underline-offset-4 hover:underline [overflow-wrap:anywhere]"><Mail className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />{m.email}</a>
                    <CopyButton text={m.email} label="Copy the email address" size="icon-sm" variant="ghost" className="size-7 text-muted-foreground" />
                  </span>
                ) : <Empty>Shown to admins and editors</Empty>}
              </Row>
              {profilesOn && !profileError && (
                <Row label="Phone" wide>
                  {editing ? (
                    <div className="space-y-1.5">
                      <Input id="qe-phone" aria-label="Phone" type="tel" inputMode="tel" value={basics.phone ?? ''} onChange={(e) => setBasics((b) => ({ ...b, phone: e.target.value }))} placeholder="+421 2 5550 0101" maxLength={40} className="sm:max-w-64" autoComplete="off" data-testid="member-phone-input" />
                      {err('phone') ?? <p className="text-xs text-muted-foreground">Who sees it: {AUDIENCE_SHORT[edit?.visibility?.phone ?? 'private'].toLowerCase()}. Change that in the full profile.</p>}
                    </div>
                  ) : profile?.phone ? (
                    <span className="flex min-w-0 flex-wrap items-center gap-2" data-testid="member-phone">
                      <a href={`tel:${profile.phone.replace(/[^+\d]/g, '')}`} className="inline-flex items-center gap-1.5 underline-offset-4 hover:underline"><Phone className="size-3.5 text-muted-foreground" aria-hidden />{profile.phone}</a>
                      {edit?.visibility?.phone && <span className="text-xs text-muted-foreground">{AUDIENCE_SHORT[edit.visibility.phone]}</span>}
                    </span>
                  ) : <Empty>{canAccount ? 'Not added. Add one with Quick edit.' : 'Not shared'}</Empty>}
                </Row>
              )}
            </Rows>
          </SectionCard>

          {/* ---------------------------------------------------------------- On the website */}
          {profilesOn && profile && (
            <SectionCard title="On the website" id="member-website" description="A public profile can be read by this project's websites: the fields marked public, never an email address or a phone number.">
              <div className="space-y-5" data-testid="project-profile-form">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="profile-public">Public on the website</Label>
                    <p className="text-sm text-muted-foreground">{isPublic ? 'Websites of this project may show this profile, for example on an author page.' : 'Only people signed in to the Studio see this profile.'}</p>
                  </div>
                  <Switch id="profile-public" checked={isPublic} onCheckedChange={setPublic} disabled={!canProject} data-testid="profile-public" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="profile-slug">Slug</Label>
                  <SlugField id="profile-slug" value={slug} onChange={(v) => { setSlug(v); setSlugTaken(null) }} stored={!!profile.slug} published={!!profile.public} relock={profile.slug}
                    readOnly={!canProject} generate={() => slugify(profile.name ?? m.name ?? '', 80)} sourceLabel="name" check={checkSlug} normalize={(raw) => (raw ? slugify(raw, 96) : raw)}
                    placeholder="Set when the profile becomes public" maxLength={96} what="the profile's address on the website" invalid={!!issues.get('slug') || slugTaken?.slug === slug} testId="profile-slug" className="sm:max-w-md">
                    {slugTaken?.slug === slug ? (
                      <p role="alert" className="text-xs text-destructive">Another profile of this project uses “{slug}”.{slugTaken.suggestion && <> <button type="button" className="underline underline-offset-2" onClick={() => { setSlug(slugTaken.suggestion!); setSlugTaken(null) }}>Use {slugTaken.suggestion}</button></>}</p>
                    ) : err('slug') ?? <p className="text-xs text-muted-foreground">The key a website finds the profile by. Lowercase letters, digits and hyphens.</p>}
                  </SlugField>
                </div>
              </div>
            </SectionCard>
          )}

          {/* ---------------------------------------------------------------- Team profile */}
          {profilesOn && profile && ctx && fields.length > 0 && (
            <SectionCard title={definition?.title ?? 'Team profile'} id="member-team-profile" description="The fields this project adds to a profile. Each one says who sees it: everyone (websites), the team, or only the person and admins.">
              <FormCtx.Provider value={ctx}>
                <div data-testid="profile-custom-fields"><FieldList fields={fields} value={values} onChange={setValues} path="" fieldsets={typeDef?.fieldsets} /></div>
              </FormCtx.Provider>
            </SectionCard>
          )}
          {profilesOn && profile && !definition && p.can('schema:write') && (
            <EmptyState icon={SlidersHorizontal} title="No team profile fields" variant="card"
              action={p.schemaOwner === 'live' ? <Button type="button" variant="outline" asChild><Link to={p.to('schema')}>Open Schema</Link></Button> : undefined}>
              Add an object type with <code>profile: true</code> to the schema and its fields show here, for every member.
            </EmptyState>
          )}
          {/* ---------------------------------------------------------------- What they leave (TES-985) */}
          {isAdmin && !self && <HandOverCard pid={p.pid} uid={m.id} name={name} />}
        </div>

        {/* ---------------------------------------------------------------- Details (meta) */}
        <aside className="min-w-0 space-y-6" aria-label="Details">
          <FactList label="Details" testId="member-meta" ids={<IdRow label="User ID" value={m.id} testId="member-id" />}>
            <FactRow label="Role" testId="member-role-fact">
              <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <span className="min-w-0">{roleLabel}{m.roleSource && <span className="text-xs text-muted-foreground"> · {m.roleSource === 'organization' ? 'organization role' : 'project role'}</span>}</span>
                {mayChangeRole && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setRoleOpen(true)} data-testid="member-change-role">Change role</Button>}
              </span>
            </FactRow>
            <FactRow label="Organization">{m.organization ? <>{m.organization.role ? ORG_ROLE_INFO[m.organization.role as OrgRole]?.title ?? roleTitle(m.organization.role) : 'Project member'}<span className="block text-xs text-muted-foreground">{m.organization.name}</span></> : <Empty>Not a member</Empty>}</FactRow>
            <FactRow label="Member since"><span title={fullDate(m.joinedAt)}><TimeAgo date={m.joinedAt} /></span></FactRow>
            {/* TES-743: account details come only to admins (the server leaves them out for others). */}
            {m.status !== undefined && <>
              <FactRow label="Last sign-in">{m.lastLoginAt ? <span title={fullDate(m.lastLoginAt)}><TimeAgo date={m.lastLoginAt} /></span> : <Empty>Never</Empty>}</FactRow>
              <FactRow label="Two-factor" testId="member-2fa">{m.twoFactor ? <span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5 text-emerald-600" aria-hidden />On</span> : <span className="inline-flex items-center gap-1.5 text-muted-foreground"><ShieldOff className="size-3.5" aria-hidden />Off</span>}</FactRow>
              <FactRow label="Email confirmed">{m.emailVerifiedAt ? 'Yes' : <Empty>Not yet</Empty>}</FactRow>
            </>}
            {m.isInstanceAdmin && <FactRow label="Server">Instance admin</FactRow>}
            {profile?.updatedAt && <FactRow label="Profile"><span title={fullDate(profile.updatedAt)}>Updated <TimeAgo date={profile.updatedAt} /></span></FactRow>}
          </FactList>
          {!profilesOn && isAdmin && (
            <p className="px-1 text-xs text-muted-foreground">A picture, a bio, links and a phone number come with the User profiles module: <Link to={p.to('settings', 'plugins')} className="underline underline-offset-4">Modules &amp; plugins</Link>.</p>
          )}
        </aside>
      </div>

      {((profilesOn && profile && (canProject || canAccount)) || canName) && (
        <SaveBar dirty={dirty} saving={busy} onReset={reset} resetLabel="Discard" label="Save profile" saveTestId="member-save" />
      )}
    </form>

      <ChangeRoleDialog member={m} open={roleOpen} onOpenChange={setRoleOpen} avatar={profile?.avatar?.url} onDone={() => qc.invalidateQueries({ queryKey: ['members', p.pid] })} />
      {/* TES-528: an organization administrator changes the basic fields of a person who belongs to that organization only. */}
      {profilesOn && canAccount && !self && !me?.user.isInstanceAdmin && (
        <Sheet open={accountOpen} onOpenChange={setAccountOpen}>
          <SheetContent side="right" className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="profile-account-sheet">
            <SheetHeader className="border-b">
              <SheetTitle>{name}</SheetTitle>
              <SheetDescription>You may change this because the person belongs to your organization only. The name, picture and bio are the same in every project.</SheetDescription>
            </SheetHeader>
            <div className="space-y-6 p-4">
              <section aria-labelledby="sheet-names-title" className="space-y-3 rounded-xl border p-4" data-testid="profile-account-names">
                <div><h3 id="sheet-names-title" className="text-sm font-semibold">Account name</h3>
                  <p className="text-sm text-muted-foreground">The person and instance admins change it. The name on profiles below is yours to change.</p></div>
                {m.names ? <NameFields id="sheet-names" value={nameStart.draft} onChange={() => {}} readOnly /> : <p className="text-sm">{m.name || m.email} <span className="text-muted-foreground">(a single name)</span></p>}
              </section>
              {accountOpen && <AccountProfileForm uid={m.id} self={false} accountName={m.name} onSaved={() => refresh()} />}
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}

/** The large picture; for those who may change it a camera button with Upload and Remove (saved at once). */
function AvatarEdit({ uid, name, email, src, canEdit, onDone }: { uid: string; name: string; email: string; src?: string | null; canEdit: boolean; onDone: () => void }) {
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const upload = async (f: File | undefined) => {
    if (!f) return
    setBusy(true)
    try { await profilesApi.setAvatar(uid, f); toast.success('Picture updated'); onDone() } catch (e) { toastError(e) } finally { setBusy(false); if (file.current) file.current.value = '' }
  }
  const remove = async () => {
    setBusy(true)
    try { await profilesApi.removeAvatar(uid); toast.success('Picture removed'); onDone() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const avatar = <UserAvatar name={name} email={email} src={src} className="size-20 sm:size-24" fallbackClassName="text-2xl" data-testid="member-avatar" />
  if (!canEdit) return <div className="shrink-0">{avatar}</div>
  return (
    <div className="relative w-fit shrink-0">
      {avatar}
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => upload(e.target.files?.[0])} data-testid="member-avatar-input" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon-sm" variant="secondary" className="absolute -right-1 -bottom-1 rounded-full border shadow-sm" aria-label="Change the picture" disabled={busy} data-testid="member-avatar-menu">
            {busy ? <Loader2 className="animate-spin" /> : <Camera />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => file.current?.click()}><Upload />{src ? 'Upload a new picture' : 'Upload a picture'}</DropdownMenuItem>
          {src && <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Remove picture</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** Label-over-value rows in two columns from `sm` up. */
function Rows({ children }: { children: ReactNode }) { return <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">{children}</dl> }
function Row({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', wide && 'sm:col-span-2')}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}
function Field({ id, label, hint, error, wide, children }: { id: string; label: string; hint?: string; error?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn('min-w-0 space-y-2', wide && 'sm:col-span-2')}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ?? (hint && <p className="text-xs text-muted-foreground">{hint}</p>)}
    </div>
  )
}
const Empty = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>
