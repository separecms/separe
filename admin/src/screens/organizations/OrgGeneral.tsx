// 0.18 (WS-O2): Organization › General: name, slug, ID and the default organization role for new users.
// Developers and administrators edit the name; the slug is the instance admin's (TES-743: slugs are unique on the
// server, so a taken one would name another organization); the default role (a setting) needs an administrator.
import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Info, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { ORG_ROLES, ORG_ROLE_INFO, isSlugTaken, orgApi, orgKeys, type OrgRole } from '@/lib/organizations'
import { fullDate } from '@/lib/time'
import { slugify } from '@/lib/slug'
import { ApiError } from '@/lib/api'
import { SlugField } from '@/components/app/SlugField'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CopyButton } from '@/components/app/common'
import { SettingRow, SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'
import { useAuth } from '@/lib/auth'
import { BrandCard } from '@/components/branding/BrandCard' // TES-830

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/

export function OrgGeneral() {
  const { oid, org, canManage, access, suspended } = useOrg()
  const qc = useQueryClient()
  const [name, setName] = useState(org.name)
  const [slug, setSlug] = useState(org.slug)
  const [busy, setBusy] = useState(false)
  const [taken, setTaken] = useState<{ slug: string; suggestion?: string } | null>(null) // 409 slug_taken, shown under the field (with a free one)
  const slugOk = SLUG.test(slug)
  const dirty = name.trim() !== org.name || slug !== org.slug
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: orgKeys.detail(oid) }), qc.invalidateQueries({ queryKey: orgKeys.list })])
  const { refresh: authRefresh } = useAuth()
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!dirty || !name.trim() || !slugOk) return
    setBusy(true)
    setTaken(null)
    try { await orgApi.patch(oid, { name: name.trim(), ...(slug !== org.slug ? { slug } : {}) }); toast.success('Organization saved'); await refresh() } catch (err) { if (isSlugTaken(err)) setTaken({ slug, suggestion: (err as ApiError).details?.suggestion }); else toastError(err) } finally { setBusy(false) }
  }
  const defaultRole = (org.settings?.defaultRole ?? 'member') as OrgRole | 'none'
  const setDefaultRole = async (v: string) => {
    try { await orgApi.patch(oid, { settings: { defaultRole: v as OrgRole | 'none' } }); toast.success('Default role saved'); await refresh() } catch (err) { toastError(err) }
  }
  // 0.18 (as O1 implements it, like Sanity): developers edit the name; settings need an administrator.
  const ro = !(access.developer && !suspended)
  const slugRo = ro || !access.superadmin // TES-743: the instance admin changes slugs
  const settingsRo = !canManage
  return (
    <>
      <SettingsHeader title="General" description="The organization's name and slug, and the role people get when they join it." />
      {settingsRo && !suspended && (
        <Alert><Info /><AlertTitle>Name only</AlertTitle><AlertDescription>You are a <span className="font-medium">{access.role ? ORG_ROLE_INFO[access.role].title : 'member'}</span> of this organization: you can rename it. Its settings need the Administrator role.</AlertDescription></Alert>
      )}
      <form onSubmit={save} className="divide-y rounded-xl border bg-card px-4 sm:px-5" aria-label="Organization details">
        <SettingRow label="Name" htmlFor="org-name" description="Shown in the organization switcher and above its projects.">
          <Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} readOnly={ro} required maxLength={120} autoComplete="off" />
        </SettingRow>
        <SettingRow label="Slug" htmlFor="org-slug" description={slugRo && !ro ? 'A short, URL-safe name for scripts and agents. Slugs are unique on the server: the instance admin changes them.' : 'A short, URL-safe name for scripts and agents.'}>
          {/* 2026-12-04: the shared slug input: locked until Edit (scripts and agents may use it), then Generate and Cancel. */}
          <SlugField id="org-slug" value={slug} onChange={(v) => setSlug(v.toLowerCase())} stored={!!org.slug} relock={org.slug} readOnly={slugRo} generate={() => slugify(name, 63)} sourceLabel="name"
            what="the organization's name for scripts and agents" maxLength={63} invalid={!slugOk || taken?.slug === slug} describedBy="org-slug-hint" testId="org-slug">
            <p id="org-slug-hint" className={slugOk && taken?.slug !== slug ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'} data-testid="org-slug-hint">
              {!slugOk ? 'Use lowercase letters, digits and "-", starting with a letter or digit.' : taken?.slug === slug ? <>Another organization uses "{slug}". {taken.suggestion ? <button type="button" className="underline underline-offset-2" onClick={() => setSlug(taken.suggestion!)}>Use {taken.suggestion}</button> : 'Pick another slug.'}</> : 'Lowercase letters, digits and "-".'}
            </p>
          </SlugField>
        </SettingRow>
        <SettingRow label="Organization ID" description={`Created ${fullDate(org.createdAt)}.`}>
          <div className="flex items-center gap-2"><code className="min-w-0 truncate rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-sm">{org.id}</code><CopyButton text={org.id} size="icon-sm" variant="ghost" label="Copy the organization ID" /></div>
        </SettingRow>
        {!ro && (
          <div className="flex justify-end py-4">
            <Button disabled={busy || !dirty || !name.trim() || !slugOk || taken?.slug === slug}>{busy && <Loader2 className="animate-spin" />}Save changes</Button>
          </div>
        )}
      </form>
      <section aria-labelledby="org-default-role" className="rounded-xl border bg-card px-4 sm:px-5">
        <SettingRow label={<span id="org-default-role">Default role for new users</span>} htmlFor="org-default-role-select"
          description="The organization role new users get when they are added without a role being picked (developer or member; administrators are always invited explicitly). With “None”, nobody joins the organization until an administrator invites them.">
          <Select value={defaultRole} onValueChange={setDefaultRole} disabled={settingsRo}>
            <SelectTrigger id="org-default-role-select" className="w-full sm:w-64"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ORG_ROLES.filter((r) => r !== 'administrator').map((r) => <SelectItem key={r} value={r}>{ORG_ROLE_INFO[r].title}</SelectItem>)}
              <SelectItem value="none">None</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
      </section>
      {/* TES-830: the organization's brand (its projects show it where they have none of their own). */}
      <BrandCard base={`/v1/organizations/${encodeURIComponent(oid)}`} brand={org.brand} canEdit={canManage} scope="organization" placeholder={org.name}
        onSaveName={async (n) => { await orgApi.patch(oid, { settings: { brand: { name: n } } }) }}
        onChanged={() => Promise.all([refresh(), authRefresh(), qc.invalidateQueries({ queryKey: ['projects'] })])} />
    </>
  )
}
