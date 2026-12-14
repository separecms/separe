// TES-763: wiring of the knowledge layer at boot. Passages (M1, core) keep their derived index with the write pipeline;
// the knowledge module (M2) adds its entry type to the schema of a project where it is on and that has a knowledge base
// (a project without one keeps its content model, its agents' core tools and prompts as they were).
import type { App } from '../server/context.ts'
import { moduleEnabled } from '../modules.ts'
import { installPassages } from './passages.ts'
import { entryTypeDef } from './model.ts'
import { projectKnowledgeSettings } from './bases.ts'

export function installKnowledge(app: App) {
  installPassages(app)
  const entry = entryTypeDef()
  const on = (pid: string) => moduleEnabled(app, 'knowledge', pid) && projectKnowledgeSettings(app, pid).bases.length > 0
  app.schemas.moduleTypes = (pid) => (on(pid) ? [entry] : [])
  app.schemas.moduleGeneration = (pid) => (on(pid) ? 'knowledge' : '')
}
