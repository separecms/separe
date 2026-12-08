// date, datetime, time.
import { defineFieldType, setting, type AnyField, type FieldIssue } from '../registry.ts'
import { checkSettings } from '../check.ts'
import { isTime, normalizeTime, parseDate, timeMinutes } from '../shared/values.ts'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** `options.min` / `options.max` (ISO strings, compared as strings) in addition to the min / max rules. */
function bounds(value: string, f: AnyField): FieldIssue[] {
  const min = f.options?.min, max = f.options?.max
  if (typeof min === 'string' && value < min) return [{ code: 'min', level: 'error', received: value, message: `Must be on or after ${min}` }]
  if (typeof max === 'string' && value > max) return [{ code: 'max', level: 'error', received: value, message: `Must be on or before ${max}` }]
  return []
}

const dateOptions = {
  type: 'object',
  properties: {
    min: { type: 'string', title: 'Earliest' }, max: { type: 'string', title: 'Latest' },
    displayFormat: { type: 'string', title: 'Display format (e.g. "d. M. yyyy")' },
  },
}

export const dateType = defineFieldType({
  name: 'date', title: 'Date', category: 'date', primitive: 'string', lexicalBounds: true,
  description: 'A calendar date stored as "YYYY-MM-DD".',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { min: 'string', max: 'string', displayFormat: 'string' }),
  validate(value, f) {
    if (typeof value !== 'string' || !DATE_RE.test(value) || Number.isNaN(parseDate(value))) {
      return [{ code: 'invalid_date', level: 'error', received: value, hint: 'Use YYYY-MM-DD', stop: true }]
    }
    return bounds(value, f)
  },
  // An ISO datetime ("2026-11-06T10:00:00Z") keeps its date part.
  normalize: (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : v),
  tsType: () => 'string',
  agentHint: () => 'a date string "YYYY-MM-DD", e.g. "2026-11-06"',
  optionsSchema: dateOptions,
})

export const datetimeType = defineFieldType({
  name: 'datetime', title: 'Date and time', category: 'date', primitive: 'string', lexicalBounds: true,
  description: 'An instant, stored as an ISO 8601 UTC string ("…Z"); any parseable date string is normalized on write.',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { min: 'string', max: 'string', displayFormat: 'string', timeStep: 'number' }),
  validate(value, f) {
    if (typeof value !== 'string' || Number.isNaN(parseDate(value))) {
      return [{ code: 'invalid_date', level: 'error', received: value, hint: 'Use ISO 8601, e.g. 2026-11-06T10:00:00Z', stop: true }]
    }
    return bounds(value, f)
  },
  // TES-613: an impossible day ("2026-02-30") stays as written and fails validation; Date would move it to March 2.
  normalize: (v) => { const t = typeof v === 'string' ? parseDate(v) : NaN; return Number.isNaN(t) ? v : new Date(t).toISOString() },
  tsType: () => 'string',
  agentHint: () => 'an ISO 8601 datetime string, e.g. "2026-11-06T10:00:00Z"',
  optionsSchema: { ...dateOptions, properties: { ...dateOptions.properties, timeStep: { type: 'integer', minimum: 1, title: 'Minute step' } } },
})

export const timeType = defineFieldType({
  name: 'time', title: 'Time', category: 'date', primitive: 'string', lexicalBounds: true,
  description: 'A time of day without a date or zone: "HH:mm", or "HH:mm:ss" with options.seconds. options.step limits minutes to multiples (e.g. 15).',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { seconds: 'boolean', step: 'number', min: 'string', max: 'string' })
    const step = setting(f, 'step')
    if (typeof step === 'number' && (!Number.isInteger(step) || step < 1 || step > 720)) out.push({ path: `${ctx.path}.options.step`, message: 'step is a whole number of minutes (1–720)' })
    for (const k of ['min', 'max']) { const v = f.options?.[k]; if (typeof v === 'string' && !isTime(v)) out.push({ path: `${ctx.path}.options.${k}`, message: `${k} must be "HH:mm"` }) }
    return out
  },
  validate(value, f) {
    const seconds = !!setting(f, 'seconds')
    if (!isTime(value, seconds)) return [{ code: 'invalid_time', level: 'error', received: value, hint: seconds ? 'Use "HH:mm" or "HH:mm:ss" (24-hour)' : 'Use "HH:mm" (24-hour), e.g. "09:30"', stop: true }]
    const step = setting<number>(f, 'step')
    if (typeof step === 'number' && step > 1 && timeMinutes(value) % step !== 0) return [{ code: 'step', level: 'error', received: value, message: `Minutes must be a multiple of ${step}` }]
    return bounds(value, f)
  },
  normalize: (v) => normalizeTime(v),
  tsType: () => 'string',
  agentHint: (f) => (setting(f, 'seconds') ? 'a 24-hour time string "HH:mm" or "HH:mm:ss", e.g. "09:30:00"' : 'a 24-hour time string "HH:mm", e.g. "09:30"'),
  optionsSchema: { type: 'object', properties: { seconds: { type: 'boolean', title: 'Include seconds' }, step: { type: 'integer', minimum: 1, title: 'Minute step' }, min: { type: 'string' }, max: { type: 'string' } } },
})
