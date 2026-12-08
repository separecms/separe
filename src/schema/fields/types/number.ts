// number, range (slider), boolean.
import { defineFieldType, setting, type AnyField } from '../registry.ts'
import { checkEnum, checkSettings, settingPath } from '../check.ts'
import { listValues } from './text.ts'

const NUMERIC = /^\s*-?\d+(?:\.\d+)?(?:e[-+]?\d+)?\s*$/i
const toNumber = (v: unknown) => (typeof v === 'string' && NUMERIC.test(v) ? Number(v) : v)

export const numberType = defineFieldType({
  name: 'number', title: 'Number', category: 'basic', primitive: 'number',
  description: 'A number. Rules: min / max (value), integer. `options.prepend` / `append` / `step` are editor hints.',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { prepend: 'string', append: 'string', step: 'number', placeholder: 'string' }),
  validate(value, f, ctx) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [ctx.mismatch('number', value)]
    const list = listValues(f)
    if (list.length && !list.includes(value)) return [{ code: 'not_in_list', level: 'error', received: value, stop: true }]
  },
  normalize: toNumber,
  fromForm: (s) => (s.trim() === '' ? undefined : Number.isFinite(Number(s)) ? Number(s) : s),
  tsType: () => 'number',
  agentHint: () => 'a JSON number, e.g. 42',
  optionsSchema: { type: 'object', properties: { prepend: { type: 'string', title: 'Prefix (e.g. "€")' }, append: { type: 'string', title: 'Suffix (e.g. "kg")' }, step: { type: 'number', title: 'Step' }, placeholder: { type: 'string' } } },
})

/** Bounds of a range field (defaults 0–100, step 1). */
export function rangeBounds(f: AnyField) {
  const min = setting<number>(f, 'min'), max = setting<number>(f, 'max'), step = setting<number>(f, 'step')
  return { min: typeof min === 'number' ? min : 0, max: typeof max === 'number' ? max : 100, step: typeof step === 'number' && step > 0 ? step : 1 }
}

export const rangeType = defineFieldType({
  name: 'range', title: 'Range', category: 'basic', primitive: 'number',
  description: 'A number picked with a slider and a number box, between options.min and options.max (default 0–100) in options.step increments.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { min: 'number', max: 'number', step: 'number', prepend: 'string', append: 'string' })
    const { min, max, step } = rangeBounds(f)
    if (min >= max) out.push({ path: settingPath(f, 'min', ctx.path), message: 'min must be lower than max' })
    if (setting(f, 'step') !== undefined && !(step > 0)) out.push({ path: settingPath(f, 'step', ctx.path), message: 'step must be greater than 0' })
    return out
  },
  validate(value, f, ctx) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [ctx.mismatch('number', value)]
    const { min, max, step } = rangeBounds(f)
    if (value < min) return [{ code: 'min', level: 'error', received: value, message: `Must be at least ${min}` }]
    if (value > max) return [{ code: 'max', level: 'error', received: value, message: `Must be at most ${max}` }]
    const steps = (value - min) / step
    if (Math.abs(steps - Math.round(steps)) > 1e-9) return [{ code: 'step', level: 'error', received: value, message: `Must be ${min} plus a multiple of ${step}`, hint: `Nearest: ${min + Math.round(steps) * step}` }]
  },
  normalize: toNumber,
  fromForm: (s) => (s.trim() === '' ? undefined : Number.isFinite(Number(s)) ? Number(s) : s),
  tsType: () => 'number',
  agentHint: (f) => { const { min, max, step } = rangeBounds(f); return `a number from ${min} to ${max} in steps of ${step}, e.g. ${min + step * Math.round((max - min) / step / 2)}` },
  describe: (f) => { const { min, max, step } = rangeBounds(f); return `range(${min}..${max}${step !== 1 ? `/${step}` : ''})` },
  optionsSchema: { type: 'object', properties: { min: { type: 'number', default: 0 }, max: { type: 'number', default: 100 }, step: { type: 'number', default: 1, exclusiveMinimum: 0 }, prepend: { type: 'string' }, append: { type: 'string' } } },
})

const TRUE = new Set(['true', '1', 'yes', 'on'])
const FALSE = new Set(['false', '0', 'no', 'off'])

export const booleanType = defineFieldType({
  name: 'boolean', title: 'Boolean', category: 'choice', primitive: 'boolean',
  description: 'True or false, shown as a switch or a checkbox with optional on/off labels.',
  checkDef: (f, ctx) => [...checkSettings(f, ctx.path, { onLabel: 'string', offLabel: 'string' }), ...checkEnum(f, ctx.path, 'layout', ['switch', 'checkbox'])],
  validate: (value, _f, ctx) => (typeof value === 'boolean' ? [] : [ctx.mismatch('boolean', value)]),
  normalize(v) {
    if (typeof v === 'string') { const s = v.trim().toLowerCase(); return TRUE.has(s) ? true : FALSE.has(s) ? false : v }
    return v === 1 ? true : v === 0 ? false : v
  },
  fromForm: (s) => (['on', 'true', '1', 'yes'].includes(s.toLowerCase()) ? true : ['off', 'false', '0', 'no', ''].includes(s.toLowerCase()) ? false : s),
  tsType: () => 'boolean',
  agentHint: () => 'true or false',
  optionsSchema: { type: 'object', properties: { layout: { type: 'string', enum: ['switch', 'checkbox'], default: 'switch' }, onLabel: { type: 'string', title: 'Label when on' }, offLabel: { type: 'string', title: 'Label when off' } } },
})
