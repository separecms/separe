// A normalized dump of a database's schema, for comparing two databases (0.84, W-H). The upgrade test compares a
// database upgraded from the previous release with a fresh install, and the migration runner compares a database with
// the checksum of the frozen baseline or of a squash record before it migrates or stamps it (./migrations.ts).
//
// The dump is a flat map, one entry per object: `<kind> <name>` → its definition, normalized so that the same
// statements give the same text however they were spelled (comments and whitespace removed, the schema name of a
// Postgres schema left out). Data is not part of it, and neither are:
//  - objects the server creates at run time outside the migrations (RUNTIME_OBJECTS);
//  - objects of an extension (pg_trgm, which the search installs into `public`, may share the schema);
//  - what SQLite and Postgres make on their own: sqlite_stat1 after ANALYZE, and the NOT NULL constraints Postgres 18
//    keeps in pg_constraint (a column's nullability is part of the column entry on every version).
// Postgres 14 to 18 give the same dump of the same schema: compared in throwaway containers (CONTRIBUTING § Database
// migrations), and test/migrations.test.ts checks BASELINE_SCHEMA on the version the tests run on.
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export type SchemaDump = Record<string, string>

/**
 * Objects the server creates outside the migrations, which a live database may or may not have: the trigram indexes
 * of the Postgres search (src/search/postgres.ts, built CONCURRENTLY when pg_trgm is there).
 */
export const RUNTIME_OBJECTS = new Set(['index search_docs_grams', 'index search_terms_trgm'])

/** The runner's own bookkeeping table: not part of the schema it builds. */
const BOOKKEEPING = '_migrations_applied'

interface PgLike { native(sql: string, params?: unknown[]): Record<string, unknown>[] }
const isPg = (db: unknown): db is PgLike => typeof (db as PgLike).native === 'function'

/** SQL text without comments and with whitespace collapsed (quoted strings and identifiers are kept as written). */
export function normalizeSql(sql: string): string {
  let out = ''
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c
      let j = i + 1
      while (j < sql.length) { if (sql[j] === close) { if (close !== ']' && sql[j + 1] === close) { j += 2; continue } break } j++ }
      out += sql.slice(i, j + 1)
      i = j
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
      out += ' '
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? sql.length : end + 1
      out += ' '
    } else out += /\s/.test(c) ? ' ' : c
  }
  // Collapse runs of spaces and the spaces next to punctuation (both sides of a comparison are normalized alike).
  return out.replace(/ {2,}/g, ' ').replace(/ ?([(),;]) ?/g, '$1').replace(/;+$/, '').trim()
}

