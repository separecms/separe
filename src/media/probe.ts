// WS-P (TES-223): duration and frame size of audio/video files from their container headers (no ffmpeg, no decoding):
// MP4/MOV/M4A (mvhd/tkhd boxes), WebM/Matroska (EBML Info/Tracks), WAV (fmt/data), MP3 (Xing/VBRI or CBR estimate),
// Ogg Vorbis/Opus (last granule position) and FLAC (STREAMINFO). Unknown or damaged files return {}. audio-field: also
// the audio codec of audio files (aac, opus, vorbis, mp3, flac, pcm, …).

interface MediaProbe { duration?: number; width?: number; height?: number; codec?: string; audioCodec?: string }

// TES-386: the video codec, as a short name (h264, hevc, av1, vp9, vp8, mpeg4), from the MP4 sample description or the
// Matroska CodecID. The video field shows it; nothing is decoded.
const MP4_CODECS: Record<string, string> = { avc1: 'h264', avc3: 'h264', hvc1: 'hevc', hev1: 'hevc', dvh1: 'hevc', dvhe: 'hevc', av01: 'av1', vp09: 'vp9', vp08: 'vp8', mp4v: 'mpeg4' }
const MKV_CODECS: Record<string, string> = { V_VP9: 'vp9', V_VP8: 'vp8', V_AV1: 'av1', 'V_MPEG4/ISO/AVC': 'h264', 'V_MPEGH/ISO/HEVC': 'hevc', V_THEORA: 'theora' }
// audio-field: the audio codec of audio files (the audio field and the media library show it as the format).
const MP4_AUDIO: Record<string, string> = { mp4a: 'aac', Opus: 'opus', fLaC: 'flac', alac: 'alac', '.mp3': 'mp3', 'ac-3': 'ac3', 'ec-3': 'eac3' }
const MKV_AUDIO: Record<string, string> = { A_OPUS: 'opus', A_VORBIS: 'vorbis', A_AAC: 'aac', A_FLAC: 'flac', 'A_MPEG/L3': 'mp3' }

const round = (n: number) => Math.round(n * 1000) / 1000
const ok = (n: number) => Number.isFinite(n) && n > 0 && n < 1e7

export function probeMedia(buf: Uint8Array, mime: string): MediaProbe {
  try {
    const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
    let r: MediaProbe = {}
    if (mime === 'video/mp4' || mime === 'video/quicktime' || mime === 'audio/mp4' || mime === 'video/3gpp') r = probeMp4(b)
    else if (mime === 'video/webm' || mime === 'video/x-matroska' || mime === 'audio/webm') r = probeMatroska(b)
    else if (mime === 'audio/wav') r = probeWav(b)
    else if (mime === 'audio/mpeg') r = probeMp3(b)
    else if (mime === 'audio/ogg' || mime === 'video/ogg') r = probeOgg(b)
    else if (mime === 'audio/flac') r = probeFlac(b)
    const out: MediaProbe = {}
    if (r.duration !== undefined && ok(r.duration)) out.duration = round(r.duration)
    if (r.width && r.height && ok(r.width) && ok(r.height)) { out.width = Math.round(r.width); out.height = Math.round(r.height) }
    // An audio file's codec is its audio codec; a video's is its video codec.
    const codec = mime.startsWith('audio/') ? r.audioCodec ?? (mime === 'audio/aac' ? 'aac' : undefined) : r.codec
    if (codec) out.codec = codec
    return out
  } catch { return {} }
}

