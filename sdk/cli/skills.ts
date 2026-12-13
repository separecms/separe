// SPDX-License-Identifier: MIT

// TES-270, TES-818: where `separe agents skills` (./agents.ts) gets skills besides this package: `--from` a folder or
// a git repository (plugin authors), and TES-327 the skills of the plugins that are on in a Separe server
// (GET /v1/skills lists them with `plugin`).
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { SkillAudience } from './skills-lib.ts'
import { remoteFetch, remoteJson, type Remote } from './remote.ts'

/** The first sentence of a description (up to the first ". " or the end). */
export const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim()

/** Where `--from` skills live: a folder with skills/<name>/SKILL.md, cloned when needed. */
export interface SkillsSource { dir: string; label: string; mirroredFrom?: string; cleanup(): void }

/** Resolves `--from <folder | git URL>` to a local skills folder. Clones with git (no other dependency); `ref`: a tag or branch (default: the repository's default branch). */
export function resolveSkillsSource(from: string, ref?: string, git = 'git'): SkillsSource {
  const local = resolve(from)
  if (existsSync(join(local, 'skills')) && statSync(join(local, 'skills')).isDirectory()) { // a checkout or an unpacked tree
    return { dir: join(local, 'skills'), label: local, mirroredFrom: mirrorVersion(local), cleanup() {} }
  }
  const url = existsSync(local) ? local : from
  // The source is someone else's repository: a value that starts with "-" would be read by git as an option
  // (--upload-pack=<command>), and a symbolic link in it would copy a file of this machine into the repository.
  if (url.startsWith('-') || ref?.startsWith('-')) throw Object.assign(new Error(`--from cannot start with "-" (got ${url.startsWith('-') ? url : ref})`), { hint: 'Pass a git URL or a folder: --from https://github.com/acme/skills.git' })
  const tmp = mkdtempSync(join(tmpdir(), 'separe-skills-src-'))
  const r = spawnSync(git, ['-c', 'core.symlinks=false', 'clone', '--quiet', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', url, tmp], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  if (r.status !== 0) {
    rmSync(tmp, { recursive: true, force: true })
    const why = (r.stderr || r.error?.message || '').trim().split('\n').at(-1)
    throw Object.assign(new Error(`Could not clone ${url}${ref ? ` at ${ref}` : ''}: ${why}`), { hint: `Check your git access to ${url} (gh auth setup-git configures GitHub credentials for git). Without network: separe agents skills (the skills of this package)` })
  }
  return { dir: join(tmp, 'skills'), label: ref ? `${url}#${ref}` : url, mirroredFrom: mirrorVersion(tmp), cleanup: () => rmSync(tmp, { recursive: true, force: true }) }
}

/** The separe version a separe-skills tree was mirrored from (its skills.json), if any. */
function mirrorVersion(root: string): string | undefined {
  try { return (JSON.parse(readFileSync(join(root, 'skills.json'), 'utf8')) as { version?: string }).version } catch { return undefined }
}

/** 1.2.3 → 1.2 */
export const minorOf = (v: string) => v.split('.').slice(0, 2).join('.')

export interface PluginSkillInfo { name: string; description: string; audience: SkillAudience; plugin: string; files: string[] }

/** TES-327: the skills of the plugins that are on in a Separe server (GET /v1/skills lists them with `plugin`). */
export async function listServerPluginSkills(r: Remote): Promise<PluginSkillInfo[]> {
  const body = await remoteJson<{ skills?: { name?: unknown; description?: unknown; audience?: unknown; plugin?: unknown; files?: unknown }[] }>(r, 'GET', '/v1/skills')
  return (Array.isArray(body.skills) ? body.skills : []).filter((s) => typeof s.plugin === 'string' && typeof s.name === 'string').map((s) => ({
    name: s.name as string, description: String(s.description ?? ''), audience: s.audience === 'client' ? 'client' : 'server', plugin: s.plugin as string,
    files: Array.isArray(s.files) ? s.files.filter((f): f is string => typeof f === 'string' && f.endsWith('.md')) : ['SKILL.md'],
  }))
}

/**
 * The Markdown files of a plugin skill as the server serves them, with links to the skill's own files
 * (`separe://skill/<name>/<file>`, for agents reading over MCP) made relative again for a copy in a repository.
 */
export async function fetchPluginSkill(r: Remote, s: PluginSkillInfo): Promise<{ file: string; text: string }[]> {
  const out: { file: string; text: string }[] = []
  for (const file of s.files) {
    const path = file === 'SKILL.md' ? `/v1/skills/${encodeURIComponent(s.name)}` : `/v1/skills/${encodeURIComponent(s.name)}/files/${file.split('/').map(encodeURIComponent).join('/')}`
    const text = await (await remoteFetch(r, 'GET', path, { headers: { accept: 'text/markdown' } })).text()
    const own = `](separe://skill/${s.name}/`
    out.push({ file, text: text.split(own).map((part, i) => {
      if (i === 0) return part
      const end = part.search(/[)#\s]/)
      const target = end < 0 ? part : part.slice(0, end)
      return `](${posix.relative(posix.dirname(file), target) || target}${end < 0 ? '' : part.slice(end)}`
    }).join('') })
  }
  return out
}
