// WS-P (TES-226): a streaming, store-only ZIP writer for bulk downloads (media files are already compressed).
// No ZIP64: callers cap the total at MAX_ZIP_BYTES and the entry count at MAX_ZIP_ENTRIES.
import { createReadStream, statSync } from 'node:fs'
import { crc32 } from 'node:zlib'

export const MAX_ZIP_BYTES = 2 * 1024 ** 3
export const MAX_ZIP_ENTRIES = 1000

/** One file of an archive: a local path (streamed), or bytes in memory (TES-587: plugin file sources). */
export type ZipEntry = { name: string; path: string } | { name: string; bytes: Uint8Array }

async function fileCrc(path: string): Promise<number> {
  let crc = 0
  for await (const chunk of createReadStream(path)) crc = crc32(chunk as Buffer, crc)
  return crc >>> 0
}

function dosTime(d: Date): { time: number; date: number } {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }
}

/** Unique, safe entry names: no directories, no traversal, duplicates get " (2)". */
export function zipNames(names: string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((raw) => {
    const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '').slice(-180) || 'file'
    const n = (seen.get(clean.toLowerCase()) ?? 0) + 1
    seen.set(clean.toLowerCase(), n)
    if (n === 1) return clean
    const dot = clean.lastIndexOf('.')
    return dot > 0 ? `${clean.slice(0, dot)} (${n})${clean.slice(dot)}` : `${clean} (${n})`
  })
}

export async function* zipStream(entries: ZipEntry[]): AsyncGenerator<Buffer> {
  const central: Buffer[] = []
  let offset = 0
  const { time, date } = dosTime(new Date())
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const size = 'bytes' in e ? e.bytes.byteLength : statSync(e.path).size
    const crc = 'bytes' in e ? crc32(e.bytes) >>> 0 : await fileCrc(e.path)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(0, 8); local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(size, 18); local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28)
    yield local; yield name
    if ('bytes' in e) yield Buffer.from(e.bytes.buffer, e.bytes.byteOffset, e.bytes.byteLength)
    else for await (const chunk of createReadStream(e.path)) yield chunk as Buffer
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(0, 10); cd.writeUInt16LE(time, 12); cd.writeUInt16LE(date, 14)
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(size, 20); cd.writeUInt32LE(size, 24)
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42)
    central.push(cd, name)
    offset += 30 + name.length + size
  }
  const cdBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16)
  yield cdBuf; yield end
}
