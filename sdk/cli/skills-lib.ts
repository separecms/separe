// TES-270: agent skills (skills/<name>/SKILL.md in the open Agent Skills format) for external AI agents.
// One loader for every distribution path: MCP resources (separe://skill/<name>), HTTP (/v1/skills),
// /llms.txt, `separe agents skills` and the separe-skills mirror (scripts/publish-skills.mjs). Skills ship with the
// server (Dockerfile COPY skills) and, the client ones, with the separe package. This module is the part the client CLI
// shares with the server; plugin skills and the /llms.txt section are the server's (src/skills/index.ts).
//
// Every core skill names its audience in `metadata.audience` (Agent Skills allows only name, description, license,
// compatibility, metadata and allowed-tools at the top level, so the field lives in metadata):
//   client  a coding agent in a website or plugin repository. No MCP; it uses the separe package, the CLI and HTTP.
//           It states the separe versions it targets (`metadata.separe-version`, the lowest one in the source; served
//           and installed copies are stamped with the range they were tested with). Mirrored to separecms/separe-skills.
//   server  an agent connected to a Separe server over MCP. Read as MCP resources.
//
// In the repository, skills link to the docs relatively (../../docs/guides/x.md) so the link checker and
// test/skills.test.ts can verify them. Copies for MCP agents rewrite those links to separe://docs/<path>, an MCP
// resource every connected agent can read (src/mcp/resources.ts); copies for repositories (client skills installed
// with `separe agents skills`, the separe-skills mirror) link to the docs of the same version on GitHub.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { SepareError } from './errors.ts'
import { VERSION } from './version.ts'

export const SKILLS_DIR = resolve(import.meta.dirname, '../../skills')
const REPO_ROOT = resolve(import.meta.dirname, '../..')

/** The repositories of the ecosystem (docs/getting-started/ecosystem.md). */
export const SOURCE_REPO = 'separecms/separe'
export const SKILLS_REPO = 'separecms/separe-skills'

/** Frontmatter keys of the Agent Skills format (https://agentskills.io/specification). */
const KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'])
export const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const AUDIENCES = ['client', 'server'] as const
export type SkillAudience = typeof AUDIENCES[number]
/** `metadata.separe-version`: ">=0.20.0" in the source, ">=0.20.0 <0.21.0" in stamped copies. */
export const VERSION_RANGE_RE = /^>=(\d+\.\d+\.\d+)(?: <\d+\.\d+\.\d+)?$/

interface SkillFrontmatter { name: string; description: string; license?: string; compatibility?: string; metadata?: Record<string, string>; 'allowed-tools'?: string }
export interface SkillMeta { name: string; description: string; uri: string; files: string[]; audience: SkillAudience }
export interface Skill extends SkillMeta { frontmatter: SkillFrontmatter; markdown: string; body: string }

const unquote = (v: string) => {
  const t = v.trim()
  if (t.length >= 2 && t[0] === '"' && t.at(-1) === '"') return JSON.parse(t) as string
  if (t.length >= 2 && t[0] === "'" && t.at(-1) === "'") return t.slice(1, -1).replace(/''/g, "'")
  return t
}

/**
 * Parses the YAML frontmatter of a SKILL.md: `key: value` lines (plain or quoted scalars) and a one-level
 * `metadata:` map. Throws with a precise message for anything else, so a broken skill fails the test, not an agent.
 */
