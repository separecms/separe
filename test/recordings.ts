// Recordings for tests (TES-1000), made of bytes: no fixtures, no speech.

/** A WAV of `seconds` at 8 kHz, 8 bit, mono (8 KB a second). */
export function wav(seconds: number): Uint8Array {
  const data = seconds * 8000, b = Buffer.alloc(44 + data, 0x80)
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(data, 40)
  return new Uint8Array(b)
}

const el = (id: number[], body: Buffer) => Buffer.concat([Buffer.from(id), Buffer.from([0x40 | (body.length >> 8), body.length & 0xff]), body])
const open = (id: number[], body: Buffer) => Buffer.concat([Buffer.from(id), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), body])
const uint = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }

/** What a browser's MediaRecorder writes: WebM Opus, no Duration, a segment and clusters of unknown size, a block a second. */
export function browserWebm(seconds: number): Uint8Array {
  const head = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], Buffer.from('webm')))
  const info = el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], uint(1_000_000)))
  const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], Buffer.concat([el([0xd7], Buffer.from([1])), el([0x83], Buffer.from([2])), el([0x86], Buffer.from('A_OPUS'))])))
  const clusters: Buffer[] = []
  for (let at = 0; at <= seconds; at += 10) {
    const blocks: Buffer[] = [el([0xe7], uint(at * 1000))]
    for (let s = at; s <= Math.min(seconds, at + 9); s++) { const rel = Buffer.alloc(2); rel.writeInt16BE((s - at) * 1000); blocks.push(el([0xa3], Buffer.concat([Buffer.from([0x81]), rel, Buffer.from([0x80, 1, 2, 3])]))) }
    clusters.push(open([0x1f, 0x43, 0xb6, 0x75], Buffer.concat(blocks)))
  }
  return new Uint8Array(Buffer.concat([head, open([0x18, 0x53, 0x80, 0x67], Buffer.concat([info, tracks, ...clusters]))]))
}
