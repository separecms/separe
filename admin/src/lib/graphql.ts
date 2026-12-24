// TES-756: the project's GraphQL schema as the Studio reads it: the text the server prints (GET …/data/graphql/:dataset/
// schema), cut into its types, and the fields a query can start with. No GraphQL library: the format of that text is fixed.

export interface GraphqlSchema { sdl: string; warnings: { type: string; field?: string; message: string }[] }
export interface Definition { kind: string; name: string; text: string; /** `text` without the description above it. */ body: string }
/** A field of the query type with a query that reads it. */
export interface QueryField { name: string; description: string; query: string }

/** The types of a schema text, in its order. Text inside descriptions is never read as a definition. */
export function definitions(sdl: string): Definition[] {
  const out: Definition[] = []
  let lines: string[] = [], quoted = false, open = false, head = '', from = 0
  const end = () => {
    const m = /^(?:extend )?(type|interface|union|enum|input|scalar|directive|schema)\b\s*@?([A-Za-z_]\w*)?/.exec(head)
    if (m) out.push({ kind: m[1], name: m[2] ?? m[1], text: lines.join('\n').trim(), body: lines.slice(from).join('\n') })
    lines = []; head = ''
  }
  for (const line of sdl.split('\n')) {
    if (!line.trim() && !quoted && !open) { end(); continue }
    lines.push(line)
    if ((line.match(/"""/g)?.length ?? 0) % 2) { quoted = !quoted; continue }
    if (quoted || /^\s*"""/.test(line)) continue
    if (!open && !head) { head = line; from = lines.length - 1 }
    if (/\{$/.test(line)) open = true
    else if (line === '}') open = false
  }
  end()
  return out
}

interface Field { name: string; args: string[]; type: string; description: string }
/** The fields of one printed type (`Definition.body`), arguments by name. */
function fieldsOf(body: string): Field[] {
  const out: Field[] = []
  let quoted = false, inArgs = false, said: string[] = []
  let at: Field | null = null
  for (const raw of body.split('\n').slice(1)) {
    const line = raw.trim()
    const marks = line.match(/"""/g)?.length ?? 0
    if (quoted || marks) {
      if (!inArgs) said.push(line.replace(/"""/g, '').trim())
      if (marks % 2) quoted = !quoted
      continue
    }
    if (inArgs) {
      const end = /^\): (.+)$/.exec(line)
      if (end) { at!.type = end[1]; out.push(at!); at = null; inArgs = false; continue }
      const arg = /^(\w+):/.exec(line)
      if (arg) at!.args.push(arg[1])
      continue
    }
    const m = /^(\w+)(\()?(?:([^)]*)\))?(?:: (.+))?$/.exec(line)
    if (!m) continue
    const field: Field = { name: m[1], args: (m[3] ?? '').split(',').map((a) => a.trim().split(':')[0]).filter(Boolean), type: m[4] ?? '', description: said.filter(Boolean).join(' ') }
    said = []
    if (m[2] && m[3] === undefined) { at = field; inArgs = true } else out.push(field)
  }
  return out
}

const named = (type: string) => type.replace(/[[\]!]/g, '')
const LEAVES = new Set(['String', 'Float', 'Int', 'Boolean', 'ID', 'Date', 'DateTime'])

/** The fields a query starts with, each with a query that works as it is (`"ID"` and `"slug"` are for the person to fill in). */
export function queryFields(defs: Definition[]): QueryField[] {
  const types = new Map(defs.map((d) => [d.name, d]))
  const query = types.get('Query')
  if (!query) return []
  return fieldsOf(query.body).map((f) => {
    const type = types.get(named(f.type))
    const args = f.args.includes('id') ? '(id: "ID")' : f.args.includes('slug') ? '(slug: "slug")' : f.type.startsWith('[') ? '(limit: 10)' : ''
    let body = ''
    if (type) {
      const own = fieldsOf(type.body).filter((x) => LEAVES.has(named(x.type)) && !x.type.startsWith('[') && !x.name.startsWith('_')).slice(0, 3)
      body = ` {\n${['_id', ...own.map((x) => x.name)].map((n) => `    ${n}`).join('\n')}\n  }`
    }
    return { name: f.name, description: f.description, query: `{\n  ${f.name}${args}${body}\n}` }
  })
}

/** The query to begin with: the first list of the schema, posts and pages before other types. */
export function starterQuery(fields: QueryField[]): string {
  const lists = fields.filter((f) => /^all[A-Z]/.test(f.name))
  return (['allPost', 'allPage', 'allArticle'].map((n) => lists.find((f) => f.name === n)).find(Boolean) ?? lists[0] ?? fields[0])?.query ?? ''
}

/** A picked query put into the text: in place of an untouched one, else as one more field of the first operation. */
export function addToQuery(text: string, picked: string, offered: readonly QueryField[]): string {
  if (!text.trim() || offered.some((f) => f.query === text.trim())) return picked
  const field = picked.replace(/^\{\n/, '').replace(/\n\}$/, '')
  let depth = 0, inFragment = false, from = 0
  for (const m of text.matchAll(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n]*|[{}()]/g)) {
    if (m[0] === '(') depth++
    else if (m[0] === ')') depth--
    else if (m[0] === '{') { if (!depth) inFragment = /\bfragment\s+\w+\s+on\b[^{}]*$/.test(text.slice(from, m.index)); depth++ }
    else if (m[0] === '}' && --depth === 0) {
      if (!inFragment) return `${text.slice(0, m.index).trimEnd()}\n${field}\n${text.slice(m.index)}`
      from = m.index + 1
    }
  }
  return `${text.trimEnd()}\n${field}`
}
