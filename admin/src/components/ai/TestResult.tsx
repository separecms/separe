// 0.22 (TES-336) / 0.38 (TES-383): the result of a model test, one row per model with its time and answer. Server admin › AI
// (the server's models) and a project's model set (Server admin › AI › Projects › a project) show the same component.
import { CheckCircle2, CircleX, TriangleAlert } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { KIND_LABEL, type LlmChainTest, type LlmEntryTest, type LlmTestResult } from '@/lib/ai'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

const kindLabel = (k: string | null) => (k && KIND_LABEL[k]) ?? k ?? ''
const purposeLabel = (id: string) => id.charAt(0).toUpperCase() + id.slice(1)

/** TES-520: the results of the purposes that have a chain of their own, one titled list per purpose. */
function PurposeResults({ purposes, testId }: { purposes: Record<string, LlmChainTest> | undefined; testId: string }) {
  const list = Object.entries(purposes ?? {})
  if (!list.length) return null
  return (
    <>
      {list.map(([id, t]) => (
        <div key={id} className="mt-3 w-full min-w-0" data-testid={`${testId}-purpose`} data-purpose={id}>
          <p className="text-xs font-medium text-foreground">{purposeLabel(id)}</p>
          <Results results={t.results} testId={`${testId}-purpose-model`} />
        </div>
      ))}
    </>
  )
}

export function TestResult({ r, testId = 'instance-ai-result' }: { r: LlmTestResult | { error: unknown }; testId?: string }) {
  if ('error' in r) {
    const e = r.error
    const d = e instanceof ApiError ? e.details as { code?: string; response?: unknown; field?: string; results?: LlmEntryTest[]; purposes?: Record<string, LlmChainTest> } | undefined : undefined
    return (
      <Alert variant="destructive" data-testid={testId} data-result="error">
        <CircleX />
        <AlertTitle>{(e as Error).message}</AlertTitle>
        <AlertDescription className="min-w-0">
          {e instanceof ApiError && e.hint && <p className="text-foreground">{e.hint}</p>}
          {!d?.results && d?.response != null && <p className="mt-1 font-mono text-xs break-all text-muted-foreground">Provider: {typeof d.response === 'string' ? d.response : JSON.stringify(d.response)}</p>}
          {d?.results && <Results results={d.results} testId={testId} />}
          <PurposeResults purposes={d?.purposes} testId={testId} />
          {e instanceof ApiError && <p className="mt-1 font-mono text-[11px] text-muted-foreground">{e.code}</p>}
        </AlertDescription>
      </Alert>
    )
  }
  const partial = !r.ok
  return (
    <Alert className={partial ? 'border-amber-500/40 bg-amber-500/5' : 'border-emerald-500/30 bg-emerald-500/5'} data-testid={testId} data-result={partial ? 'partial' : 'ok'}>
      {partial ? <TriangleAlert className="text-amber-600" /> : <CheckCircle2 className="text-emerald-600" />}
      <AlertTitle>{partial ? 'Some fallbacks did not answer' : r.results.length > 1 ? 'Every model answered' : 'The connection works'}</AlertTitle>
      <AlertDescription className="min-w-0"><p>{r.summary}</p><Results results={r.results} testId={testId} /><PurposeResults purposes={r.purposes} testId={testId} /></AlertDescription>
    </Alert>
  )
}

function Results({ results, testId }: { results: LlmEntryTest[]; testId: string }) {
  return (
    <ol className="mt-2 w-full min-w-0 space-y-2">
      {results.map((x) => (
        <li key={x.index} className="min-w-0 rounded-md border bg-background/60 px-3 py-2 text-sm" data-testid={`${testId}-row`} data-ok={x.ok ? 'true' : 'false'}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {x.ok ? <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" /> : <CircleX className="size-3.5 shrink-0 text-destructive" />}
            <span className="text-xs text-muted-foreground">{x.index === 0 ? 'Main' : `Fallback ${x.index}`}</span>
            <span className="min-w-0 font-mono text-xs break-all text-foreground">{x.model}</span>
            <span className="text-xs text-muted-foreground">{kindLabel(x.provider)}</span>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{x.ms} ms{x.usage?.costUsd != null ? ` · $${x.usage.costUsd}` : ''}</span>
          </div>
          {x.ok ? <p className="mt-1 text-foreground break-words">“{x.answer}”</p>
            : <p className="mt-1 text-destructive break-words">{x.error?.message}{x.error?.hint && <span className="block text-muted-foreground">{x.error.hint}</span>}</p>}
        </li>
      ))}
    </ol>
  )
}