/** The normalized schema of a SQLite database (node:sqlite) or a Postgres schema (PgDatabase, on its connection). */
export function schemaDump(db: DatabaseSync | PgLike): SchemaDump {
  const dump = isPg(db) ? postgresDump(db) : sqliteDump(db as DatabaseSync)
  for (const k of RUNTIME_OBJECTS) delete dump[k]
  return Object.fromEntries(Object.entries(dump).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

function sqliteDump(db: DatabaseSync): SchemaDump {
  const rows = db.prepare(`SELECT type, name, tbl_name AS tbl, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> ? AND sql IS NOT NULL`).all(BOOKKEEPING) as { type: string; name: string; tbl: string; sql: string }[]
  const dump: SchemaDump = {}
  for (const r of rows) dump[`${r.type} ${r.name}`] = r.type === 'table' ? normalizeSql(r.sql) : `${r.tbl}|${normalizeSql(r.sql)}`
  return dump
}

function postgresDump(db: PgLike): SchemaDump {
  const q = <T = Record<string, unknown>>(sql: string): T[] => db.native(sql) as T[]
  const schema = String(q<{ s: string }>('SELECT current_schema() AS s')[0]?.s ?? 'public')
  // Definitions name the schema (`ON t_abc.users`, `nextval('t_abc.x_seq')`): left out, so two schemas compare.
  const esc = schema.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const unqualify = (s: unknown) => String(s ?? '').replace(new RegExp(`(?<![\\w"])(?:"${esc}"|${esc})\\.`, 'g'), '')
  const ns = `(SELECT oid FROM pg_namespace WHERE nspname = current_schema())`
  /** Not a member of an extension (pg_depend deptype 'e'). */
  const own = (catalog: string, oid: string) => `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${catalog}'::regclass AND d.objid = ${oid} AND d.deptype = 'e')`
  // The relations of the schema: tables, views, sequences (and their indexes below), without extension members.
  const rels = `SELECT c.oid, c.relname, c.relkind FROM pg_class c WHERE c.relnamespace = ${ns} AND c.relname <> '${BOOKKEEPING}' AND ${own('pg_class', 'c.oid')}`
  const dump: SchemaDump = {}
  const tables = new Set<string>()
  for (const r of q(`SELECT relname AS name, relkind AS kind FROM (${rels}) r WHERE relkind IN ('r', 'p', 'v', 'm', 'S')`)) {
    const kind = { r: 'table', p: 'table', v: 'view', m: 'view', S: 'sequence' }[String(r.kind)]!
    dump[`${kind} ${String(r.name)}`] = ''
    if (kind !== 'sequence') tables.add(String(r.name))
  }
  const position = new Map<string, number>()
  for (const c of q(`SELECT table_name AS t, column_name AS c, data_type AS type, character_maximum_length AS len, is_nullable AS nullable, column_default AS def, collation_name AS coll
      FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position`)) {
    const t = String(c.t)
    if (!tables.has(t)) continue
    // The position among the table's columns, not attnum: a dropped column leaves a gap in ordinal_position.
    const n = (position.get(t) ?? 0) + 1
    position.set(t, n)
    dump[`column ${t}.${String(c.c)}`] = [n, c.type, c.len ?? '', c.nullable, unqualify(c.def), c.coll ?? ''].join('|')
  }
  for (const r of q(`SELECT table_name AS name, view_definition AS def FROM information_schema.views WHERE table_schema = current_schema()`)) if (tables.has(String(r.name))) dump[`view ${String(r.name)}`] = normalizeSql(unqualify(r.def))
  // Primary keys, unique, foreign keys, checks and exclusions: not 'n' (NOT NULL, kept here since Postgres 18) nor 't'.
  for (const r of q(`SELECT r.relname AS t, co.conname AS name, pg_get_constraintdef(co.oid) AS def FROM pg_constraint co JOIN (${rels}) r ON r.oid = co.conrelid
      WHERE co.contype IN ('p', 'u', 'f', 'c', 'x')`)) dump[`constraint ${String(r.t)}.${String(r.name)}`] = normalizeSql(unqualify(r.def))
  for (const r of q(`SELECT r.relname AS t, ic.relname AS name, pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN (${rels}) r ON r.oid = i.indrelid
      JOIN pg_class ic ON ic.oid = i.indexrelid`)) dump[`index ${String(r.name)}`] = `${String(r.t)}|${normalizeSql(unqualify(r.def))}`
  for (const r of q(`SELECT r.relname AS t, tg.tgname AS name, pg_get_triggerdef(tg.oid) AS def FROM pg_trigger tg JOIN (${rels}) r ON r.oid = tg.tgrelid
      WHERE NOT tg.tgisinternal`)) dump[`trigger ${String(r.t)}.${String(r.name)}`] = normalizeSql(unqualify(r.def))
  for (const r of q(`SELECT p.proname AS name, p.prokind AS kind, pg_get_function_identity_arguments(p.oid) AS args, CASE WHEN p.prokind IN ('f', 'p') THEN pg_get_functiondef(p.oid) END AS def
      FROM pg_proc p WHERE p.pronamespace = ${ns} AND ${own('pg_proc', 'p.oid')}`)) dump[`function ${String(r.name)}(${String(r.args)})`] = `${String(r.kind)}|${normalizeSql(unqualify(r.def))}`
  for (const r of q(`SELECT collname AS name FROM pg_collation c WHERE collnamespace = ${ns} AND ${own('pg_collation', 'c.oid')}`)) dump[`collation ${String(r.name)}`] = ''
  for (const r of q(`SELECT t.typname AS name, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS labels FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE t.typnamespace = ${ns} AND ${own('pg_type', 't.oid')} GROUP BY t.typname`)) dump[`type ${String(r.name)}`] = String(r.labels)
  return dump
}

/** A short, stable checksum of a dump: `sha256:<hex>`. */
export function schemaChecksum(dump: SchemaDump): string {
  const h = createHash('sha256')
  for (const [k, v] of Object.entries(dump).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`${k}\t${v}\n`)
  return `sha256:${h.digest('hex')}`
}

/** What differs between two dumps, one line per object (empty when they are equal). */
export function schemaDiff(actual: SchemaDump, expected: SchemaDump): string[] {
  const out: string[] = []
  for (const k of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!(k in actual)) out.push(`missing: ${k}`)
    else if (!(k in expected)) out.push(`extra: ${k}`)
    else if (actual[k] !== expected[k]) out.push(`differs: ${k}\n  is:       ${actual[k]}\n  expected: ${expected[k]}`)
  }
  return out.sort()
}
