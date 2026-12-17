// Type builder: a live preview of the form editors get, drawn with the editor's own inputs from the draft. Typing works
// (to try a condition or a select), nothing is saved. A field that cannot be drawn before the type is saved says so
// instead of breaking the preview.
import { inGroup } from '@separecms/groups'
import { Component, useMemo, useState, type ReactNode } from 'react'
import { Eye } from 'lucide-react'
import { toTypeDef, type Draft } from '@separecms/type-editor'
import { useProject } from '@/lib/project'
import type { FieldDef, SchemaDef, TypeDef } from '@/lib/types'
import { FormCtx, type FormContextValue } from '@/fields/context'
import { FieldList } from '@/fields/Field'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmptyState } from '@/components/app/common'

class Boundary extends Component<{ children: ReactNode; resetKey: string }, { failed: boolean; key: string }> {
  state = { failed: false, key: this.props.resetKey }
  static getDerivedStateFromError() { return { failed: true } }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { failed: boolean; key: string }) { return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null }
  render() {
    return this.state.failed
      ? <EmptyState icon={Eye} role="status" variant="card" size="compact" title="This form cannot be previewed until the type is saved">The fields list shows what it will contain.</EmptyState>
      : this.props.children
  }
}

export function FormPreview({ draft }: { draft: Draft }) {
  const p = useProject()
  const typeDef = useMemo(() => toTypeDef(draft) as unknown as TypeDef, [draft])
  const schema = useMemo<SchemaDef>(() => ({ types: [...p.schema.types.filter((t) => t.name !== typeDef.name), typeDef] }), [p.schema, typeDef])
  const [doc, setDoc] = useState<Record<string, any>>({ _type: typeDef.name, _id: 'preview' })
  const [tab, setTab] = useState('all')
  const groups = typeDef.groups ?? []
  const group = groups.some((g) => g.name === tab) ? tab : 'all'
  const fields = (typeDef.fields ?? []).filter((f: FieldDef) => f.hidden !== true && (group === 'all' || inGroup(f, group))) // TES-859
  const ctx: FormContextValue = {
    pid: p.pid, ds: p.ds, papi: p.papi, schema, typeDef, locale: p.defaultLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap: new Map(), focus: null, readOnly: false, doc, to: p.to,
  }
  const hidden = (typeDef.fields ?? []).filter((f: FieldDef) => f.hidden === true).length
  return (
    <div data-testid="form-preview" className="mx-auto w-full max-w-3xl space-y-4">
      <p className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"><Eye className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>This is the form editors get. Try it: conditions, options and rules react as you type. Nothing here is saved.{hidden > 0 && ` ${hidden} hidden ${hidden === 1 ? 'field is' : 'fields are'} not shown.`}</span></p>
      {groups.length > 0 && (
        <Tabs value={group} onValueChange={setTab}>
          <TabsList className="max-w-full overflow-x-auto"><TabsTrigger value="all">All fields</TabsTrigger>{groups.map((g) => <TabsTrigger key={g.name} value={g.name}>{g.title}</TabsTrigger>)}</TabsList>
        </Tabs>
      )}
      <div className="rounded-xl border bg-card p-4 sm:p-6">
        {fields.length === 0
          ? <EmptyState size="compact" title={group === 'all' ? 'No fields to show yet' : 'No field is in this tab yet'} />
          : (
            <Boundary resetKey={JSON.stringify(typeDef)}>
              <FormCtx.Provider value={ctx}>
                <FieldList fields={fields} value={doc} onChange={setDoc} path="" fieldsets={typeDef.fieldsets} />
              </FormCtx.Provider>
            </Boundary>
          )}
      </div>
    </div>
  )
}