export function parseSkill(markdown: string): { frontmatter: SkillFrontmatter; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown)
  if (!m) throw new Error('missing YAML frontmatter (the file must start with --- and a closing ---)')
  const fm: Record<string, unknown> = {}
  let map: Record<string, string> | null = null
  for (const [i, line] of m[1].split(/\r?\n/).entries()) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const nested = /^\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line)
    if (nested && map) { map[nested[1]] = unquote(nested[2]); continue }
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line)
    if (!kv) throw new Error(`frontmatter line ${i + 2}: expected "key: value", got ${JSON.stringify(line)}`)
    const [, key, value] = kv
    if (!KEYS.has(key)) throw new Error(`frontmatter: unknown key "${key}" (allowed: ${[...KEYS].join(', ')})`)
    if (key in fm) throw new Error(`frontmatter: duplicate key "${key}"`)
    if (key === 'metadata') {
      if (value.trim()) throw new Error('frontmatter: metadata must be a map on the following indented lines')
      map = {}
      fm.metadata = map
      continue
    }
    map = null
    if (/^[>|]/.test(value.trim())) throw new Error(`frontmatter: "${key}" must be a single-line value`)
    fm[key] = unquote(value)
  }
  const name = fm.name, description = fm.description
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.length > 64) throw new Error('frontmatter: name must be 1-64 lowercase letters, digits and single hyphens')
  if (typeof description !== 'string' || !description.trim()) throw new Error('frontmatter: description is required')
  if (description.length > 1024) throw new Error(`frontmatter: description is ${description.length} characters (max 1024)`)
  if (typeof fm.compatibility === 'string' && fm.compatibility.length > 500) throw new Error('frontmatter: compatibility is longer than 500 characters')
  return { frontmatter: fm as unknown as SkillFrontmatter, body: m[2] }
}

/**
 * The audience of a skill (`metadata.audience`). Core skills must name it; plugin skills default to `server` (their
 * tools are MCP tools). A client skill must state the separe versions it targets (`metadata.separe-version`).
 */
export function audienceOf(fm: SkillFrontmatter, required = false): SkillAudience {
  const a = fm.metadata?.audience
  if (a === undefined && !required) return 'server'
  if (!(AUDIENCES as readonly string[]).includes(a ?? '')) throw new Error(`frontmatter: metadata.audience must be ${AUDIENCES.join(' or ')} (got ${JSON.stringify(a ?? null)})`)
  const range = fm.metadata?.['separe-version']
  if (a === 'client' && !VERSION_RANGE_RE.test(range ?? '')) throw new Error(`frontmatter: a client skill needs metadata.separe-version like ">=0.20.0" (got ${JSON.stringify(range ?? null)})`)
  return a as SkillAudience
}

/** The lowest separe version a skill targets (`metadata.separe-version`), or null. */
export function minVersionOf(fm: SkillFrontmatter): string | null {
  return VERSION_RANGE_RE.exec(fm.metadata?.['separe-version'] ?? '')?.[1] ?? null
}

/**
 * The range a copy made from this checkout is tested with: from the skill's lowest version up to the next minor
 * before 1.0 (minors may break), the next major after it. ">=0.20.0" at 0.20.3 → ">=0.20.0 <0.21.0".
 */
export function stampedRange(min: string, version = VERSION): string {
  const [major, minor] = version.split('.').map(Number)
  return `>=${min} <${major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`}`
}

/** A docs page of this version on GitHub (the public docs have no domain yet). */
function githubDocsUrl(path: string, anchor?: string, version = VERSION): string {
  return `https://github.com/${SOURCE_REPO}/blob/v${version}/${path}${anchor ? `#${anchor}` : ''}`
}

/** Every file of a skill, relative to its folder ("SKILL.md", "references/x.md"). */
function filesOf(dir: string): string[] {
  const out: string[] = []
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      if (name.startsWith('.')) continue
      const r = rel ? `${rel}/${name}` : name
      if (statSync(join(dir, r)).isDirectory()) walk(r)
      else out.push(r)
    }
  }
  walk('')
  return out
}

