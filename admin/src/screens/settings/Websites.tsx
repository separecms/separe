// Settings › Websites, the one place to connect a website. "Connect a website" is the guided dialog (address → CORS
// origin, draft preview and secret, read token, env file). TES-960: the page is one form over the two stored settings,
// `settings.sites` (a list, when several websites share the content) and `settings.preview` (one preview URL, the secret,
// other origins). A project with one website has no `sites`: one entry there already changes URLs and publishing.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Globe, Loader2, PlugZap, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { qk } from '@/lib/queries'
import { i18nApi, i18nKeys, siteSettingsType, typeLink } from '@/lib/sites'
import { originOf } from '@/lib/connect-website'
import type { Site } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { ActionError, CopyButton } from '@/components/app/common'
import { Advanced } from '@/components/app/Advanced'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { Textarea } from '@/components/ui/textarea'
import { ConnectWebsiteDialog } from '@/components/websites/ConnectWebsiteDialog'
import { UnassignedNotice } from '@/components/websites/WebsiteDocuments'
import { PreviewCheckList, usePreviewCheck } from '@/components/preview/PreviewCheck' // 0.12.1
import { ReadOnlyNotice, SettingRow, SettingsHeader } from './shared'
import { WebsiteCard, type SiteDraft } from './WebsiteCard'
import { toastError } from '@/lib/toast'
import { SaveBar } from '@/components/app/SaveBar' // TES-674: it guards unsaved changes too

