// 2026-11-22: the fields a block or section type can be added to ("Add to field …" on a plugin's page). Pure and
// import-free apart from sentenceCase, so test/plugin-blocks.test.ts runs it under plain Node. Mirrors arrayFields in
// src/schema/members.ts, which the server uses for the same list in its hints.

// Structural types (the Studio's FieldDef and SchemaDef fit them).
interface MemberDef { type: string; name?: string }
interface FieldDef { name: string; type: string; title?: string; fields?: FieldDef[]; of?: MemberDef[] }
interface TypeDef { name: string; title?: string; plugin?: string; fields?: FieldDef[] }
interface SchemaDef { types?: TypeDef[] }
import { sentenceCase } from '../../lib/labels.ts'

/** An array field of the project's own types that holds objects (mirrors arrayFields in src/schema/members.ts). */
export interface FieldTarget { type: string; typeTitle: string; field: string; title: string; richText: boolean; members: string[] }

const PRIMITIVES = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email'])

export function arrayTargets(schema: SchemaDef | undefined): FieldTarget[] {
  const out: FieldTarget[] = []
  const walk = (t: TypeDef, fields: FieldDef[] | undefined, prefix: string, titles: string[], depth: number) => {
    if (!Array.isArray(fields) || depth > 4) return
    for (const f of fields) {
      if (!f || typeof f.name !== 'string') continue
      const path = prefix ? `${prefix}.${f.name}` : f.name
      const title = [...titles, f.title ?? sentenceCase(f.name)]
      if (f.type === 'array' && Array.isArray(f.of) && f.of.length && !f.of.every((m) => PRIMITIVES.has(m?.type))) {
        out.push({ type: t.name, typeTitle: t.title ?? sentenceCase(t.name), field: path, title: title.join(' › '), richText: f.of.some((m) => m?.type === 'block'), members: f.of.map((m) => m.name ?? m.type) })
      }
      if (f.type === 'object') walk(t, f.fields, path, title, depth + 1)
    }
  }
  for (const t of schema?.types ?? []) if (!t.plugin && !(t as { taxonomy?: unknown }).taxonomy && !t.name.startsWith('separe.')) walk(t, t.fields, '', [], 0)
  return out
}

