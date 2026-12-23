// 0.14: "Connect your website" from the dashboard's Getting started checklist (it was a step of the removed
// new-project wizard). Address and framework → allow the origin (CORS) and set the draft preview URL with a new
// secret → create a read token → the environment values for the framework's env file, and its guide.
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Eye, Globe, KeyRound, Loader2 } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import type { TokenCreated } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, SecretOnce } from '@/components/app/common'
import { FormError, useBusy } from '@/components/project-setup/parts'
import { onboardingKey } from './GettingStarted'
import { connectedPreview, draftPreviewUrl, separeUrlFor, urlPatterns } from '@/lib/connect-website'

interface Framework { id: string; title: string; envFile: string; envPrefix: string; docs: string }
/** Each framework's environment file, variable prefix and guide. */
const FRAMEWORKS: Framework[] = [
  { id: 'next', title: 'Next.js', envFile: '.env.local', envPrefix: '', docs: 'guides/frameworks/nextjs.md' },
  { id: 'astro', title: 'Astro', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/astro.md' },
  { id: 'sveltekit', title: 'SvelteKit', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/sveltekit.md' },
  { id: 'nuxt', title: 'Nuxt', envFile: '.env', envPrefix: 'NUXT_', docs: 'guides/frameworks/nuxt.md' },
  { id: 'react-router', title: 'React Router', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/react-router.md' },
  { id: 'angular', title: 'Angular', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/angular.md' },
  { id: 'other', title: 'Other', envFile: '.env', envPrefix: '', docs: 'guides/frontend-integration.md' },
]
const OTHER = FRAMEWORKS[FRAMEWORKS.length - 1]

/** Controlled, so the checklist can keep it mounted while the item it opened from turns done and disappears. */
export function ConnectWebsiteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  // The project and the checklist refresh when the dialog closes. Earlier, a new preview origin would reload the page
  // for its CSP (TES-287) and lose the read token shown once.
  const change = (o: boolean) => { onOpenChange(o); if (!o) { qc.invalidateQueries({ queryKey: onboardingKey(p.pid) }); qc.invalidateQueries({ queryKey: qk.project(p.pid) }) } }
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        {open && <ConnectWebsite onDone={() => change(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function ConnectWebsite({ onDone }: { onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [url, setUrl] = useState(() => { try { return new URL(p.project.settings.preview?.url ?? '').origin } catch { return 'http://localhost:3000' } })
  const [fw, setFw] = useState('next')
  const [origin, setOrigin] = useState<string | null>(null)
  const [secret, setSecret] = useState('')
  const [token, setToken] = useState<TokenCreated | null>(null)
  const { busy, error, run } = useBusy()
  const f = FRAMEWORKS.find((x) => x.id === fw) ?? OTHER
  // TES-746: {path} is each document's URL from Settings › Languages & URLs; say which patterns fill it.
  const patterns = urlPatterns(p.project.settings.i18n?.permalinks as Record<string, unknown> | undefined)
  const pathNote = (
    <p className="text-xs text-muted-foreground" data-testid="connect-path-note">
      Previews open <code className="font-mono">/api/draft-mode/enable?redirect={'{path}'}</code>, where <code className="font-mono">{'{path}'}</code> is the document's URL
      {patterns.length
        ? <> from <Link className="underline underline-offset-4" to={p.to('settings', 'languages')} onClick={onDone}>Languages &amp; URLs</Link> ({patterns.slice(0, 2).map(([t, x]) => `${t}: ${x}`).join(', ')}{patterns.length > 2 ? ', …' : ''}).</>
        : <>: <code className="font-mono">/&lt;slug&gt;</code> until a type has a URL pattern in <Link className="underline underline-offset-4" to={p.to('settings', 'languages')} onClick={onDone}>Languages &amp; URLs</Link> (for pages under a prefix such as /blog).</>}
    </p>
  )

  const connect = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      let o: string
      try { const u = new URL(url.trim()); if (!/^https?:$/.test(u.protocol)) throw new Error(); o = u.origin } catch { throw new ApiError(400, { code: 'bad_request', message: 'Enter the full address, e.g. https://www.example.com or http://localhost:3000' }) }
      try { await p.papi.send('/cors', { body: { origin: o } }) } catch (err) { if (!(err instanceof ApiError && err.status === 409)) throw err }
      const current = await p.papi.get<{ project: { settings: { preview?: { secret?: string } } } }>('') // the stored secret, not a cached one
      const preview = connectedPreview(o, current.project.settings.preview?.secret, () => {
        const b = new Uint8Array(24); crypto.getRandomValues(b)
        return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      })
      await p.papi.send('', { method: 'PATCH', body: { settings: { preview } } })
      setSecret(preview.secret)
      setOrigin(o)
    })
  }
  const createToken = () => run(async () => {
    setToken(await p.papi.send<TokenCreated>('/tokens', { body: { label: `Website ${new URL(origin!).host} (read)`, role: 'viewer' } }))
    qc.invalidateQueries({ queryKey: ['tokens', p.pid] })
  })

  if (!origin) return (
    <form className="space-y-5" onSubmit={connect}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Globe className="size-5" />Connect your website</DialogTitle>
        <DialogDescription>Separe allows requests from this address (CORS) and sets up draft previews. A development server works too; add the production address later.</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="connect-url">Website address</Label>
        <Input id="connect-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} required autoFocus placeholder="https://www.example.com" />
        {pathNote}
      </div>
      <div className="space-y-2">
        <Label htmlFor="connect-framework">Framework</Label>
        <Select value={fw} onValueChange={setFw}>
          <SelectTrigger id="connect-framework" className="w-full sm:w-64"><SelectValue placeholder="Choose" /></SelectTrigger>
          <SelectContent>{FRAMEWORKS.map((x) => <SelectItem key={x.id} value={x.id}>{x.title}</SelectItem>)}</SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">Picks the environment file and the guide.</p>
      </div>
      <FormError error={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Globe />}Connect website</Button>
      </DialogFooter>
    </form>
  )

  const env = [
    `${f.envPrefix}SEPARE_URL=${separeUrlFor(location.origin, p.api?.url)}`,
    `${f.envPrefix}SEPARE_PROJECT_ID=${p.pid}`,
    `${f.envPrefix}SEPARE_DATASET=${p.project.settings.defaultDataset}`,
    `${f.envPrefix}SEPARE_READ_TOKEN=${token?.secret ?? '<create a read token above>'}`,
    `${f.envPrefix}SEPARE_PREVIEW_SECRET=${secret}`,
  ].join('\n')
  return (
    <div className="space-y-5">
      <DialogHeader>
        <DialogTitle>Website connected</DialogTitle>
        <DialogDescription>Put these values in <code className="font-mono">{f.envFile}</code> of your {f.title === 'Other' ? 'site' : `${f.title} site`}; never commit that file.</DialogDescription>
      </DialogHeader>
      <ul className="space-y-1.5 text-sm">
        <li className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-emerald-600" /><span className="min-w-0">Requests from <span className="font-medium break-all">{origin}</span> are allowed (CORS)</span></li>
        <li className="flex gap-2"><Eye className="mt-0.5 size-4 shrink-0 text-emerald-600" /><span className="min-w-0">Draft previews open <code className="font-mono text-xs break-all">{draftPreviewUrl(origin)}</code> (change it in <Link className="underline underline-offset-4" to={p.to('settings', 'websites')} onClick={onDone}>Websites</Link>)</span></li>
        <li className="flex gap-2"><KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />{token ? 'Read token created (shown once below)' : 'The website needs a read token for drafts and private datasets'}</li>
      </ul>
      {!token && <Button type="button" onClick={createToken} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}Create a read token</Button>}
      {token && <SecretOnce title="Copy these values now" description="The read token is shown only once." />}
      <CodeBlock label={f.envFile} code={env} lang="env" />
      <FormError error={error} />
      <p className="text-sm text-muted-foreground">Next: the <Link className="font-medium text-foreground underline underline-offset-4" to={p.to('help', ...f.docs.replace(/\.md$/, '').split('/'))} onClick={onDone}>{f.title === 'Other' ? 'frontend integration' : f.title} guide</Link> shows the data module, previews and revalidation.</p>
      <DialogFooter><Button onClick={onDone}><Check />Done</Button></DialogFooter>
    </div>
  )
}
