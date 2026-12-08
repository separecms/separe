// A small line diff for "what changes" previews (llms.txt before and after a configuration change). Pure ES module.

/**
 * Line diff of two texts: `{ added, removed, unchanged, lines: [{ op: ' ' | '+' | '-', text }] }`. Common leading and
 * trailing lines are matched first; the middle uses an LCS table when it is small enough, else it is shown as
 * replaced.
 */
export function diffLines(a, b) {
  const x = String(a ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  const y = String(b ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  if (a === '' || a == null) x.length = 0
  if (b === '' || b == null) y.length = 0
  let s = 0
  while (s < x.length && s < y.length && x[s] === y[s]) s++
  let ex = x.length
  let ey = y.length
  while (ex > s && ey > s && x[ex - 1] === y[ey - 1]) { ex--; ey-- }
  const mid = []
  const xm = x.slice(s, ex)
  const ym = y.slice(s, ey)
  if (xm.length * ym.length <= 2_000_000) {
    const n = xm.length
    const m = ym.length
    const t = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = xm[i] === ym[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (xm[i] === ym[j]) { mid.push({ op: ' ', text: xm[i] }); i++; j++ } else if (t[i + 1][j] >= t[i][j + 1]) mid.push({ op: '-', text: xm[i++] })
      else mid.push({ op: '+', text: ym[j++] })
    }
    while (i < n) mid.push({ op: '-', text: xm[i++] })
    while (j < m) mid.push({ op: '+', text: ym[j++] })
  } else {
    for (const l of xm) mid.push({ op: '-', text: l })
    for (const l of ym) mid.push({ op: '+', text: l })
  }
  const lines = [...x.slice(0, s).map((text) => ({ op: ' ', text })), ...mid, ...x.slice(ex).map((text) => ({ op: ' ', text }))]
  return { added: lines.filter((l) => l.op === '+').length, removed: lines.filter((l) => l.op === '-').length, unchanged: lines.filter((l) => l.op === ' ').length, lines }
}

/** A unified-diff style text of the changed lines with `context` lines around them ("@@" between hunks). */
export function unifiedDiff(d, context = 2) {
  const keep = new Set()
  d.lines.forEach((l, i) => { if (l.op !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(d.lines.length - 1, i + context); k++) keep.add(k) })
  const out = []
  let last = -2
  for (const i of [...keep].sort((p, q) => p - q)) {
    if (i !== last + 1) out.push('@@')
    out.push(`${d.lines[i].op}${d.lines[i].text}`)
    last = i
  }
  return out.join('\n')
}
