// 0.37 (A1, TES-373): what the assistant's prompt is made of besides instructions: the data delimiters, the compact
// content model and the open document. TES-551: the prompt itself is compiled by src/ai/compiler.ts (platform rules,
// instructions, the content model; the open document goes into the newest message). Content from the project
// (documents, tool results) is always wrapped as data between <separe_data> delimiters and never read as instructions.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { FieldDef } from '../../schema/types.ts'
import { can } from '../../auth/permissions.ts'
import { isObj } from '../../lib/json.ts'
import { documentTitle } from '../../schema/title.ts'

export const MAX_SCHEMA_CHARS = 10_000
export const MAX_DOCUMENT_CHARS = 14_000
export const DATA_OPEN = '<separe_data'
export const DATA_CLOSE = '</separe_data>'

/** Neutralizes the data delimiters inside content, so a document cannot close its own data block. */
export const neutralize = (s: string) => s.replace(/<(\/?)(separe_data|separe_rules)/gi, '‹$1$2')

/** Content from the project or a tool, marked as data. */
export function wrapData(source: string, content: string): string {
  return `${DATA_OPEN} source="${source.replace(/[^\w:.\-/ ]/g, '')}">\n${neutralize(content)}\n${DATA_CLOSE}`
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(truncated)` : s)

function fieldLine(f: FieldDef): string {
  const t = f.type === 'array' ? `array of ${(f.of ?? []).map((m) => m.type).join('|') || 'any'}` : f.type === 'reference' ? `reference to ${(f.to ?? []).map((x) => x.type).join('|')}` : f.type
  const req = (Array.isArray(f.validation) ? f.validation : f.validation ? [f.validation] : []).some((r) => (r as { required?: boolean }).required) ? ', required' : ''
  return `${f.name} (${t}${f.localized ? ', localized' : ''}${req}${f.readOnly === true ? ', read-only' : ''})`
}

/** Document types the caller may read, with their fields; marks the ones it may write. */
export function schemaSummary(app: App, ctx: Ctx): string {
  const schema = app.schemas.get(ctx.project.id)
  const lines: string[] = []
  for (const t of schema.documentTypes()) {
    if (t.name.startsWith('separe.') || !app.content.canReadType(ctx, t.name)) continue
    const writable = can(ctx.access, 'content:write', ctx.ds.name, t.name)
    const ai = (t as { options?: { aiAssist?: { exclude?: boolean } } }).options?.aiAssist?.exclude === true
    lines.push(`- ${t.name}${t.title && t.title !== t.name ? ` "${t.title}"` : ''}${t.singleton ? ' [singleton]' : ''}${writable && !ai ? '' : ' [read-only for you]'}: ${t.fields.filter((f) => f.hidden !== true).map(fieldLine).join('; ')}`)
  }
  const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
  return truncate(`Dataset: ${ctx.ds.name}. Locales: ${locales.join(', ')} (default ${ctx.project.settings.i18n.defaultLanguage}).\nDocument types:\n${lines.join('\n') || '(none you can read)'}`, MAX_SCHEMA_CHARS)
}

/** A document without system fields other than _id, _type and _updatedAt, for the prompt and tool results. */
export function cleanDoc(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(doc)) if (!k.startsWith('_') || k === '_id' || k === '_type' || k === '_updatedAt') out[k] = v
  return out
}

/** The open document (draft over published), or null when it does not exist or the caller may not read it. */
export function openDocument(app: App, ctx: Ctx, documentId: string): { id: string; type: string; title: string; status: string; json: string; rev: string | null } | null {
  try {
    const info = app.content.documentInfo(ctx, documentId)
    const cur = (info.draft ?? info.published) as Record<string, unknown>
    const type = app.schemas.get(ctx.project.id).get(String(cur._type))
    return { id: info.id, type: String(cur._type), title: documentTitle(type, cur as never, ctx.project.settings.i18n.defaultLanguage), status: info.status, json: truncate(JSON.stringify(cleanDoc(cur), null, 1), MAX_DOCUMENT_CHARS), rev: typeof cur._rev === 'string' ? cur._rev : null }
  } catch { return null }
}

/** A stored reference or picture. */
const pointsAt = (v: unknown): boolean => isObj(v) && (typeof v._ref === 'string' || (isObj(v.asset) && typeof v.asset._ref === 'string'))
/**
 * TES-1014: a proposed value with its references as they will be stored. A model may give a reference by its id alone
 * ("author": "ada"), and the write makes a reference of it; a card that got the bare text could not say which document it
 * is. `stored`: the same value of the document after the dry run. Everything else stays as the model wrote it.
 */
export function withReferences(v: unknown, stored: unknown): unknown {
  if (pointsAt(v)) return v
  if (pointsAt(stored)) return stored
  if (typeof v === 'string') {
    // One id where the field holds a value per language, or a list.
    const values = Array.isArray(stored) ? stored : isObj(stored) && stored._type === undefined ? Object.values(stored) : []
    return values.length && values.every(pointsAt) ? stored : v
  }
  if (Array.isArray(v)) return Array.isArray(stored) && stored.length === v.length ? v.map((x, i) => withReferences(x, stored[i])) : v
  if (isObj(v) && isObj(stored)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withReferences(x, stored[k])]))
  return v
}

/** The localized display value of a field for proposal diffs (Portable Text stays as written by the model). */
export function displayValue(v: unknown): unknown {
  if (Array.isArray(v) && v.some((b) => isObj(b) && (b as { _type?: string })._type === 'block')) {
    return v.map((b) => (isObj(b) && Array.isArray((b as { children?: unknown[] }).children) ? ((b as { children: { text?: string }[] }).children.map((c) => c.text ?? '').join('')) : '')).join('\n\n')
  }
  return v
}
