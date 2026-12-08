// Local directory target (also the built-in "local" snapshot store under the data dir).
import { existsSync, readFileSync, readdirSync, rmSync, statSync, copyFileSync, mkdirSync, renameSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { checkKey, roundTripTest, writeFileAtomic, type BackupTarget, type ListItem, type PutSource } from './types.ts'

export class LocalTarget implements BackupTarget {
  readonly kind = 'local'
  readonly listable = true
  root: string
  constructor(root: string) { this.root = root }

  #path(key: string) { return join(this.root, ...checkKey(key).split('/')) }

  async put(key: string, src: PutSource) {
    const dest = this.#path(key)
    if (src instanceof Uint8Array) { writeFileAtomic(dest, src); return }
    mkdirSync(dirname(dest), { recursive: true })
    const tmp = `${dest}.${randomBytes(4).toString('hex')}.tmp`
    copyFileSync(src.file, tmp)
    renameSync(tmp, dest)
  }
  async get(key: string) {
    const p = this.#path(key)
    return existsSync(p) ? new Uint8Array(readFileSync(p)) : null
  }
  async getFile(key: string, dest: string) {
    const p = this.#path(key)
    if (!existsSync(p)) return false
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(p, dest)
    return true
  }
  async list(prefix: string): Promise<ListItem[]> {
    const out: ListItem[] = []
    const dirKey = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : ''
    const start = dirKey ? join(this.root, ...dirKey.split('/')) : this.root
    if (!existsSync(start)) return out
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.isFile() && !e.name.endsWith('.tmp')) {
          const key = relative(this.root, p).split(sep).join('/')
          if (key.startsWith(prefix)) out.push({ key, size: statSync(p).size })
        }
      }
    }
    walk(start)
    return out.sort((a, b) => a.key.localeCompare(b.key))
  }
  async delete(key: string) { rmSync(this.#path(key), { force: true }) }
  async exists(key: string) { return existsSync(this.#path(key)) }
  test() { return roundTripTest(this) }
}
