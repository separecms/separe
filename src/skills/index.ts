// TES-270: agent skills on the server: plugin skills (TES-323) and the Skills section of /llms.txt. The loader, the
// renderer and the installer are shared with the client CLI (sdk/cli/skills-lib.ts) and re-exported here.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { cached, listSkills, parseSkill, SKILLS_DIR, SKILLS_REPO, type Skill, type SkillMeta } from '../../sdk/cli/skills-lib.ts'
export * from '../../sdk/cli/skills-lib.ts'

// ------------------------------------------------------------------------------------------------ plugin skills (TES-323)

/** Where a plugin's skills live (src/plugins/runtime.ts skillSources): `<dir>/<skill>/SKILL.md`. */
export interface PluginSkillSource { plugin: string; dir: string }
interface PluginSkillMeta extends SkillMeta { plugin: string }

/**
 * The valid skills of one plugin folder, and the problems with the others. A plugin skill's name is the plugin name or
 * starts with it (`seo`, `seo-improve-page`), so plugins cannot shadow core skills or each other.
 */
export function checkPluginSkills(src: PluginSkillSource): { skills: Skill[]; problems: string[] } {
  const problems: string[] = []
  const skills: Skill[] = []
  if (!existsSync(src.dir)) return { skills, problems }
  for (const name of readdirSync(src.dir).sort()) {
    const file = join(src.dir, name, 'SKILL.md')
    if (!existsSync(file)) continue
    try {
      const parsed = parseSkill(readFileSync(file, 'utf8'))
      if (parsed.frontmatter.name !== name) throw new Error(`frontmatter name "${parsed.frontmatter.name}" must match the folder name`)
      if (name !== src.plugin && !name.startsWith(`${src.plugin}-`)) throw new Error(`a plugin skill's name must be "${src.plugin}" or start with "${src.plugin}-"`)
      skills.push(...cached(src.dir).filter((x) => x.name === name))
    } catch (e) { problems.push(`skills/${name}/SKILL.md: ${(e as Error).message}`) }
  }
  return { skills, problems }
}

/** Plugin skills of the given sources (core skill names win; invalid skills are left out). */
export function listPluginSkills(sources: PluginSkillSource[]): PluginSkillMeta[] {
  const core = new Set(listSkills().map((s) => s.name))
  const out: PluginSkillMeta[] = []
  for (const src of sources) {
    for (const s of checkPluginSkills(src).skills) {
      if (core.has(s.name) || out.some((x) => x.name === s.name)) continue
      out.push({ name: s.name, description: s.description, uri: s.uri, files: s.files, audience: s.audience, plugin: src.plugin })
    }
  }
  return out
}

/** The folder that holds a skill: the core skills, or the plugin source that provides it. 404 skill_not_found otherwise. */
export function skillDir(name: string, sources: PluginSkillSource[] = []): string {
  if (cached().some((s) => s.name === name)) return SKILLS_DIR
  const hit = listPluginSkills(sources).find((s) => s.name === name)
  if (hit) return sources.find((x) => x.plugin === hit.plugin)!.dir
  return SKILLS_DIR // getSkill throws the 404 with the list of core skills
}

/**
 * The "Skills" section of /llms.txt: server skills (read them over MCP), then client skills (install them in a repo).
 * TES-875: `compact` lists each skill with the first sentence of its description and its URL (the slim /llms.txt);
 * `ecosystem` is the address of the Ecosystem page (default: its MCP resource).
 */
export function skillsLlms(baseUrl: string, o: { compact?: boolean; ecosystem?: string } = {}): string {
  const skills = listSkills()
  if (!skills.length) return ''
  const first = (d: string) => /^(.+?[.!?])(\s|$)/.exec(d)?.[1] ?? d
  const line = (s: SkillMeta) => (o.compact ? `- [${s.name}](${baseUrl}/v1/skills/${s.name}): ${first(s.description)}` : `- ${s.name}: ${s.description}`)
  const server = skills.filter((s) => s.audience === 'server')
  const client = skills.filter((s) => s.audience === 'client')
  return `## Skills
Step-by-step procedures for common Separe tasks. Read one before you start that kind of task: MCP resources/read separe://skill/<name>, or GET ${baseUrl}/v1/skills/<name> (Markdown). Which agent uses what: ${o.ecosystem ?? 'separe://docs/getting-started/ecosystem.md'}.

### Server skills (agents connected over MCP)
${server.map(line).join('\n')}

### Client skills (coding agents in a website or plugin repository; no MCP needed)
Install them into the repository with \`npx separe agents skills\` or \`npx skills add ${SKILLS_REPO}\`.
${client.map(line).join('\n')}
`
}