/** Loads every skill, sorted by name. Throws when a skill is invalid (the maintenance test catches this first). */
export function loadSkills(dir = SKILLS_DIR): Skill[] {
  if (!existsSync(dir)) return []
  const out: Skill[] = []
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name, 'SKILL.md')
    if (!existsSync(file)) continue
    const markdown = readFileSync(file, 'utf8')
    let parsed: ReturnType<typeof parseSkill>
    try { parsed = parseSkill(markdown) } catch (e) { throw new Error(`skills/${name}/SKILL.md: ${(e as Error).message}`) }
    if (parsed.frontmatter.name !== name) throw new Error(`skills/${name}/SKILL.md: frontmatter name "${parsed.frontmatter.name}" must match the folder name`)
    let audience: SkillAudience
    try { audience = audienceOf(parsed.frontmatter, true) } catch (e) { throw new Error(`skills/${name}/SKILL.md: ${(e as Error).message}`) }
    out.push({ name, description: parsed.frontmatter.description, uri: `separe://skill/${name}`, files: filesOf(join(dir, name)), audience, frontmatter: parsed.frontmatter, markdown, body: parsed.body })
  }
  return out
}

// Skills are static files: cache them per directory, re-read when a SKILL.md changes (dev edits).
const cache = new Map<string, { key: string; skills: Skill[] }>()
export function cached(dir = SKILLS_DIR): Skill[] {
  if (!existsSync(dir)) return []
  if (dir !== SKILLS_DIR) { // plugin folders: skip invalid skills here (checkPluginSkills reports them)
    const key = readdirSync(dir).map((n) => { const f = join(dir, n, 'SKILL.md'); return existsSync(f) ? `${n}:${statSync(f).mtimeMs}` : '' }).join('|')
    const hit = cache.get(dir)
    if (hit?.key === key) return hit.skills
    const skills: Skill[] = []
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name, 'SKILL.md')
      if (!existsSync(file)) continue
      try {
        const markdown = readFileSync(file, 'utf8')
        const parsed = parseSkill(markdown)
        if (parsed.frontmatter.name !== name) continue
        skills.push({ name, description: parsed.frontmatter.description, uri: `separe://skill/${name}`, files: filesOf(join(dir, name)), audience: audienceOf(parsed.frontmatter), frontmatter: parsed.frontmatter, markdown, body: parsed.body })
      } catch { /* reported by checkPluginSkills */ }
    }
    cache.set(dir, { key, skills })
    return skills
  }
  const key = readdirSync(dir).map((n) => { const f = join(dir, n, 'SKILL.md'); return existsSync(f) ? `${n}:${statSync(f).mtimeMs}` : '' }).join('|')
  const hit = cache.get(dir)
  if (hit?.key === key) return hit.skills
  const skills = loadSkills(dir)
  cache.set(dir, { key, skills })
  return skills
}

/** Name, description, MCP URI and files of every skill. */
export function listSkills(dir = SKILLS_DIR): SkillMeta[] {
  return cached(dir).map(({ name, description, uri, files, audience }) => ({ name, description, uri, files, audience }))
}

export function getSkill(name: string, dir = SKILLS_DIR): Skill {
  const s = cached(dir).find((x) => x.name === name)
  if (!s) throw new SepareError(404, 'skill_not_found', `No skill named "${name}"`, { hint: `Skills: ${cached(dir).map((x) => x.name).join(', ')} (GET /v1/skills lists them)` })
  return s
}

/** Where the docs links of a rendered copy point: MCP resources (`separe://docs/…`) or GitHub pages of this version. */
type SkillLinks = 'mcp' | 'github'

/**
 * The text of one skill file as served and installed. Relative docs links become `separe://docs/<path>` (`links:
 * "mcp"`, an MCP resource on the agent's Separe server) or the page of this version on GitHub (`links: "github"`, for
 * copies in a repository). A client skill's `separe-version` is stamped with the range of this version. SKILL.md gets
 * a short footer explaining the links.
 */
