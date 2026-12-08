// WS-C: the coverage report of Settings → Languages & URLs (per language: localized fields and document translations).
// TES-517: the old Languages form (PUT …/locales) is gone; languages are edited in LanguagesUrls (PATCH …/i18n).
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { namedType } from '@/lib/schema'
import { i18nApi, i18nKeys, type LocaleCoverage } from '@/lib/sites'
import { DataTable, type Column } from '@/components/app/data-table'

type Locale = LocaleCoverage['locales'][number]

function Pct({ filled, total }: { filled: number; total: number }) {
  if (!total) return <span className="text-muted-foreground">–</span>
  const pct = Math.round((filled / total) * 100)
  return (
    <span className="inline-flex items-center gap-2 tabular-nums" title={`${filled} of ${total}`}>
      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-muted"><span className={pct === 100 ? 'block h-full bg-emerald-500' : 'block h-full bg-amber-500'} style={{ width: `${pct}%` }} /></span>{pct}%
    </span>
  )
}

/** Per-locale coverage in the current dataset: localized field values and document translations. */
export function Coverage() { // WS-K: reused by Settings → Languages & URLs
  const p = useProject()
  const q = useQuery({ queryKey: i18nKeys.coverage(p.pid, p.ds), queryFn: () => i18nApi(p.papi).coverage(p.ds) })
  const docTypes = [...new Set((q.data?.locales ?? []).flatMap((l) => Object.keys(l.documents)))]
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Coverage <span className="font-normal text-muted-foreground">· {p.ds}</span></h2>
        <p className="text-sm text-muted-foreground">How much content exists in each language. Fields counts localized values that have content in any language; documents counts translation groups per type.</p>
      </div>
      <DataTable label="Coverage" rows={q.data?.locales} rowKey={(l) => l.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} maxHeight={null} hidePager
        columns={[
          { id: 'language', header: 'Language', cell: (l) => <>
            <span className="font-medium">{l.title}</span> <span className="font-mono text-xs text-muted-foreground uppercase">{l.id}</span>{l.isDefault && <span className="ml-2 text-xs text-muted-foreground">default</span>}
            {l.fallbacks.length > 0 && <span className="block text-xs text-muted-foreground">falls back to {l.fallbacks.join(' → ')}</span>}
          </> },
          { id: 'fields', header: 'Localized fields', className: 'whitespace-nowrap', cell: (l) => <Pct {...l.fields} /> },
          ...docTypes.map((t) => ({ id: `type:${t}`, header: <Link className="hover:underline" to={p.to('translations', 'status', t)}>{namedType(p.schema, t)?.title ?? t}</Link>, className: 'whitespace-nowrap',
            cell: (l: Locale) => <Pct filled={l.documents[t]?.available ?? 0} total={l.documents[t]?.expected ?? 0} /> } satisfies Column<Locale>)),
          { id: 'usage', header: 'Documents using it', align: 'right', className: 'tabular-nums', cell: (l) => l.usage.documents },
        ] satisfies Column<Locale>[]} />
    </section>
  )
}
