// audio-field: the Demo site's audio sample, synthesized at seed time (no download, no licence): a three-note chime
// (C5, E5, G5 with a soft decay), 3 seconds of 16-bit mono PCM at 8 kHz, about 48 KB as a WAV file.

const RATE = 8000
const SECONDS = 3
const NOTES: [number, number][] = [[523.25, 0], [659.25, 0.5], [783.99, 1]] // frequency (Hz), start (s)

/** A WAV file (RIFF, PCM) with the chime. Deterministic: the same bytes on every run, so the library deduplicates it. */
export function demoChimeWav(): Uint8Array {
  const samples = RATE * SECONDS
  const buf = Buffer.alloc(44 + samples * 2)
  buf.write('RIFF', 0, 'latin1'); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVE', 8, 'latin1')
  buf.write('fmt ', 12, 'latin1'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'latin1'); buf.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) {
    const t = i / RATE
    let v = 0
    for (const [f, start] of NOTES) {
      const d = t - start
      if (d < 0) continue
      const attack = Math.min(1, d / 0.01) // 10 ms attack, no click
      v += Math.sin(2 * Math.PI * f * d) * attack * Math.exp(-d * 2.2) * 0.28
    }
    const fade = Math.min(1, (SECONDS - t) / 0.05) // fade out over the last 50 ms
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * fade)) * 32767), 44 + i * 2)
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}
