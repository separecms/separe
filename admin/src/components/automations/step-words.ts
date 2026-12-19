// TES-857: a step in one line of words for the canvas and the steps outline ("To editors and 2 addresses", "Wait 3
// days", "Posts where Description is empty"), from its settings; the step type's title when nothing more fits.
import { OP_INFO, isConditionObject, onlyPlaceholder, textParts, type AutomationCondition } from '@separecms/automation-values'
import { durationText, type Step, type StepTypeMeta } from '@/lib/automations'
import { sentenceCase } from '@/lib/labels'
import type { SchemaDef } from '@/lib/types'
import { stepSummary } from './form-hints'

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Text with values: placeholders as "…" so the line stays short. */
const short = (s: unknown) => (typeof s === 'string' ? textParts(s).map((p) => ('expr' in p ? '…' : p.text)).join('').trim() : '')

function people(to: unknown): string {
  if (typeof to === 'string') return onlyPlaceholder(to) ? 'an address from a value' : to
  if (Array.isArray(to)) return plural(to.length, 'address')
  if (!isRec(to)) return ''
  const parts = [
    ...list(to.roles).map((r) => `${sentenceCase(r).toLowerCase()}s`),
    ...(list(to.users).length ? [plural(list(to.users).length, 'person').replace('persons', 'people')] : []),
    ...(list(to.emails).length ? [list(to.emails).length === 1 && !onlyPlaceholder(list(to.emails)[0]) ? list(to.emails)[0] : plural(list(to.emails).length, 'address').replace('addresss', 'addresses')] : []),
  ]
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}

function cond(c: unknown): string {
  if (typeof c === 'string') return c ? 'a GROQ condition' : ''
  if (!isConditionObject(c)) return ''
  const one = (x: AutomationCondition): string => {
    if ('field' in x) {
      const f = x.field.split('.').pop() ?? x.field
      const v = OP_INFO[x.op]?.value === 'none' ? '' : ` ${Array.isArray(x.value) ? x.value.join(', ') : short(x.value) || String(x.value ?? '')}`
      return `${sentenceCase(f.replace(/^_/, ''))} ${OP_INFO[x.op]?.label ?? x.op}${v}`
    }
    if ('not' in x) return `not ${one(x.not)}`
    const l = 'all' in x ? x.all : x.any
    return l.length > 2 ? plural(l.length, 'rule') : l.map(one).join('all' in x ? ' and ' : ' or ')
  }
  return one(c)
}

export function stepWords(step: Step, meta: StepTypeMeta | undefined, schema: SchemaDef): string {
  const w = (step.with ?? {}) as Rec
  const typeTitle = (t: unknown) => (typeof t === 'string' ? schema.types.find((x) => x.name === t)?.title ?? sentenceCase(t) : '')
  const base = meta?.title ?? step.type
  let line = ''
  switch (step.type) {
    case 'email.send': line = people(w.to) ? `Email ${people(w.to)}` : ''; break
    case 'notify': line = people(w.to) ? `Notify ${people(w.to)}` : ''; break
    case 'channel.post': line = short(w.title) ? `“${short(w.title)}”` : ''; break
    case 'comment.add': line = short(w.text) ? `“${short(w.text)}”` : ''; break
    case 'approval': line = short(w.title) ? `Ask: ${short(w.title)}` : ''; break
    case 'if': case 'filter': line = cond(w.condition) ? `If ${cond(w.condition)}` : ''; break
    case 'delay': line = typeof w.duration === 'string' ? `Wait ${durationText(w.duration)}` : typeof w.until === 'string' ? 'Wait until a date' : ''; break
    case 'content.find': line = w.type ? `${typeTitle(w.type)}${cond(w.where) ? ` where ${cond(w.where)}` : ''}` : ''; break
    case 'content.create': case 'content.upsert': line = w.type ? `A new ${typeTitle(w.type).toLowerCase()}` : ''; break
    case 'content.patch': line = isRec(w.set) ? `Set ${Object.keys(w.set).map((k) => sentenceCase(k).toLowerCase()).join(', ')}` : ''; break
    case 'forEach': line = typeof w.items === 'string' ? 'For each item of a list' : ''; break
    case 'waitFor': line = isRec(w.event) && typeof w.event.type === 'string' ? `Until: ${sentenceCase(w.event.type.replace('.', ' '))}` : ''; break
    case 'http.request': line = typeof w.url === 'string' ? `${(typeof w.method === 'string' ? w.method : 'GET')} ${short(w.url).replace(/^https?:\/\//, '')}` : ''; break
    case 'set': line = Object.keys(w).length ? `Remember ${Object.keys(w).join(', ')}` : ''; break
  }
  // A step with its own name shows what it is; an unnamed one shows its settings.
  if (step.title && step.title !== base) return line || base
  return line || stepSummary(meta) || base
}
