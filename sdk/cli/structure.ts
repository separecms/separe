// SPDX-License-Identifier: MIT

// The Structure in code: it is deployed with the schema (`separe schema deploy` sends the config's `structure`,
// defineStructure) and read back with `separe schema pull --format structure`. The helpers below load a Structure from a file or a config value (JSON, a defineStructure() result or a builder).
import { readFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function loadStructureFile(file: string): Promise<unknown> {
  const path = resolve(file)
  if (extname(path) === '.json') return JSON.parse(readFileSync(path, 'utf8'))
  const mod = await import(pathToFileURL(path).href)
  let v = mod.default ?? mod.structure
  if (v && typeof v === 'object' && !Array.isArray(v) && !('items' in v) && 'structure' in v) v = v.structure
  if (!v) throw new Error(`${file} exports no structure (use export default defineStructure(...))`)
  return toStructure(v)
}

/** A structure value as written in code (JSON, defineStructure() result, builder function or builder) → plain JSON. */
export async function toStructure(v: unknown): Promise<unknown> {
  if (typeof v === 'function' || (v && typeof v === 'object' && typeof (v as any).serialize === 'function')) {
    const { defineStructure } = await import('../structure.js')
    return defineStructure(v as never)
  }
  return v
}
