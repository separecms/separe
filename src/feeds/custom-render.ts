// 0.100 (TES-656): the three formats of a custom feed from one list of rows (pure, no imports from the app).
//   XML   `<root><item>…</item></root>`: each field an element (`a/b` nests, `@x` is an attribute), a list repeats the
//         last element; empty values leave their element out. Text is escaped (no CDATA), characters XML 1.0 does not
//         allow are removed.
//   JSON  an array of objects with the same names (`a/b` nests, `@` is dropped); a list is an array, empty is null.
//   CSV   RFC 4180: a header row, CRLF, quotes where needed, UTF-8 (a byte order mark with csv.bom). A list is one cell
//         joined by csv.listSeparator. A text cell that starts with = + - @, a tab or a carriage return gets a leading
//         apostrophe, so spreadsheet apps show it as text instead of running it as a formula.
import { stripInvalidXml, xmlAttr, xmlText } from './render.ts'
import { csvHeader, jsonKeys, nameParts, type ResolvedDefinition } from './custom-config.ts'

/** A field's values in one item: always a list (one value, several for a list path, none when empty). */
export type CellValue = string | number | boolean | Record<string, unknown> | unknown[]
export interface RenderField { name: string; multi: boolean }
export type Row = CellValue[][]

const text = (v: CellValue): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v))

// ------------------------------------------------------------------------------------------------ XML

interface Node { name: string; attrs: [string, string][]; text: string[]; children: Node[] }
const node = (name: string): Node => ({ name, attrs: [], text: [], children: [] })

function child(parent: Node, name: string): Node {
  let c = parent.children.find((x) => x.name === name && !x.text.length)
  if (!c) parent.children.push((c = node(name)))
  return c
}

function serialize(n: Node, indent: string, out: string[]) {
  const attrs = n.attrs.map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join('')
  if (n.text.length) { out.push(`${indent}<${n.name}${attrs}>${xmlText(n.text[0])}</${n.name}>`); return }
  const kids = n.children.filter(hasContent)
  if (!kids.length) { if (attrs) out.push(`${indent}<${n.name}${attrs}/>`); return }
  out.push(`${indent}<${n.name}${attrs}>`)
  for (const k of kids) serialize(k, `${indent}  `, out)
  out.push(`${indent}</${n.name}>`)
}
const hasContent = (n: Node): boolean => n.text.length > 0 || n.attrs.length > 0 || n.children.some(hasContent)

export function renderCustomXml(d: Pick<ResolvedDefinition, 'xml' | 'fields'>, fields: RenderField[], rows: Row[]): string {
  const ns = Object.entries(d.xml.namespaces).map(([p, uri]) => ` ${p ? `xmlns:${p}` : 'xmlns'}="${xmlAttr(uri)}"`).join('')
  const attrs = Object.entries(d.xml.attributes).map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join('')
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', `<${d.xml.root}${ns}${attrs}>`]
  const parts = fields.map((f) => nameParts(f.name))
  for (const row of rows) {
    const item = node(d.xml.item)
    row.forEach((values, i) => {
      if (!values.length) return
      const { elements, attribute } = parts[i]
      if (attribute !== undefined) {
        let owner = item
        elements.forEach((e, j) => {
          // The owner itself may hold a value (`price` and `price/@currency`: <price currency="EUR">10</price>).
          const own = j === elements.length - 1 ? owner.children.find((x) => x.name === e && !x.children.length) : undefined
          owner = own ?? child(owner, e)
        })
        owner.attrs.push([attribute, values.map(text).join(' ')])
        return
      }
      let parent = item
      for (const e of elements.slice(0, -1)) parent = child(parent, e)
      const leaf = elements[elements.length - 1]
      for (const v of values) {
        // A leaf with attributes (`price` and `price/@currency`): the attribute owner made first holds the text.
        const waiting = parent.children.find((x) => x.name === leaf && !x.text.length && !x.children.length && x.attrs.length)
        if (waiting && values.length === 1) waiting.text.push(text(v))
        else { const n = node(leaf); n.text.push(text(v)); parent.children.push(n) }
      }
    })
    serialize(item, '  ', out)
  }
  out.push(`</${d.xml.root}>`)
  return out.join('\n') + '\n'
}

// ------------------------------------------------------------------------------------------------ JSON

const cleanJson = (v: CellValue): unknown => (typeof v === 'string' ? stripInvalidXml(v) : v)

export function renderCustomJson(fields: RenderField[], rows: Row[]): string {
  const keys = fields.map((f) => jsonKeys(f.name))
  const lines = rows.map((row) => {
    const o: Record<string, unknown> = {}
    row.forEach((values, i) => {
      const path = keys[i]
      let at = o
      for (const k of path.slice(0, -1)) at = (at[k] && typeof at[k] === 'object' && !Array.isArray(at[k]) ? at[k] : (at[k] = {})) as Record<string, unknown>
      at[path[path.length - 1]] = fields[i].multi ? values.map(cleanJson) : values.length ? cleanJson(values[0]) : null
    })
    return JSON.stringify(o)
  })
  return lines.length ? `[\n${lines.join(',\n')}\n]\n` : '[]\n'
}

// ------------------------------------------------------------------------------------------------ CSV

const FORMULA = /^[=+\-@\t\r]/
/** One CSV cell: the formula guard for text, then quoted when it holds the delimiter, a quote or a line break. */
export function csvCell(raw: string, delimiter: string, guard = true): string {
  let s = stripInvalidXml(raw)
  if (guard && FORMULA.test(s)) s = `'${s}`
  return s.includes(delimiter) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function renderCustomCsv(d: Pick<ResolvedDefinition, 'csv'>, fields: RenderField[], rows: Row[]): string {
  const { delimiter, listSeparator, bom } = d.csv
  const lines = [fields.map((f) => csvCell(csvHeader(f.name), delimiter)).join(delimiter)]
  for (const row of rows) {
    lines.push(row.map((values) => {
      if (values.length === 1 && typeof values[0] === 'number') return csvCell(String(values[0]), delimiter, false) // a number is never a formula
      return csvCell(values.map(text).join(listSeparator), delimiter)
    }).join(delimiter))
  }
  return `${bom ? '﻿' : ''}${lines.join('\r\n')}\r\n`
}
