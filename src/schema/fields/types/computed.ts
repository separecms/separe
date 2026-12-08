// TES-482 (N2): rollups and formulas, Notion's computed properties. Both store nothing (noValue): the expanded schema
// carries each field's compiled `groq` and `returns` (src/schema/computed.ts), and every read path computes the value
// through the reader's own view. The shape of the options is checked here; relations, properties, types and cycles are
// checked for the whole schema by checkComputed (src/schema/meta.ts).
import { defineFieldType, type AnyField } from '../registry.ts'
import { CALC_INFO, FORMULA_RETURNS, ROLLUP_CALCS, formulaOptions, rollupOptions } from '../../computed.ts'
import type { FieldDef } from '../../types.ts'

const tsOf = (r: unknown): string => (r === 'number' ? 'number' : r === 'boolean' ? 'boolean' : r === 'list' ? 'unknown[]' : r === 'string' || r === 'date' ? 'string' : 'unknown')
const returnsOf = (f: AnyField) => (f as { returns?: unknown }).returns

export const rollupType = defineFieldType({
  name: 'rollup', title: 'Rollup', category: 'relational', noValue: true,
  description: 'A computed property (nothing is stored): a calculation over one property of the documents of a relation, like Notion\'s rollup. ' +
    '`options`: { relation: a reference field, an array of references or an inverse relation of the type; calc: ' + ROLLUP_CALCS.join(' | ') +
    '; property?: a field of the related type (count needs none); where?: a GROQ-lite condition on the related document }. The resolved schema adds `groq` and `returns`.',
  tsType: (f) => tsOf(returnsOf(f)),
  agentHint: (f) => {
    const o = rollupOptions(f as FieldDef)
    return `no value (computed: ${typeof o.calc === 'string' ? o.calc : 'calc'} of ${typeof o.property === 'string' ? `${o.property} of ` : ''}${typeof o.relation === 'string' ? o.relation : 'a relation'}; do not write it). Read it in views and get_document { format: "text" }, or project its \`groq\` from get_schema`
  },
  describe: (f) => {
    const o = rollupOptions(f as FieldDef)
    return `rollup(${typeof o.calc === 'string' ? o.calc : '?'} ${typeof o.relation === 'string' ? o.relation : '?'}${typeof o.property === 'string' && o.property ? `.${o.property}` : ''}${typeof o.where === 'string' && o.where ? ` where ${o.where}` : ''}) → ${String(returnsOf(f) ?? '?')}, computed`
  },
  groq: 'Not stored: the resolved schema gives the field\'s `groq` expression; project it in a query of the type, e.g. *[_type == "project"]{ title, "openTasks": <groq> }.',
  optionsSchema: {
    type: 'object', required: ['relation', 'calc'], properties: {
      relation: { type: 'string', title: 'Relation (a reference field or an inverse relation of this type)' },
      calc: { type: 'string', title: 'Calculate', enum: [...ROLLUP_CALCS], enumTitles: ROLLUP_CALCS.map((c) => CALC_INFO[c].title) },
      property: { type: 'string', title: 'Property of the related documents' },
      where: { type: 'string', title: 'Only related documents where (GROQ-lite)' },
    },
  },
})

export const formulaType = defineFieldType({
  name: 'formula', title: 'Formula', category: 'advanced', noValue: true,
  description: 'A computed property (nothing is stored): a GROQ-lite expression over the document\'s own fields, its rollups, other formulas and inverse relations, like Notion\'s formula. ' +
    '`options`: { expression: e.g. "due < now() && status != \\"done\\""; returns: ' + FORMULA_RETURNS.join(' | ') + ' }. The resolved schema adds the compiled `groq`.',
  tsType: (f) => tsOf(returnsOf(f) ?? formulaOptions(f as FieldDef).returns),
  agentHint: (f) => {
    const o = formulaOptions(f as FieldDef)
    return `no value (computed${typeof o.expression === 'string' ? `: ${o.expression}` : ''}${typeof o.returns === 'string' ? ` → ${o.returns}` : ''}; do not write it). Read it in views and get_document { format: "text" }, or project its \`groq\` from get_schema`
  },
  describe: (f) => {
    const o = formulaOptions(f as FieldDef)
    return `formula(${typeof o.expression === 'string' ? o.expression : '?'}) → ${typeof o.returns === 'string' ? o.returns : '?'}, computed`
  },
  groq: 'Not stored: the resolved schema gives the field\'s compiled `groq` expression (other computed fields it names are inlined); project it in a query of the type.',
  optionsSchema: {
    type: 'object', required: ['expression', 'returns'], properties: {
      expression: { type: 'string', title: 'Expression (GROQ-lite; the document is @)' },
      returns: { type: 'string', title: 'Returns', enum: [...FORMULA_RETURNS] },
    },
  },
})
