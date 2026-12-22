// TES-883: the document types a project admin pinned to the top of Content for everyone (`settings.content.pinned`). A
// setting next to the Structure, not a part of it: a Structure managed in code keeps its pins, and pinning never changes
// a tree someone arranged. resolve.ts puts the pinned types first in the root; a person's own pins are src/views/pins.ts.
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import type { ProjectSettings } from '../store/types.ts'

export const MAX_PINNED_TYPES = 10
const HINT = '{ "content": { "pinned": ["post", "page"] } } pins those document types to the top of Content for everyone, in that order (the list replaces the old one; null removes it)'

/** settings.content, as PATCH /v1/projects/:pid and the settings file store it (400 invalid_content_settings). */
export function checkContentSettings(v: unknown): ProjectSettings['content'] | null | undefined {
  if (v === undefined || v === null) return v
  const invalid = (message: string) => new SepareError(400, 'invalid_content_settings', message, { hint: HINT })
  if (!isObj(v)) throw invalid('settings.content must be an object')
  const unknown = Object.keys(v).filter((k) => k !== 'pinned')
  if (unknown.length) throw invalid(`Unknown settings.content field: ${unknown.join(', ')} (allowed: pinned)`)
  if (v.pinned === undefined || v.pinned === null) return {}
  if (!Array.isArray(v.pinned) || v.pinned.some((t) => typeof t !== 'string' || !/^[A-Za-z][\w.-]{0,127}$/.test(t))) throw invalid('settings.content.pinned must be a list of document type names')
  const pinned = [...new Set(v.pinned as string[])]
  if (pinned.length > MAX_PINNED_TYPES) throw invalid(`settings.content.pinned takes at most ${MAX_PINNED_TYPES} types (${pinned.length} given)`)
  return pinned.length ? { pinned } : {}
}

export const pinnedTypes = (settings: Pick<ProjectSettings, 'content'> | undefined): string[] => settings?.content?.pinned ?? []
