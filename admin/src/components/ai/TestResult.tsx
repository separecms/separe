// 0.22 (TES-336) / 0.38 (TES-383): the result of a model test, one row per model with its time and answer. Server admin › AI
// (the server's models) and a project's model set (Server admin › AI › Projects › a project) show the same component.
import { CheckCircle2, CircleHelp, CircleX, TriangleAlert } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { KIND_LABEL, type LlmChainTest, type LlmEntryTest, type LlmTestResult } from '@/lib/ai'
import { Notice } from '@/components/app/Notice'
import { ActionError } from '@/components/app/common'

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
    // TES-813: the shared ActionError (message, code, hint, Details); the provider's answer and the rows of each model below.
    return (
      <ActionError error={e} data-testid={testId} data-result="error">
        {!d?.results && d?.response != null && <p className="mt-1 font-mono text-xs break-all text-muted-foreground">Provider: {typeof d.response === 'string' ? d.response : JSON.stringify(d.response)}</p>}
        {d?.results && <Results results={d.results} testId={testId} />}
        <PurposeResults purposes={d?.purposes} testId={testId} />
      </ActionError>
    )
  }
  const partial = !r.ok
  const limits = [r, ...Object.values(r.purposes ?? {})].some((t) => t.results.some((x) => x.checks?.some((c) => c.status === 'warn')))
  return (
    <Notice tone={partial || limits ? 'warn' : 'ok'} title={partial ? 'Some fallbacks did not answer' : limits ? 'The connection works, with limits' : r.results.length > 1 ? 'Every model answered' : 'The connection works'} data-testid={testId} data-result={partial ? 'partial' : limits ? 'limits' : 'ok'}>
      <p>{r.summary}</p><Results results={r.results} testId={testId} /><PurposeResults purposes={r.purposes} testId={testId} />
    </Notice>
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
            : <p className="mt-1 text-foreground break-words">{x.error?.message}{x.error?.hint && <span className="block text-muted-foreground">{x.error.hint}</span>}</p>}
          {x.checks && (
            <ul className="mt-2 space-y-1.5">
              {x.checks.map((c) => (
                <li key={c.id} className="flex items-start gap-1.5" data-testid={`${testId}-check`} data-check={c.id} data-status={c.status}>
                  {c.status === 'ok' ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-label="Works" /> : c.status === 'warn' ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-label="Limit" /> : <CircleHelp className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-label="Not known" />}
                  <span className="min-w-0 break-words text-foreground">{c.message}.{c.fix && <span className="block text-muted-foreground">{c.fix}.</span>}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  )
}
