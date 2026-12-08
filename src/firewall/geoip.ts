// WS-W (TES-265): a small MaxMind DB (.mmdb) reader for country lookups, without dependencies. Enabled only when
// SEPARE_GEOIP_DB points at a local GeoLite2/GeoIP2 Country (or City) database; the file is read once into memory.
// Format: https://maxmind.github.io/MaxMind-DB/ (binary search tree + data section + metadata).
import { readFileSync } from 'node:fs'
import { env } from '../config.ts'
import { parseIp, type ParsedIp } from '../../sdk/firewall.js'

const MARKER = Buffer.from([0xab, 0xcd, 0xef, ...Buffer.from('MaxMind.com')])

export class MmdbReader {
  #buf: Buffer
  #nodeCount: number
  #recordSize: number
  #treeSize: number
  #ipv4Start = 0
  #countryAt = new Map<number, string>()
  readonly metadata: Record<string, any>

  constructor(buf: Buffer) {
    this.#buf = buf
    const at = buf.lastIndexOf(MARKER)
    if (at < 0) throw new Error('not a MaxMind DB file (metadata marker missing)')
    const meta = this.#decode(at + MARKER.length, at + MARKER.length)[0] as Record<string, any> | null
    if (!meta || typeof meta !== 'object') throw new Error('unreadable MaxMind DB metadata')
    this.metadata = meta
    this.#nodeCount = Number(meta.node_count)
    this.#recordSize = Number(meta.record_size)
    if (![24, 28, 32].includes(this.#recordSize)) throw new Error(`unsupported record size ${this.#recordSize}`)
    this.#treeSize = (this.#recordSize * 2 / 8) * this.#nodeCount
    if (meta.ip_version === 6) {
      // IPv4 addresses live under ::/96 in IPv6 trees.
      let node = 0
      for (let i = 0; i < 96 && node < this.#nodeCount; i++) node = this.#record(node, 0)
      this.#ipv4Start = node
    }
  }

  get ipVersion(): number { return Number(this.metadata.ip_version) }

  #record(node: number, bit: number): number {
    const b = this.#buf
    if (this.#recordSize === 24) { const o = node * 6 + bit * 3; return (b[o] << 16) | (b[o + 1] << 8) | b[o + 2] }
    if (this.#recordSize === 28) {
      const o = node * 7
      if (bit === 0) return (((b[o + 3] & 0xf0) << 20) | (b[o] << 16) | (b[o + 1] << 8) | b[o + 2]) >>> 0
      return (((b[o + 3] & 0x0f) << 24) | (b[o + 4] << 16) | (b[o + 5] << 8) | b[o + 6]) >>> 0
    }
    return b.readUInt32BE(node * 8 + bit * 4)
  }

  /** Data-section offset of the record for an address, or -1. */
  #find(ip: ParsedIp): number {
    let node: number, bits: number
    const v6 = this.ipVersion === 6
    if (ip.v === 4) { node = v6 ? this.#ipv4Start : 0; bits = 32 } else { if (!v6) return -1; node = 0; bits = 128 }
    for (let i = bits - 1; i >= 0 && node < this.#nodeCount; i--) {
      const bit = ip.v === 4 ? Math.floor(ip.n / 2 ** i) % 2 : Number((ip.n >> BigInt(i)) & 1n)
      node = this.#record(node, bit)
    }
    if (node === this.#nodeCount || node < this.#nodeCount) return -1
    return node - this.#nodeCount - 16
  }

  /** The full record for an address (null when not in the database). */
  lookup(ip: string | ParsedIp): Record<string, any> | null {
    const p = typeof ip === 'string' ? parseIp(ip) : ip
    if (!p) return null
    const off = this.#find(p)
    if (off < 0) return null
    const base = this.#treeSize + 16
    return this.#decode(base + off, base)[0] as Record<string, any>
  }

  /** ISO country code (country, else registered country), cached per record; '' when unknown. */
  country(ip: string | ParsedIp): string {
    const p = typeof ip === 'string' ? parseIp(ip) : ip
    if (!p) return ''
    const off = this.#find(p)
    if (off < 0) return ''
    let c = this.#countryAt.get(off)
    if (c === undefined) {
      const base = this.#treeSize + 16
      const r = this.#decode(base + off, base)[0] as Record<string, any> | null
      c = String(r?.country?.iso_code ?? r?.registered_country?.iso_code ?? '')
      if (this.#countryAt.size < 100_000) this.#countryAt.set(off, c)
    }
    return c
  }

  /** Decode the value at `pos`; pointers are relative to `base`. Returns [value, next position]. */
  #decode(pos: number, base: number): [unknown, number] {
    const b = this.#buf
    const ctrl = b[pos++]
    let type = ctrl >> 5
    if (type === 1) { // pointer
      const ss = (ctrl >> 3) & 3, vvv = ctrl & 7
      let p: number
      if (ss === 0) p = (vvv << 8) | b[pos]
      else if (ss === 1) p = ((vvv << 16) | (b[pos] << 8) | b[pos + 1]) + 2048
      else if (ss === 2) p = ((vvv << 24) | (b[pos] << 16) | (b[pos + 1] << 8) | b[pos + 2]) + 526336
      else p = b.readUInt32BE(pos)
      return [this.#decode(base + p, base)[0], pos + ss + 1]
    }
    if (type === 0) type = 7 + b[pos++]
    let size = ctrl & 0x1f
    if (size === 29) size = 29 + b[pos++]
    else if (size === 30) { size = 285 + b.readUInt16BE(pos); pos += 2 }
    else if (size === 31) { size = 65821 + ((b[pos] << 16) | (b[pos + 1] << 8) | b[pos + 2]); pos += 3 }
    switch (type) {
      case 2: return [b.toString('utf8', pos, pos + size), pos + size]
      case 3: return [b.readDoubleBE(pos), pos + 8]
      case 4: return [b.subarray(pos, pos + size), pos + size]
      case 5: case 6: case 9: case 10: {
        let n = 0n
        for (let i = 0; i < size; i++) n = (n << 8n) | BigInt(b[pos + i])
        return [size <= 6 ? Number(n) : n, pos + size]
      }
      case 7: {
        const o: Record<string, unknown> = {}
        for (let i = 0; i < size; i++) {
          const [k, p1] = this.#decode(pos, base)
          const [v, p2] = this.#decode(p1, base)
          o[String(k)] = v
          pos = p2
        }
        return [o, pos]
      }
      case 8: { let n = 0; for (let i = 0; i < size; i++) n = (n << 8) | b[pos + i]; return [size === 4 ? n | 0 : n, pos + size] }
      case 11: {
        const a: unknown[] = []
        for (let i = 0; i < size; i++) { const [v, p1] = this.#decode(pos, base); a.push(v); pos = p1 }
        return [a, pos]
      }
      case 14: return [size !== 0, pos]
      case 15: return [b.readFloatBE(pos), pos + 4]
      default: return [null, pos + size]
    }
  }
}

let cached: { path: string; reader: MmdbReader | null; error?: string } | undefined

/** The reader for SEPARE_GEOIP_DB, or null (unset or unreadable; the error is logged once). */
export function geoip(): MmdbReader | null {
  const path = env.raw('SEPARE_GEOIP_DB')
  if (!path) return null
  if (cached?.path === path) return cached.reader
  try {
    cached = { path, reader: new MmdbReader(readFileSync(path)) }
  } catch (e) {
    cached = { path, reader: null, error: (e as Error).message }
    console.error(`[separe] SEPARE_GEOIP_DB (${path}) could not be read: ${(e as Error).message}; country rules are unavailable`)
  }
  return cached.reader
}

/** Tests only. */
export function resetGeoip() { cached = undefined }
