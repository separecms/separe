// P (TES-013): translate the SQLite statements the stores use into Postgres.
//
// The stores keep one SQL text (SQLite dialect, `?` placeholders). This covers what they use: placeholders,
// INSERT OR IGNORE / OR REPLACE, BEGIN IMMEDIATE, case-insensitive LIKE, camelCase aliases, IFNULL and the scalar
// MIN/MAX. Statements the translator cannot express (PRAGMA) become no-ops. test/postgres-dialect.test.ts pins it.

export interface Translated {
  /** Postgres SQL, or null for a statement that has no Postgres equivalent (PRAGMA). */
  sql: string | null
  /** Number of `$n` parameters. */
  params: number
}

/** Primary-key columns of a table (INSERT OR REPLACE needs a conflict target). */
type PrimaryKeys = (table: string) => string[] | undefined

/**
 * Advisory lock of BEGIN IMMEDIATE (one writer transaction at a time across processes, as on SQLite). TES-282: the
 * two-int form keyed by the schema, so instances in different schemas of one database do not serialize each other's
 * writes, and a client that uses the one-bigint key 7413002 for its own purposes no longer blocks Separe.
 */
const WRITE_LOCK = 7_413_002
/** TES-282: the advisory lock key pair of a lock class for the connection's schema (`current_schema()`). */
export const schemaLock = (cls: number) => `${cls}, hashtext(COALESCE(current_schema(), 'public'))`

type Tok = { t: 'str' | 'ident' | 'code'; v: string }

/** Split SQL into string literals, quoted identifiers and code (comments are dropped). */
function tokenize(sql: string): Tok[] {
  const out: Tok[] = []
  let code = ''
  const flush = () => { if (code) out.push({ t: 'code', v: code }); code = '' }
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (c === "'" || c === '"') {
      flush()
      let j = i + 1
      for (;;) {
        if (j >= sql.length) break
        if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue } break }
        j++
      }
      out.push({ t: c === "'" ? 'str' : 'ident', v: sql.slice(i, j + 1) })
      i = j
    } else if (c === '-' && sql[i + 1] === '-') {
      const j = sql.indexOf('\n', i)
      i = j === -1 ? sql.length : j - 1
      code += ' '
    } else if (c === '/' && sql[i + 1] === '*') {
      const j = sql.indexOf('*/', i + 2)
      i = j === -1 ? sql.length : j + 1
      code += ' '
    } else code += c
  }
  flush()
  return out
}

