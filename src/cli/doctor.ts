// WS-O (onboarding): `separe doctor`, the health checks of src/setup/doctor.ts in the terminal.
//   separe doctor [--json] [--offline] [--strict] [--send-test you@example.com] [--only db,email]
// Exit code 1 when a check fails (with --strict also on warnings). Reference: docs/reference/cli/server.md#doctor.
import { parseArgs } from '../../sdk/cli/args.ts'
import { runDoctor, DOCTOR_CHECKS, type CheckResult } from '../setup/doctor.ts'
import { c, sym, out as ttyOut, setColor, pad, banner, formatHelp, printError, CliError, reflow, outWidth, tint } from '../../sdk/cli/tty.ts'
import { isEmail } from '../email/mailer.ts'
import { remoteDoctorCli } from '../../sdk/cli/doctor-remote.ts'

/** TES-811: URLs in the brand colour (the lines are wrapped where they are printed). */
const out = (line = '') => ttyOut(tint(line))

const HELP = `separe doctor                      check the configuration, database, storage, email, URL, clock, disk, backups…
  --json                            machine-readable report ({ ok, summary, checks: [{ id, status, message, hint }] })
  --offline                         no outbound calls (SMTP, API keys, public URL, time server)
  --send-test <email>               also send a real test email
  --only <id,id>                    run only these checks (${DOCTOR_CHECKS.join(', ')})
  --strict                          exit 1 on warnings too
  --no-color
separe doctor --url <server>       check this machine's way to another server instead (--project, --token; separe doctor --url <server> --help)`

export async function doctorCli(argv: string[]): Promise<number> {
  // AA: with --url, the client CLI's doctor (sdk/cli/doctor-remote.ts): the way from this machine to that server.
  if (argv.some((a) => a === '--url' || a.startsWith('--url='))) return remoteDoctorCli(argv)
  let v: Record<string, string | boolean | undefined>
  try {
    v = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
      help: { type: 'boolean' }, json: { type: 'boolean' }, offline: { type: 'boolean' }, strict: { type: 'boolean' },
      'send-test': { type: 'string' }, only: { type: 'string' }, 'no-color': { type: 'boolean' },
    } }).values as Record<string, string | boolean | undefined>
  } catch (e) { printError(e); return 2 }
  if (v.help) { console.log(formatHelp(HELP)); return 0 }
  if (v['no-color']) setColor(false)
  const only = typeof v.only === 'string' ? v.only.split(',').map((s) => s.trim()).filter(Boolean) : undefined
  const unknown = only?.filter((id) => !(DOCTOR_CHECKS as readonly string[]).includes(id))
  if (unknown?.length) { printError(new CliError(`Unknown check: ${unknown.join(', ')}`, { code: 'bad_flag', hint: `Checks: ${DOCTOR_CHECKS.join(', ')}` })); return 2 }
  const sendTest = typeof v['send-test'] === 'string' ? v['send-test'] : undefined
  if (sendTest !== undefined && !isEmail(sendTest)) { printError(new CliError(`--send-test needs an email address, got "${sendTest}"`, { code: 'bad_flag', hint: 'separe doctor --send-test you@example.com' })); return 2 }
  const report = await runDoctor({ where: 'cli', offline: !!v.offline, sendTest, only })
  const failed = report.summary.fail > 0 || (!!v.strict && report.summary.warn > 0)
  if (v.json) { console.log(JSON.stringify(report, null, 2)); return failed ? 1 : 0 }
  out('')
  out(banner(report.version, 'doctor', { compact: true }) ?? `  ${c.bold('Separe doctor')} ${c.dim(report.version)}`)
  out('')
  const w = Math.max(...report.checks.map((x) => x.title.length))
  const icon = (s: CheckResult['status']) => (s === 'ok' ? sym.ok() : s === 'warn' ? sym.warn() : s === 'fail' ? sym.fail() : sym.skip())
  for (const ch of report.checks) {
    const msg = ch.status === 'fail' ? c.red(ch.message) : ch.status === 'warn' ? c.yellow(ch.message) : ch.status === 'skip' ? c.dim(ch.message) : ch.message
    // TES-811: wrapped to the terminal, the message and the hint under the message column
    out(reflow(`  ${icon(ch.status)} ${pad(c.bold(ch.title), w)}  ${msg}`, outWidth()))
    if (ch.hint && (ch.status === 'warn' || ch.status === 'fail')) out(reflow(`    ${' '.repeat(w)}  ${c.dim('→ ' + ch.hint)}`, outWidth()))
  }
  const s = report.summary
  out('')
  out(`  ${s.fail ? c.red(c.bold(`${s.fail} failed`)) : c.green(c.bold('No failures'))}${c.dim(` · ${s.ok} ok · ${s.warn} warning${s.warn === 1 ? '' : 's'} · ${s.skip} skipped`)}`)
  out('')
  return failed ? 1 : 0
}
