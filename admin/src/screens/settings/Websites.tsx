// 0.17: Settings › Websites, the one place to connect a website (audit #6). "Connect a website" (the guided dialog:
// address → CORS origin, draft preview and secret, read token, env file), the draft preview route (it was in General)
// and the sites that share this content (it was Settings › Sites). CORS origins for other callers stay in API.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Globe, Loader2, PlugZap } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { ActionError, CopyButton } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { Textarea } from '@/components/ui/textarea'
import { ConnectWebsiteDialog } from '@/components/onboarding/ConnectWebsiteDialog'
import { PreviewCheckList, usePreviewCheck } from '@/components/preview/PreviewCheck' // 0.12.1
import { SitesSettings } from '@/screens/i18n/SitesSettings'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { SaveBar } from '@/components/app/SaveBar' // TES-674: it guards unsaved changes too

export function WebsitesSettings() {
  const p = useProject()
  const [connect, setConnect] = useState(false)
  const admin = p.can('admin') && !p.project.archivedAt
  return (
    <div className="space-y-10">
      <div className="space-y-6">
        <SettingsHeader title="Websites"
          description={<>Connect the website that shows this content: Separe allows its address (CORS), opens its draft-mode route for previews and gives it a read token. Other browser callers are under <Link className="underline underline-offset-2" to={p.to('settings', 'api', 'cors')}>API › CORS origins</Link>.</>}
          actions={admin && <Button onClick={() => setConnect(true)} data-testid="connect-website"><Globe />Connect a website</Button>} />
        <ReadOnlyNotice />
        <PreviewSettings />
      </div>
      <SitesSettings />
      {admin && <ConnectWebsiteDialog open={connect} onOpenChange={setConnect} />}
    </div>
  )
}

/** The project's draft preview route (TES-009): Preview and Presentation open it; sites may set their own. */
function PreviewSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const s = p.project.settings
  const init = () => ({ url: s.preview?.url ?? '', secret: s.preview?.secret ?? '', origins: (s.preview?.origins ?? []).join('\n') })
  const [f, setF] = useState(init)
  const [saving, setSaving] = useState(false)
  const [showSecret, setShowSecret] = useState(false)
  useEffect(() => setF(init()), [p.project])
  const ro = !p.can('admin') || !!p.project.archivedAt
  const dirty = JSON.stringify(f) !== JSON.stringify(init())
  const save = async () => {
    setSaving(true)
    try {
      // TES-016: settings deep-merge on the server and null clears a key: an emptied secret is sent as null.
      // TES-009: extra origins the Presentation tool may frame (one per line); arrays replace on merge.
      const origins = f.origins.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)
      const preview = f.url || origins.length ? { url: f.url || null, secret: f.secret || null, origins: origins.length ? origins : null } : null
      await p.papi.patchProject({ settings: { preview } })
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success('Preview saved')
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); save() }} className="divide-y border-y" aria-label="Draft preview">
      <SettingRow label="Draft preview" description={<>Your site's draft-mode route; Preview and Presentation open it. <code className="text-xs">{'{path}'}</code> is replaced with the page path. The secret never goes into a URL: the Studio posts a short-lived token signed with it. <Link className="underline underline-offset-2" to={p.to('help', 'guides', 'visual-editing')}>Visual editing</Link></>}>
        <fieldset disabled={ro} className="space-y-2">
          <Input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://site.com/api/draft-mode/enable?redirect={path}" aria-label="Preview URL" className="font-mono text-xs" />
          {/* TES-730: masked until Show; a text input drawn as dots, so no password manager offers to save it. */}
          <InputGroup>
            <InputGroupInput value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} placeholder="Preview secret (optional)" aria-label="Preview secret"
              className={cn('font-mono text-xs', f.secret && !showSecret && '[-webkit-text-security:disc]')} autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-masked={!showSecret || undefined} />
            {f.secret && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" className="text-muted-foreground" aria-label={showSecret ? 'Hide the preview secret' : 'Show the preview secret'} aria-pressed={showSecret} title={showSecret ? 'Hide' : 'Show'} onClick={() => setShowSecret((v) => !v)}>{showSecret ? <EyeOff /> : <Eye />}</InputGroupButton>
                <CopyButton text={f.secret} label="Copy the preview secret" size="icon-sm" variant="ghost" className="size-6 text-muted-foreground" />
              </InputGroupAddon>
            )}
          </InputGroup>
          <Textarea value={f.origins} onChange={(e) => setF({ ...f, origins: e.target.value })} rows={2} placeholder={'Other preview origins, one per line\nhttps://preview.example.com'} aria-label="Preview origins" className="font-mono text-xs" />
          <p className="text-xs text-muted-foreground">Presentation frames only these origins, the preview URL's and your sites' (below). Reload the Studio after changing them.</p>
          {!ro && <div className="flex pt-1"><SaveBar variant="inline" dirty={dirty} saving={saving} onReset={() => setF(init())} label="Save preview" /></div>}
        </fieldset>
        <PreviewTest unsaved={dirty} />
      </SettingRow>
    </form>
  )
}

/** 0.12.1: call every site's draft-mode route from the server, as Presentation does, and explain what is wrong. */
function PreviewTest({ unsaved }: { unsaved: boolean }) {
  const p = useProject()
  const c = usePreviewCheck(p.pid, p.ds)
  return (
    <div className="space-y-3 pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" variant="outline" size="sm" onClick={() => c.run()} disabled={c.running || unsaved}>{c.running ? <Loader2 className="animate-spin" /> : <PlugZap />}Test preview URL</Button>
        <span className="text-xs text-muted-foreground">{unsaved ? 'Save first: the test uses the saved URL and secret.' : 'Opens draft mode on your site from the server, as Presentation does.'}</span>
      </div>
      {c.error && <ActionError title="Could not check the preview" error={c.error} />}
      {c.result && <div role="status" className="rounded-lg border p-3"><PreviewCheckList result={c.result} pid={p.pid} ds={p.ds} /></div>}
    </div>
  )
}
