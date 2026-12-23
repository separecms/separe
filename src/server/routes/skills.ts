// TES-270: agent skills over HTTP, for agents and tools without MCP (curl into a repo, CI, other agent runtimes).
//   GET /v1/skills                       { version, skills: [{ name, description, uri, files, url }] }
//   GET /v1/skills/:name                 SKILL.md as text/markdown (docs links rewritten to <publicUrl>/llms/…, TES-903)
//   GET /v1/skills/:name/files/<path>    another Markdown file of the skill (references/…)
// Public on purpose: skills are static instructions that ship with the server (the same text is in the image and the
// repository). They contain no project data, no secrets and nothing about this instance beyond its version.
import type { App } from '../context.ts'
import { getSkill, listPluginSkills, listSkills, renderSkillFile, skillDir } from '../../skills/index.ts'
import { VERSION } from '../../version.ts'
import type { Http, Helpers } from './shared.ts'

const markdown = (text: string) => new Response(text, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=300' } })

export function registerSkills(http: Http, app: App, _h: Helpers) {
  http.get('/v1/skills', { fromAnywhere: true }, (c) => {
    c.header('Cache-Control', 'public, max-age=300')
    // TES-323: plugin skills of the plugins that are on for the instance follow the core skills (with `plugin`).
    const sources = app.plugins.skillSources()
    return c.json({ version: VERSION, skills: [...listSkills(), ...listPluginSkills(sources)].map((s) => ({ ...s, url: `${app.config.publicUrl}/v1/skills/${s.name}` })) })
  })
  http.get('/v1/skills/:name', { fromAnywhere: true }, (c) => {
    const dir = skillDir(c.req.param('name'), app.plugins.skillSources())
    return markdown(renderSkillFile(getSkill(c.req.param('name'), dir).name, 'SKILL.md', dir, { served: true, docsBase: app.config.publicUrl }))
  })
  http.get('/v1/skills/:name/files/*', { fromAnywhere: true }, (c) => {
    const name = c.req.param('name')
    const dir = skillDir(name, app.plugins.skillSources())
    const file = decodeURIComponent(c.req.path.slice(`/v1/skills/${name}/files/`.length))
    return markdown(renderSkillFile(getSkill(name, dir).name, file, dir, { served: true, docsBase: app.config.publicUrl }))
  })
}