// ---------------------------------------------------------------- ISO BMFF
function probeMp4(b: Buffer): MediaProbe {
  const out: MediaProbe = {}
  // OO: fragmented MP4 (moov with mvex, samples in moof/mdat pairs) has a zero duration in mvhd and often no mehd: the
  // duration is the end of the last fragment of the first track (tfdt + trun sample durations) in its mdhd timescale.
  let track = 0, scale = 0, trexDuration = 0, fragEnd = 0
  const fragment = (start: number, end: number) => { // one traf
    let p = start, id = 0, base = 0, defDur = 0, sum = 0
    while (p + 8 <= end) {
      const size = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8), body = p + 8
      if (size < 8 || p + size > end) return
      const flags = b.readUInt32BE(body) & 0xffffff
      if (type === 'tfhd') {
        id = b.readUInt32BE(body + 4)
        let q = body + 8 + (flags & 0x01 ? 8 : 0) + (flags & 0x02 ? 4 : 0)
        if (flags & 0x08) defDur = b.readUInt32BE(q)
      } else if (type === 'tfdt') base = b[body] === 1 ? Number(b.readBigUInt64BE(body + 4)) : b.readUInt32BE(body + 4)
      else if (type === 'trun') {
        const count = b.readUInt32BE(body + 4)
        let q = body + 8 + (flags & 0x01 ? 4 : 0) + (flags & 0x04 ? 4 : 0)
        const per = [0x100, 0x200, 0x400, 0x800].filter((f) => flags & f).length * 4
        if (!(flags & 0x100)) sum += count * (defDur || trexDuration)
        else for (let i = 0; i < count && q + 4 <= p + size; i++, q += per) sum += b.readUInt32BE(q)
      }
      p += size
    }
    if (id === (track || id)) { track ||= id; fragEnd = Math.max(fragEnd, base + sum) }
  }
  const walk = (start: number, end: number, depth: number) => {
    let p = start
    while (p + 8 <= end && depth < 8) {
      let size = b.readUInt32BE(p)
      const type = b.toString('latin1', p + 4, p + 8)
      let header = 8
      if (size === 1) { if (p + 16 > end) return; size = Number(b.readBigUInt64BE(p + 8)); header = 16 }
      else if (size === 0) size = end - p
      if (size < header || p + size > end) return
      const body = p + header
      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'mvex' || type === 'moof' || type === 'minf' || type === 'stbl') walk(body, p + size, depth + 1)
      else if (type === 'stsd' && body + 16 <= p + size) {
        const fourcc = b.toString('latin1', body + 12, body + 16)
        if (!out.codec && MP4_CODECS[fourcc]) out.codec = MP4_CODECS[fourcc]
        if (!out.audioCodec && MP4_AUDIO[fourcc]) out.audioCodec = MP4_AUDIO[fourcc]
      }
      else if (type === 'traf') fragment(body, p + size)
      else if (type === 'mdhd' && !scale) scale = b[body] === 1 ? b.readUInt32BE(body + 20) : b.readUInt32BE(body + 12)
      else if (type === 'trex' && !trexDuration) { if (!track) track = b.readUInt32BE(body + 4); trexDuration = b.readUInt32BE(body + 12) }
      else if (type === 'mvhd') {
        const v = b[body]
        const scale = v === 1 ? b.readUInt32BE(body + 20) : b.readUInt32BE(body + 12)
        const dur = v === 1 ? Number(b.readBigUInt64BE(body + 24)) : b.readUInt32BE(body + 16)
        if (scale) out.duration = dur / scale
      } else if (type === 'tkhd') {
        const v = b[body]
        const off = v === 1 ? 88 : 76
        if (body + off + 8 <= p + size) {
          const w = b.readUInt32BE(body + off) / 65536, h = b.readUInt32BE(body + off + 4) / 65536
          if (w > 0 && h > 0 && !out.width) { out.width = w; out.height = h }
        }
      }
      p += size
    }
  }
  walk(0, b.byteLength, 0)
  if (!out.duration && fragEnd && scale) out.duration = fragEnd / scale
  return out
}

// ---------------------------------------------------------------- EBML (WebM / Matroska)
function vint(b: Buffer, p: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | null {
  const first = b[p]
  if (first === undefined || first === 0) return null
  let len = 1
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++
  if (len > 8 || p + len > b.byteLength) return null
  let value = keepMarker ? first : first & ((0x80 >> (len - 1)) - 1)
  let allOnes = (first & ((0x80 >> (len - 1)) - 1)) === ((0x80 >> (len - 1)) - 1)
  for (let i = 1; i < len; i++) { value = value * 256 + b[p + i]; if (b[p + i] !== 0xff) allOnes = false }
  return { value, len, unknown: !keepMarker && allOnes }
}

function probeMatroska(b: Buffer): MediaProbe {
  const out: MediaProbe = {}
  let scale = 1_000_000, rawDuration: number | undefined
  const MASTERS = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0])
  const walk = (start: number, end: number, depth: number) => {
    let p = start
    while (p < end && depth < 6) {
      const id = vint(b, p, true); if (!id) return
      const size = vint(b, p + id.len, false); if (!size) return
      const body = p + id.len + size.len
      const stop = size.unknown ? end : Math.min(end, body + size.value)
      if (id.value === 0x1f43b675 && size.unknown) return // unknown-size cluster: the header part is over
      if (MASTERS.has(id.value)) walk(body, stop, depth + 1)
      else if (id.value === 0x2ad7b1) scale = b.readUIntBE(body, Math.min(6, size.value))
      else if (id.value === 0x4489) rawDuration = size.value === 4 ? b.readFloatBE(body) : b.readDoubleBE(body)
      else if (id.value === 0xb0 && !out.width) out.width = b.readUIntBE(body, Math.min(6, size.value))
      else if (id.value === 0xba && !out.height) out.height = b.readUIntBE(body, Math.min(6, size.value))
      else if (id.value === 0x86 && size.value < 64) {
        const id86 = b.toString('latin1', body, body + size.value)
        if (!out.codec && MKV_CODECS[id86]) out.codec = MKV_CODECS[id86]
        if (!out.audioCodec && MKV_AUDIO[id86]) out.audioCodec = MKV_AUDIO[id86]
      }
      if (size.unknown) return
      p = body + size.value
    }
  }
  walk(0, b.byteLength, 0)
  if (rawDuration !== undefined) out.duration = (rawDuration * scale) / 1e9
  else { const last = lastBlockTime(b); if (last > 0) out.duration = (last * scale) / 1e9 }
  return out
}

/**
 * TES-1000: the time of the last block, in timecode units: a browser's recording (MediaRecorder) has no Duration and
 * clusters of unknown size. Segment, clusters and block groups are entered, everything else is skipped by its size.
 */
