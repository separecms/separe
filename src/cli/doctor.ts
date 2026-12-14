// WS-O (onboarding): `separe doctor`, the health checks of src/setup/doctor.ts in the terminal.
//   separe doctor [--json] [--offline] [--strict] [--send-test you@example.com] [--only db,email]
// Exit code 1 when a check fails (with --strict also on warnings). Reference: docs/reference/cli/server.md#doctor.
import { parseArgs } from '../../sdk/cli/args.ts'
import { runDoctor, DOCTOR_CHECKS } from '../setup/doctor.ts'
import { setColor, printError, CliError } from '../../sdk/cli/tty.ts'
import { isEmail } from '../email/mailer.ts'
import { printChecks, remoteDoctorCli } from '../../sdk/cli/doctor-remote.ts'
import { helpText } from './help.ts'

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
  if (v.help) { console.log(helpText('doctor', { checks: DOCTOR_CHECKS.join(', ') })); return 0 }
  if (v['no-color']) setColor(false)
  const only = typeof v.only === 'string' ? v.only.split(',').map((s) => s.trim()).filter(Boolean) : undefined
  const unknown = only?.filter((id) => !(DOCTOR_CHECKS as readonly string[]).includes(id))
  if (unknown?.length) { printError(new CliError(`Unknown check: ${unknown.join(', ')}`, { code: 'bad_flag', hint: `Checks: ${DOCTOR_CHECKS.join(', ')}` })); return 2 }
  const sendTest = typeof v['send-test'] === 'string' ? v['send-test'] : undefined
  if (sendTest !== undefined && !isEmail(sendTest)) { printError(new CliError(`--send-test needs an email address, got "${sendTest}"`, { code: 'bad_flag', hint: 'separe doctor --send-test you@example.com' })); return 2 }
  const report = await runDoctor({ where: 'cli', offline: !!v.offline, sendTest, only })
  const failed = report.summary.fail > 0 || (!!v.strict && report.summary.warn > 0)
  if (v.json) { console.log(JSON.stringify(report, null, 2)); return failed ? 1 : 0 }
  printChecks(report, 'doctor', report.version)
  return failed ? 1 : 0
}