export function renderSkillFile(name: string, file = 'SKILL.md', dir = SKILLS_DIR, opts: { links?: SkillLinks; /** TES-344: a copy read over MCP or HTTP (not written next to its siblings): links to the skill's own files become separe://skill/<name>/<file>. */ served?: boolean
  /** TES-903: the server's public address: docs links become its public pages, <docsBase>/llms/<path> (any agent can open them, MCP or not). */ docsBase?: string } = {}): string {
  const links = opts.links ?? 'mcp'
  const s = getSkill(name, dir)
  const rel = posix.normalize(file)
  if (!s.files.includes(rel) || !rel.endsWith('.md')) throw new SepareError(404, 'skill_file_not_found', `Skill "${name}" has no file "${file}"`, { hint: `Files: ${s.files.join(', ')}` })
  let text = rel === 'SKILL.md' ? s.markdown : readFileSync(join(dir, name, rel), 'utf8')
  // Links are relative to the skill folder: a folder inside this repository (core skills, first-party plugin skills)
  // resolves from where it is; one outside it is read as if it were skills/<name>/ (a copy of the layout).
  const fromDir = posix.dirname(`${repoPath(join(dir, name)) ?? `skills/${name}`}/${rel}`)
  text = text.replace(/\]\(([^)\s]+)\)/g, (whole, target: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return whole
    const [path, anchor] = target.split('#')
    if (opts.served && path) {
      const own = posix.normalize(posix.join(posix.dirname(rel), path))
      if (!own.startsWith('..') && s.files.includes(own)) return `](separe://skill/${name}/${own}${anchor ? `#${anchor}` : ''})`
    }
    const abs = posix.normalize(posix.join(fromDir, path))
    if (!abs.startsWith('docs/')) return whole
    if (links === 'github') return `](${githubDocsUrl(abs, anchor)})`
    return opts.docsBase ? `](${opts.docsBase.replace(/\/+$/, '')}/llms/${abs.slice(5)}${anchor ? `#${anchor}` : ''})` : `](separe://docs/${abs.slice(5)}${anchor ? `#${anchor}` : ''})`
  })
  const min = minVersionOf(s.frontmatter)
  if (min && s.audience === 'client') {
    const range = stampedRange(min)
    text = text.replace(/^(\s+separe-version:\s*).*$/m, `$1"${range}"`).replaceAll(`\`separe >=${min}\``, `\`separe ${range}\``)
  }
  if (rel !== 'SKILL.md') return text
  const footer = links === 'github'
    ? `_Separe ${VERSION} skill (${s.audience}), from [${SOURCE_REPO}](https://github.com/${SOURCE_REPO}/tree/v${VERSION}/skills/${name}) and mirrored to [${SKILLS_REPO}](https://github.com/${SKILLS_REPO}). Docs links point at the documentation of this version._`
    : opts.docsBase ? `_Separe ${VERSION} skill. Links to \`${opts.docsBase.replace(/\/+$/, '')}/llms/…\` are Separe documentation pages on your Separe server, public Markdown (also read_docs over MCP, or Help in the Studio).${opts.served && s.files.some((f) => f.startsWith('references/')) ? ` Links to \`separe://skill/${name}/references/…\` are this skill's topic files: MCP resources, or GET /v1/skills/${name}/files/references/<file>.` : ''}_`
    : `_Separe ${VERSION} skill. Links to \`separe://docs/…\` are Separe documentation pages: read them as MCP resources from your Separe server (or with read_docs), or open Help in the Studio.${opts.served && s.files.some((f) => f.startsWith('references/')) ? ` Links to \`separe://skill/${name}/references/…\` are this skill's topic files: MCP resources, or GET /v1/skills/${name}/files/references/<file>.` : ''}_`
  return `${text.trimEnd()}\n\n---\n\n${footer}\n`
}

export interface InstallResult { name: string; status: 'installed' | 'updated' | 'unchanged' | 'skipped'; path: string; audience: SkillAudience; reason?: string; /** TES-327: the plugin that ships it. */ plugin?: string }

interface InstallOptions {
  /** Install these skills (any audience). Without names: every skill of `audience`. */
  names?: string[]
  /** Which skills to install without names: `client` (the CLI default), `server` or `all` (default here). */
  audience?: SkillAudience | 'all'
  /** Overwrite skills that exist and differ. */
  force?: boolean
  /** Where the skills come from (default: the skills of this checkout or package). */
  dir?: string
  /** Copy the files as they are: `dir` holds rendered copies (a clone of separe-skills). */
  raw?: boolean
}

/**
 * Copies skills into `targetDir/<name>/` (e.g. .claude/skills). Client skills link to the docs on GitHub, server
 * skills to `separe://docs/…` (they are for agents connected over MCP). Existing, different files are only
 * overwritten with `force`.
 */
