// 0.54 (N, TES-443): meta-validation of the `editor` option of document types (called from src/schema/meta.ts).
import type { FieldDef, TypeDef } from '../schema/types.ts'
import type { MetaIssue } from '../schema/fields/index.ts'
import { isObj } from '../lib/json.ts'
import { EDITOR_FIELD_NAMES, EDITOR_KEYS, EDITOR_MODES, editorOptions, isPortableText } from './expand.ts'
import { checkLayout } from './meta-layout.ts'

const SHAPE = 'editor must be an object: { "mode": "form" | "article" | "document", "title"?: "<string field>", "body"?: "<Portable Text field>", "lead"?: "<string or text field>", "image"?: "<image field>", "panels"?: [{ "name", "title"?, "position"?: "sidebar" | "below", "group"?, "fields": ["<field>", …], "collapsed"? }], "properties"?: ["<field>", …], "icon"?: true, "cover"?: true, "mentions"?: true | false | { "to"?: [{ "type": "<document type>" }], "people"?: false } }'

/**
 * Checks the `editor` option and that the type's own fields do not reuse the built-in names it adds. `inverse`: the
 * computed relations other types show on this one (TES-482; properties may list them), `documentTypes` the schema's.
 */
export function checkEditorType(t: TypeDef, path: string, inverse: ReadonlySet<string> = new Set(), documentTypes?: Set<string>, extra: ReadonlySet<string> = new Set()): MetaIssue[] {
  const o = t.editor as unknown
  const p = `${path}.editor`
  if (!isObj(o)) return [{ path: p, message: SHAPE }]
  const issues: MetaIssue[] = []
  if (t.type !== 'document') return [{ path: p, message: 'Only document types can use the editor option' }]
  if (t.taxonomy !== undefined) issues.push({ path: p, message: 'A taxonomy has its own term editor; remove the editor option' })
  if (t.singleton) issues.push({ path: p, message: isObj(o) && o.mode === 'document' ? 'A Notion-style type holds many pages and cannot be a singleton; remove singleton or the editor option' : 'A singleton keeps the standard form; remove singleton or the editor option' })
  if (isObj(t.form) && (t.form as { enabled?: unknown }).enabled !== false) issues.push({ path: p, message: 'Form submission types cannot use the editor option; remove form or the editor option' })
  for (const k of Object.keys(o)) {
    if (!(EDITOR_KEYS as readonly string[]).includes(k)) issues.push({ path: `${p}.${k}`, message: `Unknown editor option "${k}" (${EDITOR_KEYS.join(', ')})`, hint: 'docs/reference/schema/types.md#article-layout-and-panels lists the keys of the editor option' })
  }
  if (o.mode !== undefined && !(EDITOR_MODES as readonly unknown[]).includes(o.mode)) issues.push({ path: `${p}.mode`, message: 'mode must be "form" (the default editor), "article" (a writing canvas with a sidebar) or "document" (Notion-style page)' })
  for (const k of EDITOR_FIELD_NAMES) if (o[k] !== undefined && typeof o[k] !== 'boolean') issues.push({ path: `${p}.${k}`, message: `${k} must be true or false` })
  const fields = (Array.isArray(t.fields) ? t.fields : []).filter((f): f is FieldDef => isObj(f) && typeof f.name === 'string')
  const byName = new Map(fields.map((f) => [f.name, f]))
  const strings = fields.filter((f) => f.type === 'string').map((f) => f.name)
  const bodies = fields.filter((f) => isPortableText(f)).map((f) => f.name)

  if (o.title !== undefined) {
    const f = typeof o.title === 'string' ? byName.get(o.title) : undefined
    if (typeof o.title !== 'string' || !o.title) issues.push({ path: `${p}.title`, message: 'title must name a top-level string field' })
    else if (!f) issues.push({ path: `${p}.title`, message: `title names "${o.title}", which is not a top-level field of this type${strings.length ? `. String fields: ${strings.join(', ')}` : ''}` })
    else if (f.type !== 'string') issues.push({ path: `${p}.title`, message: `title must be a string field; "${o.title}" is a ${f.type} field${strings.length ? `. String fields: ${strings.join(', ')}` : ''}` })
  } else if ((o.mode === 'document' || o.mode === 'article') && !(byName.get('title')?.type === 'string')) {
    issues.push({ path: `${p}.title`, message: `A ${o.mode === 'article' ? 'type in article mode' : 'document-mode type'} needs a title: add a string field named "title" or name one with editor.title${strings.length ? ` (string fields: ${strings.join(', ')})` : ''}` })
  }
  if (o.body !== undefined) {
    const f = typeof o.body === 'string' ? byName.get(o.body) : undefined
    const hint = bodies.length ? `. Portable Text fields: ${bodies.join(', ')}` : '. Add { "name": "body", "type": "array", "of": [{ "type": "block" }] }'
    if (typeof o.body !== 'string' || !o.body) issues.push({ path: `${p}.body`, message: 'body must name a top-level Portable Text field' })
    else if (!f) issues.push({ path: `${p}.body`, message: `body names "${o.body}", which is not a top-level field of this type${hint}` })
    else if (!isPortableText(f)) issues.push({ path: `${p}.body`, message: `body must be a Portable Text field (an array with a block member); "${o.body}" is a ${f.type} field${hint}` })
  }
  issues.push(...checkLayout(o, p, t, editorOptions(t), new Set([...extra, ...inverse])))
  if (o.properties !== undefined) {
    if (!Array.isArray(o.properties)) issues.push({ path: `${p}.properties`, message: 'properties must be an array of field names, e.g. ["status", "owner"]' })
    else {
      const r = editorOptions(t)
      const seen = new Set<string>()
      o.properties.forEach((name, i) => {
        const at = `${p}.properties[${i}]`
        if (typeof name !== 'string' || !name) return issues.push({ path: at, message: 'Each property is the name of a top-level field' })
        if (seen.has(name)) return issues.push({ path: at, message: `"${name}" is listed twice` })
        seen.add(name)
        const f = byName.get(name)
        if ((EDITOR_FIELD_NAMES as readonly string[]).includes(name) && !f) return issues.push({ path: at, message: `"${name}" is a built-in field of the editor option, shown in its own place; leave it out of properties` })
        if (!f && inverse.has(name)) return // TES-482: a relation another type shows here
        if (!f) return issues.push({ path: at, message: `Unknown field "${name}". Fields: ${[...fields.map((x) => x.name), ...inverse].join(', ') || 'none'}` })
        if (name === r?.title) return issues.push({ path: at, message: `"${name}" is the title; it is shown as the large heading, not as a property` })
        if (name === r?.body) return issues.push({ path: at, message: `"${name}" is the body; it is shown below the properties, not as a property` })
        if (f.hidden === true) issues.push({ path: at, message: `"${name}" is a hidden field and cannot be a property` })
      })
    }
  }
  // TES-482: mentions and links to documents in the body; (N3) and of people (`people`, on by default in document mode).
  if (o.mentions !== undefined && typeof o.mentions !== 'boolean') {
    const m = o.mentions
    if (!isObj(m) || (m.to === undefined && m.people === undefined)) issues.push({ path: `${p}.mentions`, message: 'mentions must be true, false or { "to"?: [{ "type": "<document type>" }], "people"?: true | false }' })
    else {
      for (const k of Object.keys(m)) if (k !== 'to' && k !== 'people') issues.push({ path: `${p}.mentions.${k}`, message: `Unknown mentions key "${k}" (to, people)` })
      if (m.people !== undefined && typeof m.people !== 'boolean') issues.push({ path: `${p}.mentions.people`, message: 'people must be true or false' })
      if (m.to !== undefined && !Array.isArray(m.to)) issues.push({ path: `${p}.mentions.to`, message: 'to must be a list: [{ "type": "<document type>" }]' })
      else if (Array.isArray(m.to)) {
        if (!m.to.length) issues.push({ path: `${p}.mentions.to`, message: 'to needs at least one document type; use mentions: true for every type' })
        m.to.forEach((x: unknown, i: number) => {
          const name = isObj(x) ? x.type : undefined
          if (typeof name !== 'string' || (documentTypes && !documentTypes.has(name))) issues.push({ path: `${p}.mentions.to[${i}].type`, message: `"${String(name)}" is not a document type in this schema` })
        })
      }
    }
  }
  if (o.mentions !== undefined && o.mentions !== false) {
    const r = editorOptions(t)
    const body = r?.body ? byName.get(r.body) : undefined
    if (o.mode !== 'document' && o.mode !== 'article') issues.push({ path: `${p}.mentions`, message: 'mentions needs mode: "document" or "article" (in a form-mode type, add { "type": "mention", "to": [...] } to the block member\'s "of" yourself)' })
    else if (!body || !isPortableText(body)) issues.push({ path: `${p}.mentions`, message: 'mentions needs a body: a Portable Text field (an array with a block member)' })
    else {
      const block = (body.of ?? []).find((m) => m?.type === 'block')
      if ((Array.isArray(block?.of) ? block!.of! : []).some((m) => isObj(m) && (m.type === 'mention' || m.name === 'mention'))) {
        issues.push({ path: `${p}.mentions`, message: `The body "${body.name}" already declares a mention member in its block member; remove it, or remove editor.mentions` })
      }
    }
  }
  fields.forEach((f) => {
    const i = (t.fields as FieldDef[]).indexOf(f)
    if ((EDITOR_FIELD_NAMES as readonly string[]).includes(f.name) && o[f.name] === true) {
      issues.push({ path: `${path}.fields[${i}].name`, message: `editor.${f.name}: true adds a built-in field named "${f.name}"; rename your field or turn editor.${f.name} off` })
    }
  })
  return issues
}
