// TES-281: the raw definition. Edits that parse and look like a definition replace the working draft (the canvas
// follows); live validation shows beside it. This is the same JSON agents write with upsert_automation. TES-825: an
// advanced view in a sheet (the builder's ⋯ menu, Edit as JSON), not a tab: the canvas is the one step editor.
import { useEffect, useRef, useState } from 'react'
import { CodeEditor } from '@/components/app/CodeEditor'
import { CopyButton } from '@/components/app/common'
import type { AutomationDefinition } from '@/lib/automations'
import { useBuilder } from './context'
import { ProblemsList } from './ProblemsList'

const fmt = (d: AutomationDefinition) => JSON.stringify(d, null, 2)

export function JsonTab() {
  const b = useBuilder()
  const [text, setText] = useState(() => fmt(b.def))
  const [error, setError] = useState<string | null>(null)
  const own = useRef<string | null>(null)
  // Follow edits made elsewhere (canvas, panel) unless they came from this editor.
  useEffect(() => {
    const s = fmt(b.def)
    if (own.current !== s) { setText(s); setError(null) }
  }, [b.def])
  const onChange = (t: string) => {
    setText(t)
    if (!b.canWrite) return
    let v: unknown
    try { v = JSON.parse(t) } catch (e) { setError((e as Error).message); return }
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Array.isArray((v as AutomationDefinition).steps) || typeof (v as AutomationDefinition).trigger !== 'object') {
      setError('A definition is an object with id, title, trigger and steps.'); return
    }
    if ((v as AutomationDefinition).id !== b.def.id) { setError(`The id is “${b.def.id}” and cannot change here.`); return }
    setError(null)
    own.current = fmt(v as AutomationDefinition)
    b.edit(() => v as AutomationDefinition)
  }
  return (
    <div className="grid w-full gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]" data-testid="json-tab">
      <div className="min-w-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">Paste or edit the definition. Valid edits update the canvas right away; save the draft to keep them.</p>
          <CopyButton text={text} size="sm" label="Copy" />
        </div>
        <CodeEditor lang="json" label="Automation definition (JSON)" id="automation-json" value={text} onChange={onChange} invalid={!!error} minHeight={420} describedBy={error ? 'automation-json-err' : undefined} />
        {error && <p id="automation-json-err" role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <aside className="min-w-0 rounded-xl border lg:self-start" aria-label="Validation">
        <h3 className="border-b px-3 py-2 text-sm font-medium">Validation</h3>
        <ProblemsList />
      </aside>
    </div>
  )
}