export function installSkills(targetDir: string, opts: InstallOptions = {}): InstallResult[] {
  const dir = opts.dir ?? SKILLS_DIR
  const all = opts.raw ? loadSkills(dir) : cached(dir)
  const unknown = (opts.names ?? []).filter((n) => !all.some((s) => s.name === n))
  if (unknown.length) throw new SepareError(404, 'skill_not_found', `Unknown skill(s): ${unknown.join(', ')}`, { hint: `Skills: ${all.map((s) => s.name).join(', ')}` })
  const audience = opts.audience ?? 'all'
  const chosen = opts.names?.length ? all.filter((s) => opts.names!.includes(s.name)) : all.filter((s) => audience === 'all' || s.audience === audience)
  return chosen.map((s) => writeSkill(targetDir, s, opts.raw
    ? s.files.map((f) => ({ file: f, text: readFileSync(join(dir, s.name, f), 'utf8') }))
    : s.files.filter((f) => f.endsWith('.md')).map((f) => ({ file: f, text: renderSkillFile(s.name, f, dir, { links: s.audience === 'client' ? 'github' : 'mcp' }) })), opts.force))
}

/**
 * Writes one skill's files into `targetDir/<name>/` (`file` relative to the skill folder). Existing, different files
 * are only overwritten with `force`. Used for the package's skills and for plugin skills fetched from a server.
 */
export function writeSkill(targetDir: string, s: { name: string; audience: SkillAudience; plugin?: string }, files: { file: string; text: string }[], force = false): InstallResult {
  if (!NAME_RE.test(s.name)) throw new SepareError(400, 'bad_request', `Invalid skill name "${s.name}"`)
  const base = join(targetDir, s.name)
  const planned = files.map((f) => {
    // File names come from a server (plugin skills) or a cloned repository: only paths inside the skill folder. A
    // backslash is a separator on Windows (and a drive letter restarts the path), so the resolved path decides.
    const rel = posix.normalize(f.file)
    const path = resolve(base, ...rel.split('/'))
    if (!rel || rel === '.' || rel.startsWith('..') || posix.isAbsolute(rel) || /[\\\0]/.test(rel) || !path.startsWith(resolve(base) + sep)) throw new SepareError(400, 'bad_request', `Skill "${s.name}": file "${f.file}" is outside the skill folder`)
    return { path, text: f.text }
  })
  const extra = s.plugin ? { plugin: s.plugin } : {}
  const existing = planned.filter((p) => existsSync(p.path))
  const differs = existing.filter((p) => readFileSync(p.path, 'utf8') !== p.text)
  if (differs.length && !force) return { name: s.name, status: 'skipped', path: base, audience: s.audience, ...extra, reason: 'exists and differs (pass --force to overwrite)' }
  if (existing.length === planned.length && !differs.length) return { name: s.name, status: 'unchanged', path: base, audience: s.audience, ...extra }
  for (const p of planned) { mkdirSync(dirname(p.path), { recursive: true }); writeFileSync(p.path, p.text) }
  return { name: s.name, status: existing.length ? 'updated' : 'installed', path: base, audience: s.audience, ...extra }
}

/** A folder's path relative to the repository root (posix), or null outside it. */
function repoPath(dir: string): string | null {
  const r = relative(REPO_ROOT, resolve(dir))
  if (!r || r.startsWith('..') || resolve(dir) === r) return null
  return r.split(sep).join('/')
}
