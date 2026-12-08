// 2026-11-17 (owner): the live preview beside a settings form (a page with `preview` in its declaration). The plugin's
// settingsPreview draws it on the server from the form's unsaved values: POST …/settings/:page/preview → an image.
// Debounced; the last picture stays while the next one renders; errors show with their hint and a retry.
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { describeError } from '@/lib/api'
import { fetchSettingsPreview, type SettingsPreviewSpec, type SettingsScope } from '@/lib/plugin-settings'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'

const SECRET_FREE = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([k]) => k !== 'sites'))

export function SettingsPreviewPanel({ scope, plugin, page, spec, values, pid, dirty }: {
  scope: SettingsScope; plugin: string; page: string; spec: SettingsPreviewSpec; values: Record<string, unknown>; pid?: string
  /** The values differ from the saved ones (the panel says the preview shows unsaved changes). */
  dirty?: boolean
}) {
  const body = JSON.stringify(SECRET_FREE(values))
  const [debounced, setDebounced] = useState(body)
  const [src, setSrc] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [nonce, setNonce] = useState(0)
  const urlRef = useRef<string | null>(null)
  useEffect(() => { const t = setTimeout(() => setDebounced(body), 450); return () => clearTimeout(t) }, [body])
  useEffect(() => {
    const ac = new AbortController()
    setBusy(true)
    fetchSettingsPreview(scope, plugin, page, JSON.parse(debounced), pid, ac.signal)
      .then((blob) => {
        const url = URL.createObjectURL(blob)
        if (urlRef.current) URL.revokeObjectURL(urlRef.current)
        urlRef.current = url
        setSrc(url); setError(null); setBusy(false)
      })
      .catch((e) => { if (!ac.signal.aborted) { setError(e); setBusy(false) } })
    return () => ac.abort()
  }, [scope, plugin, page, pid, debounced, nonce])
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current) }, [])
  const aspect = (spec.aspect ?? '16/9').replace('/', ' / ')
  const err = error ? describeError(error) : null
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="settings-preview-title" data-testid="settings-preview" data-state={error ? 'error' : busy ? 'loading' : 'ready'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="settings-preview-title" className="text-sm font-semibold">{spec.title ?? 'Preview'}</h2>
        <div className="flex items-center gap-2">
          {dirty && <Badge variant="outline" className="h-5 border-amber-500/40 px-1.5 text-[11px] font-normal text-amber-700 dark:text-amber-400">Unsaved changes shown</Badge>}
          {busy && src && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Updating the preview" />}
        </div>
      </div>
      <div className="relative w-full overflow-hidden rounded-lg border bg-muted" style={{ aspectRatio: aspect }} aria-busy={busy}>
        {!src && !error && <Skeleton className="absolute inset-0 size-full rounded-none" />}
        {src && <img src={src} alt={spec.title ?? 'Preview'} className="absolute inset-0 size-full object-cover" data-testid="settings-preview-image" />}
        {err && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/90 p-4 text-center">
            <AlertTriangle className="size-5 text-destructive" aria-hidden />
            <p className="text-sm font-medium">{err.title}</p>
            {err.description && <p className="max-w-sm text-xs text-muted-foreground">{err.description}</p>}
            <Button type="button" size="xs" variant="outline" onClick={() => setNonce((n) => n + 1)}><RefreshCw />Try again</Button>
          </div>
        )}
      </div>
      {spec.description && <p className="text-xs leading-relaxed text-muted-foreground">{spec.description}</p>}
    </section>
  )
}
