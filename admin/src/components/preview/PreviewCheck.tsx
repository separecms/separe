// 0.12.1: "Test the preview URL". The Studio cannot read the Presentation frame (another origin), so when the website
// answers "Invalid secret" the editor would only see that raw text. These pieces ask the server to call the site's
// draft-mode route (POST …/preview/:dataset/check) and explain the answer: Presentation shows the problem over the
// frame, Settings → General has a "Test preview URL" button. Guide: docs/guides/visual-editing.md#check-the-preview-connection.
import { useCallback, useState } from 'react'
import { Link } from 'react-router'
import { CircleAlert, CircleCheck, Loader2, RotateCw, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { CodeBlock } from '@/components/app/common'
import { describeError } from '@/lib/api'
import { docSlug } from '@/lib/docs'
import { previewApi, type PreviewCheck, type PreviewCheckResult, type PreviewCheckStatus } from '@/lib/presentation'
import { cn } from '@/lib/utils'

const TITLES: Record<PreviewCheckStatus, string> = {
  ok: 'The website accepted the preview',
  invalid_secret: 'The website rejected the preview secret',
  not_found: 'The draft-mode URL does not exist on the website',
  method_not_allowed: 'The draft-mode route does not accept the Studio\'s request',
  site_error: 'The website answered with an error',
  unreachable: 'The Separe server could not reach the website',
  blocked: 'The Separe server does not call private addresses',
  no_preview_url: 'No draft-mode URL is set',
  no_secret: 'No preview secret is set',
}
/** Problems that are surely on the website or in the settings (the others may still work in the browser). */
const HARD: PreviewCheckStatus[] = ['invalid_secret', 'not_found', 'method_not_allowed', 'site_error']

export const previewDocsPath = (to: (...s: string[]) => string) => `${to('help')}/${docSlug('guides/visual-editing.md')}#check-the-preview-connection`

/** Run the check for one site (or all) and keep the result. */
export function usePreviewCheck(pid: string, ds: string) {
  const [state, setState] = useState<{ running: boolean; result: PreviewCheckResult | null; error: string | null }>({ running: false, result: null, error: null })
  const run = useCallback(async (opts: { site?: string; path?: string } = {}) => {
    setState((s) => ({ ...s, running: true, error: null }))
    try {
      const result = await previewApi(pid, ds).check(opts)
      setState({ running: false, result, error: null })
      return result
    } catch (e) {
      const d = describeError(e)
      setState({ running: false, result: null, error: d.description ? `${d.title}: ${d.description}` : d.title })
      return null
    }
  }, [pid, ds])
  const reset = useCallback(() => setState({ running: false, result: null, error: null }), [])
  return { ...state, run, reset }
}

/** The fix for a rejected secret, spelled out: the env variable on the site and the route that checks it. */
function SecretFix({ pid, ds }: { pid: string; ds: string }) {
  return (
    <div className="space-y-2">
      <ol className="list-decimal space-y-1 pl-4">
        <li>Copy the secret from <span className="font-medium text-foreground">Settings › Websites › Draft preview</span> (project admins see it).</li>
        <li>Set it on the website as <code className="font-mono text-xs">SEPARE_PREVIEW_SECRET</code> (for example in <code className="font-mono text-xs">.env.local</code>) and restart the site.</li>
        <li>The draft-mode route must check that variable, for this project and dataset:</li>
      </ol>
      <CodeBlock lang="ts" code={`// app/api/draft-mode/enable/route.ts\nexport const { GET, POST } = defineEnableDraftMode({\n  secret: process.env.SEPARE_PREVIEW_SECRET!,\n  projectId: '${pid}',\n  dataset: '${ds}',\n})`} />
    </div>
  )
}

/** One site's result: what happened, what the site answered and how to fix it. */
export function PreviewCheckItem({ check, pid, ds, className }: { check: PreviewCheck; pid: string; ds: string; className?: string }) {
  const ok = check.status === 'ok'
  const Icon = ok ? CircleCheck : HARD.includes(check.status) ? CircleAlert : TriangleAlert
  return (
    <li className={cn('flex min-w-0 gap-2.5 text-sm', className)} data-testid={`preview-check-${check.status}`}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', ok ? 'text-emerald-600' : HARD.includes(check.status) ? 'text-destructive' : 'text-amber-600')} aria-hidden />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-medium">{check.label !== 'Preview' ? `${check.label}: ` : ''}{check.notRunning ? 'The website is not running (nothing answers at this address)' : TITLES[check.status]}{check.httpStatus && !ok ? ` (${check.httpStatus})` : ''}</p>
        {check.url && <p className="font-mono text-xs break-all text-muted-foreground">{check.url}</p>}
        {check.response && !ok && <p className="text-xs text-muted-foreground">The website answered: <q className="text-foreground">{check.response}</q></p>}
        {!ok && (check.status === 'invalid_secret'
          ? <div className="text-xs text-muted-foreground"><SecretFix pid={pid} ds={ds} /></div>
          : check.hint && <p className="text-xs text-muted-foreground">{check.hint}</p>)}
      </div>
    </li>
  )
}

/** The result list (Settings › Websites). */
export function PreviewCheckList({ result, pid, ds }: { result: PreviewCheckResult; pid: string; ds: string }) {
  return <ul className="space-y-3" aria-label="Preview check" role="list">{result.checks.map((c) => <PreviewCheckItem key={c.site || 'preview'} check={c} pid={pid} ds={ds} />)}</ul>
}

/** "localhost:3000" for a URL (its host), or null. */
const hostOf = (url: string | null) => { try { return url ? new URL(url).host : null } catch { return null } }
const LOOPBACK = /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i

/** TES-748: the first sentence, for an editor: what is wrong with the website, in words they can pass on. */
function editorLead(c: PreviewCheck): string {
  const at = hostOf(c.url)
  const site = at ? `the website at ${at}` : 'the website'
  if (c.status === 'unreachable') return c.notRunning ? `${site} is not running` : `${site} is not answering`
  if (c.status === 'site_error') return `${site} answered with an error`
  if (c.status === 'blocked') return `the Separe server cannot check the website at ${at ?? 'this address'}`
  if (c.status === 'no_preview_url') return 'no website is set up for previews'
  return `${site} is not set up for previews yet`
}

/**
 * Presentation: the frame shows the website's raw answer, so the problem goes above it. TES-748: it leads with a sentence
 * an editor can act on (the website is not running, ask who runs it); the developer detail is under "Technical
 * details", and only admins get the settings and the guide. Shown for a result that is not ok. TES-780: in the demo
 * project (the server sends `demoWebsite`) with the website on this computer not running, it shows the command that starts it.
 */
export function PreviewProblem({ result, pid, ds, settingsHref, docsHref, demoHref, running, onRetry, onDismiss }: {
  result: PreviewCheckResult; pid: string; ds: string
  /** Admins only: Settings › Websites, and the guide (developer docs) under the details. */
  settingsHref?: string; docsHref: string
  /** The demo project's page in Help ("The website"), next to the command that starts the demo's website. */
  demoHref?: string
  running: boolean; onRetry: () => void; onDismiss: () => void
}) {
  const bad = result.checks.filter((c) => c.status !== 'ok')
  if (!bad.length) return null
  const hard = bad.some((c) => HARD.includes(c.status) || c.notRunning)
  const local = bad.some((c) => LOOPBACK.test(hostOf(c.url) ?? ''))
  const admin = !!settingsHref
  const demo = local && bad.some((c) => c.notRunning) ? result.demoWebsite : undefined
  return (
    <Alert className={cn('relative max-h-[45svh] shrink-0 overflow-y-auto rounded-none border-x-0 border-t-0 pr-10 lg:max-h-[55%]', hard ? 'border-destructive/30 bg-destructive/5' : 'border-amber-500/40 bg-amber-500/5')} data-testid="preview-problem">
      {hard ? <CircleAlert className="text-destructive" /> : <TriangleAlert className="text-amber-600" />}
      <AlertTitle data-testid="preview-problem-title">Preview is not available: {editorLead(bad[0])}</AlertTitle>
      <AlertDescription className="min-w-0 space-y-3">
        <p>
          {admin ? 'Ask the person who runs the website to start it or set up previews, or check the preview settings.' : 'Ask the person who runs the website, or a project admin, to start it or set up previews.'}
        </p>
        {demo && (
          <div className="space-y-2" data-testid="preview-demo-website">
            <p>This is the demo project: Preview shows the demo's website, the Next.js example, which runs on its own. Start it on your computer:</p>
            <CodeBlock lang="bash" label="Terminal" code={demo.command} copyLabel="Copy command" />
            <p className="text-xs text-muted-foreground">
              It downloads the example, creates its tokens and starts it at localhost:3000. It needs an admin token (<code className="font-mono">--token</code>), or run it where the server is installed.
              {demoHref && <> <Link className="font-medium text-foreground underline underline-offset-2" to={demoHref}>The demo website</Link></>}
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onRetry} disabled={running}>{running ? <Loader2 className="animate-spin" /> : <RotateCw />}Check again</Button>
          {settingsHref && <Button size="sm" variant="outline" asChild><Link to={settingsHref}>Preview settings</Link></Button>}
        </div>
        <details className="text-xs" data-testid="preview-problem-details">
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">Technical details</summary>
          <div className="mt-2 space-y-3">
            <p>The frame shows the website's own answer. Separe called the draft-mode route the same way and found this:</p>
            <ul className="space-y-3" role="list">{bad.map((c) => <PreviewCheckItem key={c.site || 'preview'} check={c} pid={pid} ds={ds} />)}</ul>
            {admin && <Button size="sm" variant="ghost" className="-ml-2" asChild><Link to={docsHref}>How to fix it</Link></Button>}
          </div>
        </details>
      </AlertDescription>
      <Button size="icon-sm" variant="ghost" className="absolute top-2 right-2" onClick={onDismiss} aria-label="Dismiss"><X /></Button>
    </Alert>
  )
}
