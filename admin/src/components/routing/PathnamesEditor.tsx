// TES-248: app-defined routes with a translated path per language (`i18n.pathnames`, like next-intl). The key is the
// app's internal route (`/contact`, `/shop/{category}`); each language may give it another public path.
import { useState } from 'react'
import { Plus, Route, X } from 'lucide-react'
import type { Language, Pathnames } from '@/lib/routing'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/app/common'

const KEY_RE = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_][a-zA-Z0-9_]*\})(?:\/(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_][a-zA-Z0-9_]*\}))*$/

export function PathnamesEditor({ value, languages, readOnly, issueAt, onChange }: {
  value: Pathnames; languages: Language[]; readOnly: boolean; issueAt: (path: string) => string[]; onChange: (next: Pathnames) => void
}) {
  const [draftKey, setDraftKey] = useState('')
  const entries = Object.entries(value)
  const asMap = (v: Pathnames[string]): Record<string, string> => (typeof v === 'string' ? Object.fromEntries(languages.map((l) => [l.id, v])) : { ...v })
  const setLang = (key: string, lang: string, path: string) => {
    const m = asMap(value[key])
    if (path.trim()) m[lang] = path.trim(); else delete m[lang]
    onChange({ ...value, [key]: m })
  }
  const remove = (key: string) => { const next = { ...value }; delete next[key]; onChange(next) }
  const keyErr = draftKey && !KEY_RE.test(draftKey) ? 'An app path like /contact or /shop/{category}' : draftKey && value[draftKey] !== undefined ? 'Already listed' : ''
  const add = () => { if (!draftKey || keyErr) return; onChange({ ...value, [draftKey]: {} }); setDraftKey('') }
  return (
    <div className="space-y-3">
      {entries.length === 0 && <EmptyState icon={Route} title="No app routes" variant="card" size="compact">Add <code className="text-xs">/contact</code> to give your contact page a translated URL.</EmptyState>}
      {entries.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-lg border">
          {entries.map(([key, v]) => {
            const m = asMap(v)
            const errors = issueAt(`i18n.pathnames.${key}`)
            return (
              <li key={key} className="space-y-2 px-3 py-3">
                <div className="flex items-center gap-2">
                  <Route className="size-4 shrink-0 text-muted-foreground" />
                  <code className="min-w-0 flex-1 truncate font-mono text-sm font-medium">{key}</code>
                  {!readOnly && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove the app route ${key}`} onClick={() => remove(key)}><X /></Button>}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {languages.map((l) => (
                    <label key={l.id} className="flex items-center gap-2 text-xs">
                      <span className="w-10 shrink-0 font-mono font-semibold uppercase">{l.id}</span>
                      <Input value={m[l.id] ?? ''} readOnly={readOnly} placeholder={key} className="h-7 font-mono text-xs" aria-label={`${key} in ${l.title}`}
                        aria-invalid={errors.some((e) => e.includes(l.id)) || undefined} onChange={(e) => setLang(key, l.id, e.target.value)} />
                    </label>
                  ))}
                </div>
                {errors.length > 0 && <p className="text-xs text-destructive" role="alert">{errors.join(' · ')}</p>}
              </li>
            )
          })}
        </ul>
      )}
      {!readOnly && (
        <div className="space-y-1">
          <div className="flex gap-2">
            <Input value={draftKey} onChange={(e) => setDraftKey(e.target.value.trim())} placeholder="/contact" className="h-8 max-w-64 font-mono text-xs" aria-label="New app route"
              aria-invalid={!!keyErr || undefined} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
            <Button type="button" variant="outline" size="sm" onClick={add} disabled={!draftKey || !!keyErr}><Plus />Add route</Button>
          </div>
          {keyErr && <p className="text-xs text-destructive">{keyErr}</p>}
        </div>
      )}
    </div>
  )
}
