// TES-893: the call_api recipes of the server skills (skills/<name>/references/*.md). A recipe is the call's arguments
// as JSON in inline code, `{ "method": "POST", "path": "/v1/projects/<project>/…", "body": { … } }`; <…> is a placeholder.
// test/skills.test.ts checks that each one can be called; test/agent-paths.test.ts reads which routes they name.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SKILLS = resolve(import.meta.dirname, '../skills')
export interface Recipe { file: string; text: string; call: { method: string; path: string; query?: Record<string, unknown>; body?: Record<string, unknown>; confirm?: boolean; dryRun?: boolean } }

/** Every recipe of every skill, as written. */
export function apiRecipes(): Recipe[] {
  return readdirSync(SKILLS).flatMap((skill) => {
    const dir = join(SKILLS, skill, 'references')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter((f) => f.endsWith('.md')).flatMap((f) =>
      [...readFileSync(join(dir, f), 'utf8').matchAll(/`(\{ "method": [^`]*\})`/g)].map((m) => {
        const file = `skills/${skill}/references/${f}`
        try { return { file, text: m[1], call: JSON.parse(m[1]) } } catch (e) { throw new Error(`${file}: a recipe is not JSON (${(e as Error).message}): ${m[1]}`) }
      }))
  })
}

/** The path of a recipe with every placeholder filled: the project's id, or a plain segment. */
export const recipePath = (path: string, pid: string) => path.replace(/<project>/g, pid).replace(/<[^>]+>/g, 'x')