const draftOf = (s: Site): SiteDraft => ({ ...s, locales: s.i18n?.languages ? [...s.i18n.languages] : undefined, defaultLocale: s.i18n?.defaultLanguage })
const siteOf = ({ locales, defaultLocale, ...s }: SiteDraft): Site => {
  const out: Site = { id: s.id.trim(), name: s.name.trim(), url: s.url.trim() }
  if (s.previewUrl?.trim()) out.previewUrl = s.previewUrl.trim()
  const { languages: _l, defaultLanguage: _d, ...rest } = s.i18n ?? {} // routing and front page overrides are kept as they are (PUT …/sites, the API)
  const i18n = { ...rest, ...(locales?.length ? { languages: locales } : {}), ...(defaultLocale ? { defaultLanguage: defaultLocale } : {}) }
  if (Object.keys(i18n).length) out.i18n = i18n
  return out
}
const problemOf = (s: SiteDraft) => {
  if (!s.name.trim()) return 'Enter a name.'
  if (!/^https?:\/\/[^\s/]+/.test(s.url.trim())) return 'The address must start with http:// or https://.'
  if (s.previewUrl && !/^https?:\/\//.test(s.previewUrl.trim())) return 'The preview URL must start with http:// or https://.'
  return ''
}

export function WebsitesSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const stored = p.project.settings
  const initPreview = () => ({ url: stored.preview?.url ?? '', secret: stored.preview?.secret ?? '', origins: (stored.preview?.origins ?? []).join('\n') })
  const initSites = () => (stored.sites ?? []).map(draftOf)
  const [connect, setConnect] = useState<'connect' | 'add' | null>(null)
  const [preview, setPreview] = useState(initPreview)
  const [sites, setSites] = useState(initSites)
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const storedPreview = JSON.stringify(initPreview())
  const storedSites = JSON.stringify(initSites().map(siteOf))
  // Each part follows its own stored value: saving one does not drop what is typed in the other.
  useEffect(() => setPreview(initPreview()), [storedPreview])
  useEffect(() => { setSites(initSites()); setTried(false) }, [storedSites])

  const ro = !p.can('admin') || !!p.project.archivedAt
  const previewDirty = JSON.stringify(preview) !== storedPreview
  const sitesDirty = JSON.stringify(sites.map(siteOf)) !== storedSites
  const dirty = previewDirty || sitesDirty
  const problems = sites.map(problemOf)
  const several = sites.length > 0
  // TES-885: people look here for the name, logo and SEO of a website; those are a document of the project.
  const own = siteSettingsType(p.schema)

  const updateSite = (i: number, patch: Partial<SiteDraft>) => setSites((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)))
  const moveSite = (i: number, by: number) => setSites((list) => { const next = [...list]; [next[i], next[i + by]] = [next[i + by], next[i]]; return next })
  // TES-960: the documents that exist go to today's website before there is another one, so it is added in the dialog.
  const addButton = (size?: 'sm') => (
    <Button type="button" variant="outline" size={size} onClick={() => setConnect('add')} disabled={dirty} title={dirty ? 'Save or reset your changes first' : undefined}><Plus />Add website</Button>
  )

  /** False: the person kept the websites as they are. */
  const putSites = async (force = false): Promise<boolean> => {
    try { await i18nApi(p.papi).putSites(sites.map(siteOf), { force }); return true } catch (e) {
      if (!(e instanceof ApiError) || force) throw e
      if (e.code === 'site_in_use') {
        return await confirmDialog({ title: 'Remove a website that still has content?', description: <>{e.message}. Those documents keep the old website ID and show a validation error until you move them to another website.</>, confirmLabel: 'Remove anyway', destructive: true }) && putSites(true)
      }
      if (e.code === 'path_conflict') { // TES-677: a website's address and languages decide URLs; two documents would get the same one.
        return await confirmDialog({ title: 'Two documents would share a URL', description: <>{e.message}. Save anyway, or change a slug first.</>, confirmLabel: 'Save anyway', destructive: true }) && putSites(true)
      }
      throw e
    }
  }
  const save = async () => {
    if (sitesDirty && problems.some(Boolean)) return setTried(true)
    setSaving(true)
    let previewSaved = false
    try {
      if (previewDirty) {
        // TES-016: settings deep-merge on the server and null clears a key. The secret goes only when its field is empty:
        // the websites need it also when the project has no preview URL of its own.
        const origins = preview.origins.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) // arrays replace on merge
        await p.papi.patchProject({ settings: { preview: { url: preview.url.trim() || null, secret: preview.secret || null, origins: origins.length ? origins : null } } })
        previewSaved = true
      }
      if (!sitesDirty || await putSites()) toast.success('Websites saved')
      else if (previewSaved) toast.info('The draft preview is saved, the list of websites is not')
    } catch (e) {
      if (previewSaved) toast.info('The draft preview is saved, the list of websites is not')
      toastError(e)
    } finally {
      qc.invalidateQueries({ queryKey: i18nKeys.unassigned(p.pid) })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      setSaving(false)
    }
  }

  const urlField = (id: string) => (
    <Input id={id} value={preview.url} onChange={(e) => setPreview({ ...preview, url: e.target.value })} placeholder="https://www.example.com/api/draft-mode/enable?redirect={path}" className="font-mono text-xs" />
  )
  return (<>
    <form onSubmit={(e) => { e.preventDefault(); save() }} className="space-y-6" noValidate>
      <SettingsHeader title="Websites" description={<>The websites that show this project's content: their addresses, languages and draft preview.
          {own && p.canReadType(own.name) && <> What visitors see, such as the website's name and SEO defaults, is in the document <Link className="underline underline-offset-4" to={typeLink(p.to, own, p.site)} data-testid="websites-site-settings">{own.title ?? own.name}</Link>.</>}</>}
        actions={!ro && <Button type="button" onClick={() => setConnect('connect')} data-testid="connect-website"><Globe />Connect a website</Button>} />
      <ReadOnlyNotice />

      {several && (
        <section aria-labelledby="websites-list" className="space-y-4" data-testid="websites-list">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 id="websites-list" className="text-lg font-semibold tracking-tight">Your websites</h2>
              <p className="text-sm text-muted-foreground">They share this content. Links between documents use the first website when a document is on several.</p>
            </div>
            {!ro && addButton('sm')}
          </div>
          {!ro && <UnassignedNotice sites={stored.sites ?? []} />}
          <ul className="space-y-3">
            {sites.map((s, i) => (
              <WebsiteCard key={s.id} site={s} error={tried ? problems[i] : ''} first={i === 0} last={i === sites.length - 1} readOnly={ro} defaultOpen={sites.length === 1}
                onChange={(patch) => updateSite(i, patch)} onMove={(by) => moveSite(i, by)} onRemove={() => setSites((list) => list.filter((_, j) => j !== i))} />
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="draft-preview" className={cn(several && 'pt-4')}>
        <h2 id="draft-preview" className="text-lg font-semibold tracking-tight">Draft preview</h2>
        <p className="mt-1 text-sm text-muted-foreground">Preview and Presentation show drafts on your website. <Link className="underline underline-offset-4" to={p.to('help', 'guides', 'visual-editing')}>How it works</Link></p>
        <fieldset disabled={ro} className="divide-y">
          {!several && (
            <SettingRow label="Preview URL" htmlFor="preview-url" description={<>Your website's draft-mode route. <code className="text-xs">{'{path}'}</code> is replaced with the page's path.</>}>
              {urlField('preview-url')}
            </SettingRow>
          )}
          <SettingRow label="Preview secret" htmlFor="preview-secret" description={several ? 'Every website has the same secret in its environment.' : 'Your website has the same secret in its environment.'}>
            <SecretField value={preview.secret} onChange={(secret) => setPreview({ ...preview, secret })} />
          </SettingRow>
          <SettingRow label="Connection" description="Opens draft mode on your website from the server, as Presentation does.">
            <PreviewTest unsaved={dirty} />
          </SettingRow>
        </fieldset>
      </section>

      <Advanced title="Advanced" hint={several ? 'Shared preview URL, other preview addresses' : 'Other preview addresses'} inUse={!!stored.preview?.origins?.length || (several && !!stored.preview?.url)} testId="websites-advanced">
        <fieldset disabled={ro} className="-my-4 divide-y">
          {several && (
            <SettingRow label="Shared preview URL" htmlFor="preview-url-shared" description={<>Used when a website above has no preview URL. <code className="text-xs">{'{site}'}</code> is replaced with its ID.</>}>
              {urlField('preview-url-shared')}
            </SettingRow>
          )}
          <SettingRow label="Other preview addresses" htmlFor="preview-origins" description="Presentation may also show these, for example a staging website. One per line. Reload the Studio after a change.">
            <Textarea id="preview-origins" value={preview.origins} onChange={(e) => setPreview({ ...preview, origins: e.target.value })} rows={2} placeholder="https://preview.example.com" className="font-mono text-xs" />
          </SettingRow>
        </fieldset>
      </Advanced>

      {!several && !ro && originOf(stored.preview?.url) && (
        <SettingRow label="More websites" description="Publish the same content to several websites, each with its own address, preview and languages." className="border-t">
          {addButton()}
        </SettingRow>
      )}
      <p className="text-sm text-muted-foreground">Other apps that call the API from a browser are under <Link className="underline underline-offset-4" to={p.to('settings', 'api', 'cors')}>API › CORS origins</Link>.</p>
      {!ro && <SaveBar dirty={dirty} saving={saving} onReset={() => { setPreview(initPreview()); setSites(initSites()); setTried(false) }} label="Save websites" />}
    </form>
    {/* Outside the form: React sends the dialog's own submit up to it. */}
    {!ro && <ConnectWebsiteDialog open={!!connect} add={connect === 'add'} onOpenChange={(o) => { if (!o) setConnect(null) }} />}
  </>)
}

/** TES-730: masked until Show; a text input drawn as dots, so no password manager offers to save it. */
function SecretField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [show, setShow] = useState(false)
  return (
    <InputGroup>
      <InputGroupInput id="preview-secret" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Not set"
        className={cn('font-mono text-xs', value && !show && '[-webkit-text-security:disc]')} autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-masked={!show || undefined} />
      {value && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="icon-xs" className="text-muted-foreground" aria-label={show ? 'Hide the preview secret' : 'Show the preview secret'} aria-pressed={show} title={show ? 'Hide' : 'Show'} onClick={() => setShow((v) => !v)}>{show ? <EyeOff /> : <Eye />}</InputGroupButton>
          <CopyButton text={value} label="Copy the preview secret" size="icon-sm" variant="ghost" className="size-6 text-muted-foreground" />
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}

/** 0.12.1: call every website's draft-mode route from the server, as Presentation does, and explain what is wrong. */
function PreviewTest({ unsaved }: { unsaved: boolean }) {
  const p = useProject()
  const c = usePreviewCheck(p.pid, p.ds)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" variant="outline" onClick={() => c.run()} disabled={c.running || unsaved}>{c.running ? <Loader2 className="animate-spin" /> : <PlugZap />}Test preview URL</Button>
        {unsaved && <span className="text-xs text-muted-foreground">Save first: the test uses the saved values.</span>}
      </div>
      {c.error && <ActionError title="Could not check the preview" error={c.error} />}
      {c.result && <div role="status" className="rounded-lg border p-3"><PreviewCheckList result={c.result} pid={p.pid} ds={p.ds} /></div>}
    </div>
  )
}