function lastBlockTime(b: Buffer): number {
  const ENTER = new Set([0x18538067, 0x1f43b675, 0xa0])
  let p = 0, cluster = 0, last = 0
  while (p < b.byteLength) {
    const id = vint(b, p, true); if (!id) break
    const size = vint(b, p + id.len, false); if (!size) break
    const body = p + id.len + size.len
    if (ENTER.has(id.value)) { p = body; continue }
    if (size.unknown || body + size.value > b.byteLength) break // cut off: what was read so far counts
    if (id.value === 0xe7 && size.value >= 1 && size.value <= 6) cluster = b.readUIntBE(body, size.value)
    else if (id.value === 0xa3 || id.value === 0xa1) {
      const track = vint(b, body, false)
      if (track && body + track.len + 2 <= b.byteLength) last = Math.max(last, cluster + b.readInt16BE(body + track.len))
    }
    p = body + size.value
  }
  return last
}

// ---------------------------------------------------------------- WAV
function probeWav(b: Buffer): MediaProbe {
  let p = 12, byteRate = 0
  while (p + 8 <= b.byteLength) {
    const id = b.toString('latin1', p, p + 4), size = b.readUInt32LE(p + 4)
    if (id === 'fmt ') byteRate = b.readUInt32LE(p + 16)
    if (id === 'data') return byteRate ? { duration: Math.min(size, b.byteLength - p - 8) / byteRate, audioCodec: 'pcm' } : {}
    p += 8 + size + (size & 1)
  }
  return {}
}

// ---------------------------------------------------------------- MP3
/** MPEG audio bitrates in kb/s by `<version>-<layer>`, indexed by the header's bitrate bits (also read by transcribe.ts). */
export const BITRATES: Record<string, number[]> = {
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
}
export const RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

function probeMp3(b: Buffer): MediaProbe {
  let p = 0
  if (b.toString('latin1', 0, 3) === 'ID3') {
    const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)
    p = 10 + size + (b[5] & 0x10 ? 10 : 0)
  }
  const limit = Math.min(b.byteLength - 4, p + 65536)
  for (; p < limit; p++) if (b[p] === 0xff && (b[p + 1] & 0xe0) === 0xe0) break
  if (p >= limit) return {}
  const verBits = (b[p + 1] >> 3) & 3, layerBits = (b[p + 1] >> 1) & 3
  if (verBits === 1 || layerBits === 0) return {}
  const layer = 4 - layerBits
  const v = verBits === 3 ? 1 : 2
  const bitrate = (BITRATES[`${v}-${layer}`] ?? [])[(b[p + 2] >> 4) & 15] ?? 0
  const rate = RATES[verBits]?.[(b[p + 2] >> 2) & 3]
  if (!rate) return {}
  const samples = layer === 1 ? 384 : layer === 3 && v === 2 ? 576 : 1152
  const mono = ((b[p + 3] >> 6) & 3) === 3
  const side = v === 1 ? (mono ? 17 : 32) : mono ? 9 : 17
  const xing = p + 4 + side
  const tag = b.toString('latin1', xing, xing + 4)
  const audioCodec = layer === 3 ? 'mp3' : 'mp2'
  if ((tag === 'Xing' || tag === 'Info') && b.readUInt32BE(xing + 4) & 1) return { duration: (b.readUInt32BE(xing + 8) * samples) / rate, audioCodec }
  if (b.toString('latin1', p + 36, p + 40) === 'VBRI') return { duration: (b.readUInt32BE(p + 36 + 14) * samples) / rate, audioCodec }
  return bitrate ? { duration: ((b.byteLength - p) * 8) / (bitrate * 1000), audioCodec } : { audioCodec }
}

// ---------------------------------------------------------------- Ogg
function probeOgg(b: Buffer): MediaProbe {
  const head = b.subarray(0, Math.min(b.byteLength, 4096))
  let rate = 0
  const vorbis = head.indexOf('\x01vorbis', 0, 'latin1')
  if (vorbis >= 0) rate = b.readUInt32LE(vorbis + 12)
  let preSkip = 0
  const opus = head.indexOf('OpusHead', 0, 'latin1')
  if (opus >= 0) { rate = 48000; preSkip = b.readUInt16LE(opus + 10) }
  if (!rate) return {}
  const audioCodec = opus >= 0 ? 'opus' : 'vorbis'
  const from = Math.max(0, b.byteLength - 65536)
  const last = b.lastIndexOf('OggS', b.byteLength - 1, 'latin1')
  if (last < from || last + 14 > b.byteLength) return { audioCodec }
  const granule = Number(b.readBigUInt64LE(last + 6))
  return { duration: (granule - preSkip) / rate, audioCodec }
}

// ---------------------------------------------------------------- FLAC
function probeFlac(b: Buffer): MediaProbe {
  if (b.byteLength < 26 || (b[4] & 0x7f) !== 0) return {}
  const rate = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4)
  const total = (b[21] & 0x0f) * 2 ** 32 + b.readUInt32BE(22)
  return rate && total ? { duration: total / rate, audioCodec: 'flac' } : { audioCodec: 'flac' }
}