/** Rewrite scalar MIN(a, b) / MAX(a, b) (two or more arguments) to LEAST / GREATEST. */
function scalarMinMax(sql: string): string {
  const re = /\b(MIN|MAX|min|max)\s*\(/g
  let m: RegExpExecArray | null
  let out = ''
  let last = 0
  while ((m = re.exec(sql))) {
    let depth = 0, comma = false, j = m.index + m[0].length - 1
    for (; j < sql.length; j++) {
      const c = sql[j]
      if (c === '(') depth++
      else if (c === ')') { depth--; if (depth === 0) break }
      else if (c === ',' && depth === 1) comma = true
    }
    if (comma) {
      out += sql.slice(last, m.index) + (m[1].toUpperCase() === 'MIN' ? 'LEAST(' : 'GREATEST(')
      last = m.index + m[0].length
    }
  }
  return out + sql.slice(last)
}

export function translate(sql: string, pk: PrimaryKeys = () => undefined): Translated {
  const toks = tokenize(sql)
  let n = 0
  const parts: string[] = []
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k]
    if (tok.t !== 'code') { parts.push(tok.v); continue }
    let v = tok.v
    v = v.replace(/\?(\d*)/g, (_m, num: string, offset: number, all: string) => {
      const idx = num ? Number(num) : ++n
      if (num) n = Math.max(n, idx)
      // `? IS NULL` gives Postgres no type to infer for the parameter.
      const rest = all.slice(offset + _m.length)
      return /^\s+IS\s+(NOT\s+)?NULL\b/i.test(rest) ? `$${idx}::text` : `$${idx}`
    })
    // BEGIN IMMEDIATE takes SQLite's write lock at once, so read-then-write transactions (leases, counters) are serialized
    // across processes. On Postgres a transaction-scoped advisory lock gives the same guarantee.
    v = v.replace(/\bBEGIN\s+(IMMEDIATE|EXCLUSIVE)(\s+TRANSACTION)?\b/gi, `BEGIN; SELECT pg_advisory_xact_lock(${schemaLock(WRITE_LOCK)})`)
    v = v.replace(/\bBEGIN\s+DEFERRED(\s+TRANSACTION)?\b/gi, 'BEGIN')
    v = v.replace(/\b(NOT\s+)?LIKE\b/gi, (_m, not: string | undefined) => `${not ?? ''}ILIKE`)
    v = v.replace(/\bCOLLATE\s+NOCASE\b/gi, '')
    v = v.replace(/\bIFNULL\s*\(/gi, 'COALESCE(')
    v = v.replace(/\bAS\s+([a-z_][a-z0-9_]*[A-Z][A-Za-z0-9_]*)\b/g, 'AS "$1"')
    v = scalarMinMax(v)
    parts.push(v)
  }
  let out = parts.join('')
  if (/^\s*PRAGMA\b/i.test(out)) return { sql: null, params: 0 }

  const ignore = /^(\s*)INSERT\s+OR\s+IGNORE\s+INTO\b/i
  const replace = /^(\s*)INSERT\s+OR\s+REPLACE\s+INTO\s+("?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(([^)]*)\)/i
  if (ignore.test(out)) {
    out = out.replace(ignore, '$1INSERT INTO')
    out = appendConflict(out, 'ON CONFLICT DO NOTHING')
  } else if (replace.test(out)) {
    const m = out.match(replace)!
    const table = m[2].replace(/"/g, '')
    const cols = m[3].split(',').map((c) => c.trim().replace(/"/g, ''))
    const keys = pk(table)
    if (!keys?.length) throw new Error(`INSERT OR REPLACE INTO ${table}: no primary key known for the conflict target`)
    const set = cols.filter((c) => !keys.includes(c)).map((c) => `${c} = excluded.${c}`)
    out = out.replace(/^(\s*)INSERT\s+OR\s+REPLACE\s+INTO\b/i, '$1INSERT INTO')
    out = appendConflict(out, `ON CONFLICT (${keys.join(', ')}) ${set.length ? `DO UPDATE SET ${set.join(', ')}` : 'DO NOTHING'}`)
  }
  return { sql: aliasSubqueries(qualifyUpsert(out)), params: n }
}

/** `FROM (SELECT …) WHERE …`: SQLite and Postgres 16+ allow a subquery without an alias; Postgres 14 and 15 need one. */
function aliasSubqueries(sql: string): string {
  const re = /\b(FROM|JOIN)\s*\(\s*SELECT\b/gi
  let m: RegExpExecArray | null
  const inserts: number[] = []
  while ((m = re.exec(sql))) {
    let depth = 0, j = sql.indexOf('(', m.index)
    for (; j < sql.length; j++) {
      const c = sql[j]
      if (c === "'") { j = sql.indexOf("'", j + 1); if (j === -1) return sql; continue }
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
    }
    if (j >= sql.length) return sql
    const rest = sql.slice(j + 1)
    if (!/^\s*(AS\b|(?!(WHERE|GROUP|ORDER|LIMIT|OFFSET|UNION|EXCEPT|INTERSECT|ON|JOIN|LEFT|INNER|CROSS|HAVING|WINDOW|RETURNING)\b)[A-Za-z_"])/i.test(rest)) inserts.push(j + 1)
  }
  let out = sql
  inserts.reverse().forEach((at, i) => { out = `${out.slice(0, at)} AS _sub${inserts.length - i}${out.slice(at)}` })
  return out
}

/**
 * In `ON CONFLICT … DO UPDATE SET col = col + 1` SQLite reads the bare `col` as the existing row; Postgres rejects it
 * as ambiguous (the target row or `excluded`). Qualify bare references to the inserted columns with the table name.
 */
function qualifyUpsert(sql: string): string {
  const head = sql.match(/^\s*INSERT\s+INTO\s+("?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(([^)]*)\)/i)
  const set = sql.search(/\bDO\s+UPDATE\s+SET\b/i)
  if (!head || set === -1) return sql
  const table = head[1]
  const cols = head[2].split(',').map((c) => c.trim().replace(/"/g, '')).filter(Boolean)
  const start = sql.indexOf('SET', set) + 3
  const retAt = sql.slice(start).search(/\bRETURNING\b/i)
  const end = retAt === -1 ? sql.length : start + retAt
  const clause = sql.slice(start, end)
  const re = new RegExp(`(?<![.\\w"'$])(${cols.map((c) => c.replace(/[^\w]/g, '')).join('|')})\\b(?!\\s*\\()`, 'g')
  // Assignment targets (`col =` right after SET or a comma) stay bare; every other reference is qualified.
  const qualified = clause.replace(re, (m: string, _c: string, at: number, all: string) => {
    const before = all.slice(0, at).trimEnd()
    const lhs = (before === '' || before.endsWith(',')) && /^\s*=(?!=)/.test(all.slice(at + m.length))
    return lhs ? m : `${table}.${m}`
  })
  return sql.slice(0, start) + qualified + sql.slice(end)
}

/** Insert an ON CONFLICT clause before a trailing RETURNING clause or semicolon. */
function appendConflict(sql: string, clause: string): string {
  const body = sql.replace(/;\s*$/, '')
  const ret = body.search(/\bRETURNING\b/i)
  return ret === -1 ? `${body.trimEnd()} ${clause}` : `${body.slice(0, ret).trimEnd()} ${clause} ${body.slice(ret)}`
}

/** Split a script into statements on top-level semicolons (string literals and comments respected). */
export function splitStatements(script: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const tok of tokenize(script)) {
    if (tok.t !== 'code') { cur += tok.v; continue }
    const pieces = tok.v.split(';')
    for (let i = 0; i < pieces.length; i++) {
      cur += pieces[i]
      if (i < pieces.length - 1) { if (cur.trim()) out.push(cur.trim()); cur = '' }
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
