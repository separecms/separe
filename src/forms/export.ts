// WS-I: CSV export of submissions (spreadsheet-safe: formula injection is neutralized). References are document ids.
import type { TypeDef } from '../schema/types.ts'
import type { Doc } from '../query/index.ts'
import { isObj } from '../lib/json.ts'

/** An item as text: a file's asset id, a referenced document's id (TES-566), else JSON. */
const item = (x: unknown): string => (isObj(x) && isObj(x.asset) ? String(x.asset._ref) : isObj(x) && typeof x._ref === 'string' ? x._ref : typeof x === 'object' ? JSON.stringify(x) : String(x))

const cell = (v: unknown): string => {
  let s = v == null ? '' : typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'number' ? String(v)
    : Array.isArray(v) ? v.map(item).join('; ') : item(v)
  // Excel/Sheets execute cells starting with = + - @ (and tab/CR): prefix them so exported data stays data.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** TES-700: the columns of the client details module, added when a submission in the export has them (`_client`). */
const CLIENT_COLUMNS = ['browser', 'os', 'device', 'country', 'ip', 'screen'] as const

export function submissionsCsv(t: TypeDef, docs: Doc[]): string {
  const fields = t.fields.map((f) => f.name)
  const client = docs.some((d) => isObj(d._client))
  const head = ['id', 'receivedAt', 'status', 'assignee', 'followUp', 'formTitle', 'page', ...fields, ...(client ? CLIENT_COLUMNS.map((k) => `client.${k}`) : [])] // TES-486: the work queue's assignee and follow-up
  const rows = docs.map((d) => {
    const m = (d._submission ?? {}) as Record<string, unknown>
    const cl = (isObj(d._client) ? d._client : {}) as Record<string, unknown>
    return [d._id, m.receivedAt ?? d._createdAt, m.status, m.assignee, m.followUp, m.formTitle, m.page, ...fields.map((f) => d[f]), ...(client ? CLIENT_COLUMNS.map((k) => cl[k]) : [])].map(cell).join(',')
  })
  return '﻿' + [head.join(','), ...rows].join('\r\n') + '\r\n'
}
