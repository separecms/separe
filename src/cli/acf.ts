// WS-L: `separe migration import-acf`: convert an ACF field group export to Sanity-style types. It runs the schema engine
// (the converter and the meta-validation), so it is a command of the server CLI; sdk/cli/schema.ts reaches it through
// localEngine().
import { readFileSync, writeFileSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { importAcf } from '../schema/acf.ts'
import { checkSchema } from '../schema/meta.ts'
import { schemaToCode } from '../schema/code.ts'
import { stableStringify } from '../lib/json.ts'
import { CliError, sayErr, plural } from '../../sdk/cli/tty.ts'

const EXIT = { ok: 0, error: 1 } as const

export function importAcfCli(file: string | undefined, values: { out?: string; json?: boolean }, print: (s?: string) => void): number {
  if (!file) throw new CliError('separe migration import-acf needs an ACF export', { code: 'bad_request', hint: 'separe migration import-acf acf-export.json --out schema.ts' })
  let input: unknown
  try { input = JSON.parse(readFileSync(resolve(file), 'utf8')) } catch (e) { throw new CliError(`Cannot read ${file}: ${(e as Error).message}`, { code: 'bad_request', hint: 'Pass the JSON file of ACF → Tools → Export' }) }
  const { schema, report } = importAcf(input)
  if (!schema.types.length) throw new CliError(`No ACF field groups in ${file}`, { code: 'bad_request', hint: 'Export the field groups in WordPress: ACF → Tools → Export' })
  const issues = checkSchema(schema)
  // 0.17: --out schema.ts writes defineType code (the default), --out *.json the JSON wire format.
  if (values.out) writeFileSync(resolve(values.out), extname(values.out) === '.json' ? stableStringify(schema, 2) + '\n' : schemaToCode(schema))
  if (values.json) { print(JSON.stringify({ schema: values.out ? undefined : schema, report, issues }, null, 2)); return issues.length ? EXIT.error : EXIT.ok }
  if (!values.out) print(schemaToCode(schema))
  const err = sayErr
  err(`✓ ${plural(report.groups, 'field group')}, ${plural(report.fields, 'field')} → ${report.types.map((t) => `${t.name} (${t.singleton ? 'singleton' : t.kind})`).join(', ')}${values.out ? ` → ${values.out}` : ''}`)
  for (const [from, m] of Object.entries(report.mapped)) err(`  ${from.padEnd(18)} → ${m.to} ×${m.count}`)
  if (report.renamed.length) { err('Renamed:'); for (const r of report.renamed) err(`  ${r.path}: ${r.from} → ${r.to}`) }
  if (report.unsupported.length) { err('Not imported / needs attention:'); for (const u of report.unsupported) err(`  ${u.path} · ${u.setting}: ${u.note}`) }
  if (issues.length) { err('Schema problems:'); for (const i of issues.slice(0, 20)) err(`  ${i.path}  ${i.message}`); return EXIT.error }
  return EXIT.ok
}
