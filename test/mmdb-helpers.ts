// A minimal MaxMind DB for tests (the firewall's country rules, the client details module): an IPv4 tree with 24-bit
// records mapping prefixes to { country: { iso_code } }, the layout of GeoLite2 and DB-IP Lite country databases.
import { parseIp } from '../sdk/firewall.js'

/** A minimal MaxMind DB (IPv4 tree, 24-bit records) mapping prefixes to { country: { iso_code } }. */
export function buildMmdb(entries: [string, number, string][]): Buffer {
  const enc = (v: unknown): Buffer => {
    const ctl = (type: number, size: number) => (type <= 7 ? Buffer.from([(type << 5) | size]) : Buffer.from([size, type - 7]))
    if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([ctl(2, b.length), b]) }
    if (typeof v === 'number') { const b = Buffer.alloc(4); b.writeUInt32BE(v); return Buffer.concat([ctl(6, 4), b]) }
    if (Array.isArray(v)) return Buffer.concat([ctl(11, v.length), ...v.map(enc)])
    const o = v as Record<string, unknown>
    return Buffer.concat([ctl(7, Object.keys(o).length), ...Object.entries(o).flatMap(([k, x]) => [enc(k), enc(x)])])
  }
  // Data section.
  const data: Buffer[] = []
  const offsets: number[] = []
  let size = 0
  for (const [, , cc] of entries) { offsets.push(size); const b = enc({ country: { iso_code: cc, names: { en: cc } } }); data.push(b); size += b.length }
  // Binary trie over the prefixes.
  const nodes: [number | null, number | null][] = [[null, null]]
  entries.forEach(([net, bits], i) => {
    const n = parseIp(net) as { v: 4; n: number }
    let node = 0
    for (let b = 0; b < bits; b++) {
      const bit = Math.floor(n.n / 2 ** (31 - b)) % 2
      if (b === bits - 1) { nodes[node][bit] = -(i + 1); break }
      let nx = nodes[node][bit]
      if (nx === null || nx < 0) { nodes.push([null, null]); nx = nodes.length - 1; nodes[node][bit] = nx }
      node = nx
    }
  })
  const count = nodes.length
  const rec = (x: number | null) => (x === null ? count : x < 0 ? count + 16 + offsets[-x - 1] : x)
  const tree = Buffer.alloc(count * 6)
  nodes.forEach(([l, r], i) => { tree.writeUIntBE(rec(l), i * 6, 3); tree.writeUIntBE(rec(r), i * 6 + 3, 3) })
  const meta = enc({ node_count: count, record_size: 24, ip_version: 4, database_type: 'Test-Country', binary_format_major_version: 2, binary_format_minor_version: 0, build_epoch: 1, languages: ['en'], description: { en: 'test' } })
  return Buffer.concat([tree, Buffer.alloc(16), ...data, Buffer.from([0xab, 0xcd, 0xef]), Buffer.from('MaxMind.com'), meta])
}

