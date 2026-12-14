// Small PDFs for tests: pages of content-stream operators, WinAnsi text (F1), an optional ToUnicode map (F2,
// Identity-H) and a fake /Encrypt entry (TES-815 assistant attachments, TES-763 file text).
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'

/** A PDF of the given page contents, with a WinAnsi Helvetica font (`F1`) and, when `cmap`, a Type0 font (`F2`) whose ToUnicode map is compressed. */
export function pdf(pages: string[], opts: { cmap?: string; encrypt?: boolean } = {}): Uint8Array {
  const objs: (string | Buffer)[] = []
  const add = (o: string | Buffer) => { objs.push(o); return objs.length }
  const stream = (data: Buffer, dict = '') => Buffer.concat([Buffer.from(`<< /Length ${data.length}${dict} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')])
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const fonts = [`/F1 ${f1} 0 R`]
  if (opts.cmap) {
    const cm = add(stream(deflateSync(Buffer.from(opts.cmap, 'latin1')), ' /Filter /FlateDecode'))
    fonts.push(`/F2 ${add(`<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /ToUnicode ${cm} 0 R /DescendantFonts [] >>`)} 0 R`)
  }
  const pagesId = objs.length + 1 + pages.length * 2
  const kids: number[] = []
  for (const content of pages) {
    const c = add(stream(deflateSync(Buffer.from(content, 'latin1')), ' /Filter /FlateDecode'))
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${fonts.join(' ')} >> >> /Contents ${c} 0 R >>`))
  }
  assert.equal(add(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`), pagesId)
  const root = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  const offsets: number[] = []
  let at = parts[0].length
  objs.forEach((o, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n', 'latin1')])
    offsets.push(at); parts.push(b); at += b.length
  })
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${root} 0 R${opts.encrypt ? ' /Encrypt 99 0 R' : ''} >>\nstartxref\n${at}\n%%EOF\n`, 'latin1'))
  return new Uint8Array(Buffer.concat(parts))
}
/** A one-page PDF with these words. */
export const textPdf = (words: string) => pdf([`BT /F1 12 Tf 72 720 Td (${words}) Tj ET`])
/** A PDF whose page draws no text (a scanned page). */
export const scanPdf = () => pdf(['q 100 0 0 100 0 0 cm 0.5 g 0 0 1 1 re f Q'])
