// TES-646: the one semver module: parsing, Semantic Versioning 2.0.0 precedence (pre-releases sort before their
// release, build metadata is ignored), the change kind of the update check and `separe-server upgrade` (major, minor,
// patch), and the range check of plugin manifests (`compatibility.separe`, `compatibility.node`).
//
// Ranges (TES-323) support what package.json authors write: `1.2.3`, `=1.2.3`, `>=`, `>`, `<=`, `<`, `^1.2.3`,
// `~1.2.3`, `1.x`, `1.2.*`, `*`, hyphen ranges (`1.0.0 - 2.0.0`), space-separated AND and `||` OR. A range without a
// prerelease still matches prerelease versions of a later release line (we run development builds), which is looser
// than npm on purpose.

export interface Version { major: number; minor: number; patch: number; pre: string[] }
export type ChangeKind = 'major' | 'minor' | 'patch' | 'prerelease' | 'none'

const RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/

/** A version string (`0.31.0`, `v1.2.3-rc.1`), or null when it is not one. */
export function parseVersion(v: unknown): Version | null {
  if (typeof v !== 'string') return null
  const m = RE.exec(v.trim())
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] }
}

/** The plain form without a leading `v` and build metadata, or null. */
export function normalizeVersion(v: unknown): string | null {
  const p = parseVersion(v)
  return p ? `${p.major}.${p.minor}.${p.patch}${p.pre.length ? `-${p.pre.join('.')}` : ''}` : null
}

function comparePre(a: string[], b: string[]): number {
  if (!a.length || !b.length) return a.length ? -1 : b.length ? 1 : 0 // a release sorts after its pre-releases
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1
    if (b[i] === undefined) return 1
    const na = /^\d+$/.test(a[i]), nb = /^\d+$/.test(b[i])
    if (na && nb) { const d = Number(a[i]) - Number(b[i]); if (d) return Math.sign(d) }
    else if (na !== nb) return na ? -1 : 1
    else if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

/** Precedence of two parsed versions: -1, 0 or 1. */
export function compareParsed(x: Version, y: Version): number {
  return Math.sign(x.major - y.major) || Math.sign(x.minor - y.minor) || Math.sign(x.patch - y.patch) || comparePre(x.pre, y.pre)
}

/** Negative when a < b, 0 when equal, positive when a > b. Unparseable versions sort first. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b)
  if (!x || !y) return x ? 1 : y ? -1 : 0
  return compareParsed(x, y)
}

export const isNewer = (candidate: string, current: string) => compareVersions(candidate, current) > 0
export const isPrerelease = (v: string) => (parseVersion(v)?.pre.length ?? 0) > 0

/** What kind of step `from` → `to` is: a new major, minor, patch or prerelease ('none' when `to` is not newer). */
export function changeKind(from: string, to: string): ChangeKind {
  const a = parseVersion(from), b = parseVersion(to)
  if (!a || !b || compareVersions(to, from) <= 0) return 'none'
  if (a.major !== b.major) return 'major'
  if (a.minor !== b.minor) return 'minor'
  if (a.patch !== b.patch) return 'patch'
  return 'prerelease'
}

// Ranges

const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

type Cmp = { op: '>' | '>=' | '<' | '<=' | '='; v: Version }
const ver = (major: number, minor: number, patch: number, pre: string[] = []): Version => ({ major, minor, patch, pre })
/** The lowest pre-release of a version: below every other version of its line. */
const lowest = (major: number, minor: number, patch: number) => ver(major, minor, patch, ['0'])

/** One comparator set (space-separated AND) as a list of comparators; throws on syntax it does not understand. */
function comparators(set: string): Cmp[] {
  const s = set.trim().replace(/([<>=~^]+)\s+/g, '$1')
  if (!s || s === '*' || s === 'x' || s === 'X') return []
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s)
  if (hyphen) return [...partial('>=', hyphen[1]), ...partial('<=', hyphen[2])]
  return s.split(/\s+/).flatMap((tok) => {
    const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(tok)
    if (!m) throw new Error(`bad range token "${tok}"`)
    return partial(m[1] ?? '', m[2])
  })
}

function partial(op: string, raw: string): Cmp[] {
  const m = PARTIAL.exec(raw)
  if (!m) throw new Error(`bad version "${raw}"`)
  const wild = (x: string | undefined) => x === undefined || /^[xX*]$/.test(x)
  const [M, mi, p] = [m[1], m[2], m[3]]
  const pre = m[4] ? m[4].split('.') : []
  if (wild(M)) return op === '<' || op === '>' ? [{ op: '<', v: lowest(0, 0, 0) }] : []
  const maj = Number(M)
  if (wild(mi)) {
    const lo = ver(maj, 0, 0), hi = lowest(maj + 1, 0, 0)
    if (op === '>') return [{ op: '>=', v: hi }]
    if (op === '<') return [{ op: '<', v: lo }]
    if (op === '<=') return [{ op: '<', v: hi }]
    if (op === '>=') return [{ op: '>=', v: lo }]
    return [{ op: '>=', v: lo }, { op: '<', v: hi }]
  }
  const min = Number(mi)
  if (wild(p)) {
    const lo = ver(maj, min, 0), hi = lowest(maj, min + 1, 0)
    if (op === '^') return [{ op: '>=', v: lo }, { op: '<', v: maj ? lowest(maj + 1, 0, 0) : hi }]
    if (op === '>') return [{ op: '>=', v: hi }]
    if (op === '<') return [{ op: '<', v: lo }]
    if (op === '<=') return [{ op: '<', v: hi }]
    if (op === '>=') return [{ op: '>=', v: lo }]
    return [{ op: '>=', v: lo }, { op: '<', v: hi }]
  }
  const v = ver(maj, min, Number(p), pre)
  if (op === '^') {
    const hi = maj ? lowest(maj + 1, 0, 0) : min ? lowest(0, min + 1, 0) : lowest(0, 0, Number(p) + 1)
    return [{ op: '>=', v }, { op: '<', v: hi }]
  }
  if (op === '~') return [{ op: '>=', v }, { op: '<', v: lowest(maj, min + 1, 0) }]
  return [{ op: (op || '=') as Cmp['op'], v }]
}

function test(v: Version, c: Cmp): boolean {
  const d = compareParsed(v, c.v)
  switch (c.op) {
    case '>': return d > 0
    case '>=': return d >= 0
    case '<': return d < 0
    case '<=': return d <= 0
    default: return d === 0
  }
}

/** Is `range` a range this checker understands? Returns the problem, or null. */
export function rangeProblem(range: unknown): string | null {
  if (typeof range !== 'string' || !range.trim()) return 'must be a semver range like ">=0.18.0 <1.0.0"'
  try { for (const set of range.split('||')) comparators(set) } catch (e) { return (e as Error).message }
  return null
}

/** Does `version` satisfy `range`? Unparseable input is false. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version)
  if (!v) return false
  try {
    return range.split('||').some((set) => comparators(set).every((c) => test(v, c)))
  } catch { return false }
}
