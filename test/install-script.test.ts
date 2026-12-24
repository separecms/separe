// TES-395, TES-396, TES-737: the one-command installer (scripts/install.sh), for a server and for this computer. Only
// what runs without root, network or Docker: syntax, --help, argument errors, the --dry-run plans (with a domain,
// without one, behind a web server, on this computer, upgrade, --json, --uninstall, --purge) on faked machines, and the
// wizard's functions with scripted answers; checks are reported, never enforced, and change nothing. The full path
// (Docker install, the reachability round-trip, the build, Caddy's certificates, upgrade, rollback, uninstall) is
// checked on a test server and on a computer: docs/self-hosting/install-script.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { writeStub } from './stub-helpers.ts'

const root = join(import.meta.dirname, '..')
const script = join(root, 'scripts/install.sh')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string
const tmp = mkdtempSync(join(tmpdir(), 'separe-install-'))
test.after(() => rmSync(tmp, { recursive: true, force: true }))

// This machine with a Docker Engine that answers at once: the plans do not depend on the Docker here, and the real one
// takes 0.3 s of each dry run. The first dry run with a domain runs against the machine as it is (installHere).
const withDocker = mkdtempSync(join(tmp, 'bin-engine-'))
writeStub(join(withDocker, 'docker'), `#!/bin/sh
case "$*" in
  --version) echo "Docker version 29.0.1, build a5c7197" ;;
  "version --format {{.Server.Version}}") echo 29.0.1 ;;
  "compose version --short") echo 2.40.0 ;;
  "info --format {{.OperatingSystem}}") echo "Ubuntu 24.04.3 LTS" ;;
esac
`)
const engineEnv = { ...process.env, PATH: `${withDocker}:${process.env.PATH}`, NO_COLOR: '1' }
/** Runs the installer without a terminal (stdin closed, stdout a pipe), as cloud-init does. */
function install(...args: string[]) { return installWith(engineEnv, ...args) }
const installHere = (...args: string[]) => installWith({ ...process.env, NO_COLOR: '1' }, ...args)
function installWith(env: NodeJS.ProcessEnv, ...args: string[]) {
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 60_000 })
  return { code: r.status, out: r.stdout + r.stderr }
}
const dryRun = (...args: string[]) => install('--dry-run', '--skip-dns-check', ...args)

test('the script parses and runs only through main on its last line', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0)
  const lines = readFileSync(script, 'utf8').trimEnd().split('\n')
  assert.equal(lines.at(-1), 'main "$@"', 'a truncated download must not run half a script')
  assert.match(lines.slice(0, 20).join('\n'), /^set -Eeuo pipefail$/m)
})

test('shellcheck is clean (when installed)', { skip: spawnSync('shellcheck', ['--version']).status !== 0 && 'shellcheck not installed' }, () => {
  const r = spawnSync('shellcheck', ['-x', script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('--help lists every option and the exit codes', () => {
  const r = install('--help')
  assert.equal(r.code, 0)
  for (const flag of ['--local', '--server', '--domain', '--email', '--ip', '--version', '--with storage', '--with postgres', '--analytics', '--firewall', '--wait', '--require-https', '--skip-dns-check', '--staging', '--dir', '--source', '--json', '--yes', '--dry-run', '--uninstall', '--purge', '--behind-proxy', '--port', '--build-timeout', 'COMPOSE_PROJECT_NAME', 'SEPARE_IMAGE'])
    assert.ok(r.out.includes(flag), flag)
  assert.match(r.out, /Exit codes: 0 installed .*1 failed, 2 usage error/)
})

test('TES-720: a build step that hangs is stopped after the time limit, with everything it started, and the hint to run again', () => {
  // The installer's functions without its last line (main), driven with a limit of 1 second and shorter pauses between
  // its looks at the process (it looks every 2 seconds).
  const lib = join(tmp, 'install-lib.sh')
  writeFileSync(lib, readFileSync(script, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n') + '\n')
  const pidFile = join(tmp, 'hung.pid')
  const log = join(tmp, 'hung.log')
  const driver = `source "$1"; init_settings; init_colors; LOG_FILE="$2"; LOG_READY=1; sleep() { command sleep 0.2; }
run_long --limit 1 "Run the installer again." "Building the image" bash -c 'sleep 120 & echo $! > "$1"; wait' _ "$3"`
  const t0 = Date.now()
  const r = spawnSync('bash', ['-c', driver, 'driver', lib, log, pidFile], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' }, timeout: 60_000 })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stderr, /Building the image did not finish within 0m01s and was stopped\./)
  assert.match(r.stderr, /Run the installer again\./)
  assert.ok(Date.now() - t0 < 30_000, 'stopped long before the command would end')
  const hung = Number(readFileSync(pidFile, 'utf8').trim())
  let alive = true
  try { process.kill(hung, 0) } catch { alive = false }
  assert.equal(alive, false, 'the process the command started is gone too')
  assert.match(readFileSync(log, 'utf8'), /stopped after 0m01s/)
})

test('--build-timeout: minutes from 5 to 240, shown in the plan', () => {
  for (const bad of ['4', '241', 'soon']) {
    const r = install('--dry-run', '--build-timeout', bad)
    assert.equal(r.code, 2, r.out)
    assert.match(r.out, /--build-timeout must be a number of minutes from 5 to 240/)
  }
  const r = dryRun('--ip', '203.0.113.7', '--source', root, '--dir', join(tmp, 'build-timeout'), '--build-timeout', '45')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /docker compose build --pull separe \(.*stopped after 45 minutes\)/)
  assert.match(dryRun('--ip', '203.0.113.7', '--source', root, '--dir', join(tmp, 'build-timeout')).out, /stopped after 30 minutes/, 'the default')
})

test('argument errors exit 2 with a message', () => {
  const cases: Array<[string[], RegExp]> = [
    [['--bogus'], /Unknown option: --bogus/],
    [['--domain'], /--domain needs a value/],
    [['--dry-run', '--domain', 'https://cms.example.com/x'], /Not a domain name/],
    [['--dry-run', '--domain', 'cms.example.com', '--email', 'nope'], /Not an email address/],
    [['--dry-run', '--domain', 'cms.example.com', '--version', 'latest'], /--version must look like v0\.42\.0/],
    [['--dry-run', '--domain', 'cms.example.com', '--version', '1.0.0', '--source', root], /--version or --source, not both/],
    [['--dry-run', '--domain', 'cms.example.com', '--with', 'redis'], /Unknown --with option: redis/],
    [['--dry-run', '--domain', 'cms.example.com', '--dir', 'relative'], /--dir must be an absolute path/],
    [['--dry-run', '--wait', 'soon'], /--wait must be a number of minutes/],
    [['--dry-run', '--ip', '1.2.3'], /--ip must be an IPv4 address/],
    [['--uninstall', '--purge'], /Use one of --uninstall, --purge and --rollback, not two\./],
    [['--purge', '--rollback'], /Use one of --uninstall, --purge and --rollback, not two\./],
    [['--rollback', '--version', 'v1.0.0'], /--rollback takes only --dir, --local, --server, --yes, --json and --dry-run/],
    [['--uninstall', '--domain', 'cms.example.com'], /--uninstall takes only --dir, --local, --server, --yes, --json and --dry-run/],
    [['--purge', '--behind-proxy'], /--purge takes only --dir, --local, --server, --yes, --json and --dry-run/],
    [['--dry-run', '--local', '--server'], /Use --local or --server, not both/],
    [['--dry-run', '--local', '--domain', 'cms.example.com'], /--domain does not go with --local: on this computer Separe runs on http:\/\/localhost/],
    [['--dry-run', '--local', '--ip', '203.0.113.7'], /--ip does not go with --local/],
    [['--dry-run', '--local', '--behind-proxy'], /--behind-proxy does not go with --local/],
    [['--dry-run', '--local', '--email', 'you@example.com'], /--email does not go with --local/],
    [['--dry-run', '--local', '--firewall'], /--firewall does not go with --local/],
    [['--dry-run', '--local', '--staging'], /--staging does not go with --local/],
    [['--dry-run', '--local', '--port', '80'], /--port must be a port number from 1024 to 65535/],
    [['--dry-run', '--server', '--port', '4500'], /--port goes with --local or --behind-proxy/],
    [['--dry-run', '--behind-proxy'], /--behind-proxy needs --domain <name>/],
    [['--dry-run', '--behind-proxy', '--domain', 'https://cms.example.com/x'], /Not a domain name/],
    [['--dry-run', '--domain', 'cms.example.com', '--port', '4500'], /--port goes with --local or --behind-proxy/],
    [['--dry-run', '--behind-proxy', '--domain', 'cms.example.com', '--port', '443'], /--port must be a port number from 1024 to 65535/],
    [['--dry-run', '--behind-proxy', '--domain', 'cms.example.com', '--port', 'x'], /--port must be a port number/],
    [['--dry-run', '--behind-proxy', '--domain', 'cms.example.com', '--firewall'], /--firewall does not go with --behind-proxy/],
    [['--dry-run', '--behind-proxy', '--domain', 'cms.example.com', '--email', 'you@example.com'], /--email does not go with --behind-proxy/],
  ]
  for (const [args, message] of cases) {
    const r = install(...args)
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.out}`)
    assert.match(r.out, message)
  }
  const json = spawnSync('bash', [script, '--json', '--bogus'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } })
  assert.equal(json.status, 2)
  assert.deepEqual(JSON.parse(json.stdout), { ok: false, exitCode: 2, error: 'Unknown option: --bogus' })
  // Not root (a real run, no --dry-run): exit 1, and --json still prints the result with the reason.
  if (process.getuid?.() !== 0) {
    const notRoot = spawnSync('bash', [script, '--json', '--yes', '--server', '--source', root, '--dir', join(tmp, 'not-root')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' }, timeout: 60_000 })
    assert.equal(notRoot.status, 1, notRoot.stderr)
    const j = JSON.parse(notRoot.stdout)
    assert.equal(j.ok, false)
    assert.equal(j.exitCode, 1)
    assert.equal(j.error, 'Run the installer as root.')
  }
})

test('TES-750: the install folder in .env: a new install writes it, an upgrade adds or corrects it, a quote leaves it out', () => {
  // The dry runs name the line.
  const fresh = join(tmp, 'folder-fresh')
  const r = dryRun('--domain', 'cms.example.com', '--source', root, '--dir', fresh)
  assert.equal(r.code, 0, r.out)
  assert.ok(r.out.includes(`SEPARE_INSTALL_DIR='${fresh}'`), r.out)
  const old = join(tmp, 'folder-upgrade')
  mkdirSync(old, { recursive: true })
  const oldEnv = 'COMPOSE_PROFILES=tls\nSEPARE_SERVER_IPS="203.0.113.7"\n'
  writeFileSync(join(old, '.env'), oldEnv)
  writeFileSync(join(old, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const up = dryRun('--source', root, '--dir', old)
  assert.equal(up.code, 0, up.out)
  assert.ok(up.out.includes(`would add SEPARE_INSTALL_DIR='${old}' in .env`), up.out)
  assert.equal(readFileSync(join(old, '.env'), 'utf8'), oldEnv, 'a dry run changes nothing')

  // The functions themselves, on files (the installer's functions without its last line, main).
  const lib = join(tmp, 'folder-lib.sh')
  writeFileSync(lib, readFileSync(script, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n') + '\n')
  const drive = (code: string, ...args: string[]) => {
    // TES-775: the host command goes to a temporary folder, never to /usr/local/bin.
    const x = spawnSync('bash', ['-c', `source "$1"; init_settings; init_colors; LOG_FILE=/dev/null; HOST_COMMAND_FILE="$2"; shift 2; ${code}`, 'driver', lib, join(tmp, 'folder-bin', 'separe-server'), ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 60_000 })
    assert.equal(x.status, 0, x.stdout + x.stderr)
    return x.stdout + x.stderr
  }
  // An upgrade of an install without the line: added at the end; nothing else changes, the mode stays 600.
  const env = join(tmp, 'folder.env')
  writeFileSync(env, 'COMPOSE_PROFILES=tls\nSEPARE_SECRET_KEY=abc', { mode: 0o600 })
  assert.match(drive('INSTALL_DIR="$1"; DRY_RUN=0; record_install_dir "$2"', '/srv/my separe', env), /added SEPARE_INSTALL_DIR in \.env/)
  const added = readFileSync(env, 'utf8')
  assert.ok(added.startsWith('COMPOSE_PROFILES=tls\nSEPARE_SECRET_KEY=abc\n\n# The folder of this install'), added)
  assert.ok(added.endsWith("\nSEPARE_INSTALL_DIR='/srv/my separe'\n"), added)
  assert.equal(statSync(env).mode & 0o777, 0o600)
  // The same folder again: untouched. A moved install: the line is corrected in place.
  assert.equal(drive('INSTALL_DIR="$1"; DRY_RUN=0; record_install_dir "$2"', '/srv/my separe', env).includes('SEPARE_INSTALL_DIR'), false)
  assert.equal(readFileSync(env, 'utf8'), added)
  assert.match(drive('INSTALL_DIR="$1"; DRY_RUN=0; record_install_dir "$2"', '/opt/separe', env), /changed SEPARE_INSTALL_DIR in \.env/)
  assert.equal(readFileSync(env, 'utf8'), added.replace("'/srv/my separe'", "'/opt/separe'"))
  // A folder with a quote cannot be written as a value Compose reads back: left out.
  drive('INSTALL_DIR="$1"; DRY_RUN=0; record_install_dir "$2"', "/srv/it's", env)
  assert.equal(readFileSync(env, 'utf8'), added.replace("'/srv/my separe'", "'/opt/separe'"))

  // A new install writes it into the .env it makes.
  const staging = mkdtempSync(join(tmp, 'folder-new-'))
  drive('INSTALL_DIR="$1"; STAGING="$2"; DRY_RUN=0; EXISTING=0; LOCAL=0; SERVER_IPS="203.0.113.7"; PROFILES=tls; prepare_env', '/opt/separe', staging)
  const written = readFileSync(join(staging, '.env'), 'utf8')
  assert.match(written, /^SEPARE_SERVER_IPS="203\.0\.113\.7"\n\n# The folder of this install on the host[^\n]*\nSEPARE_INSTALL_DIR='\/opt\/separe'\n/m)
})

test('dry run with a domain: the reachability round-trip, the .env without SEPARE_PUBLIC_URL, nothing written', () => {
  const dir = join(tmp, 'fresh')
  const r = installHere('--dry-run', '--skip-dns-check', '--domain', 'cms.example.com', '--email', 'you@example.com', '--source', root, '--dir', dir)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /dry run, nothing is changed/)
  assert.match(r.out, /Checking the server/)
  assert.match(r.out, /DNS: not checked \(--skip-dns-check\)/)
  assert.ok(r.out.includes(`Install Separe v${version} in ${dir} for https://cms.example.com`), r.out)
  assert.match(r.out, /Docker/)
  assert.ok(r.out.includes(`would unpack ${root} into ${dir}.new`))
  for (const line of ['SEPARE_ACME_EMAIL=you@example.com', 'SEPARE_SECRET_KEY=<generated>', 'COMPOSE_PROFILES=tls', '(no SEPARE_PUBLIC_URL: the site address is a setting the Studio can change)'])
    assert.ok(r.out.includes(line), line)
  assert.doesNotMatch(r.out, /SEPARE_PUBLIC_URL=|SEPARE_DOMAIN=|SEPARE_IP_CERTIFICATE=|SEPARE_ACME_CA=|SEPARE_DATABASE_URL|ufw/)
  assert.match(r.out, /would store the site address https:\/\/cms\.example\.com in the database/)
  assert.match(r.out, /docker compose build --pull separe/)
  assert.match(r.out, /docker compose up -d \(profiles: tls\)/)
  assert.ok(r.out.includes('http://127.0.0.1:4400/healthz'))
  assert.ok(r.out.includes('a certificate at https://cms.example.com/healthz'))
  assert.match(r.out, /Dry run: nothing was changed\./)
  assert.equal(existsSync(dir), false)
  assert.equal(existsSync(`${dir}.new`), false)

  // With the DNS check: the token round-trip on port 80 is a step of its own.
  const checked = install('--dry-run', '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.equal(checked.code, 0, checked.out)
  assert.match(checked.out, /Checking that cms\.example\.com reaches this server/)
  assert.match(checked.out, /would serve a one-time token on port 80 and fetch http:\/\/cms\.example\.com\/\.well-known\/separe-check\/<token>/)
})

test('dry run without a domain: IP mode with an IP certificate and the sslip.io fallback', () => {
  const r = dryRun('--ip', '203.0.113.7', '--source', root, '--dir', join(tmp, 'ip'))
  assert.equal(r.code, 0, r.out)
  assert.ok(r.out.includes(`Install Separe v${version} in ${join(tmp, 'ip')} for https://203.0.113.7`), r.out)
  assert.match(r.out, /No domain: the IP address gets a Let's Encrypt IP certificate; add the domain later in the Studio/)
  assert.match(r.out, /SEPARE_SERVER_IPS="<this server's IPv4> \[<IPv6>\]"/)
  assert.match(r.out, /SEPARE_IP_CERTIFICATE=203\.0\.113\.7/)
  assert.match(r.out, /would store the site address https:\/\/203\.0\.113\.7 in the database/)
  assert.match(r.out, /switch to <ip-with-dashes>\.sslip\.io if Let's Encrypt refuses the IP certificate/)
  assert.doesNotMatch(r.out, /reaches this server|SEPARE_ACME_EMAIL/)
  // Without --ip the address is found when it runs (no network in a dry run).
  const found = dryRun('--server', '--source', root, '--dir', join(tmp, 'ip2'))
  assert.equal(found.code, 0, found.out)
  assert.match(found.out, /public IP address: found when it runs \(--ip sets it\)/)
})

// TES-397: the host-TLS overlay is chosen for a new install without a domain on Linux with Docker Engine, when the
// server has a public IPv6 address and its IPv4 address on an interface. The machine is stubbed: `uname`, `ip` and
// `docker` come first in PATH.
function stubbedHost(o: { kernel: string; release?: string; ip6?: string; ip4OnInterface?: boolean; docker?: 'engine' | 'desktop' | 'rootless' | 'none' }) {
  const bin = mkdtempSync(join(tmp, 'bin-'))
  const write = (name: string, body: string) => writeStub(join(bin, name), `#!/bin/sh\n${body}\n`)
  write('uname', `[ "$1" = "-s" ] && { echo ${o.kernel}; exit 0; }; [ "$1" = "-m" ] && { echo x86_64; exit 0; }; [ "$1" = "-r" ] && { echo ${o.release ?? '6.8.0-49-generic'}; exit 0; }; echo ${o.kernel}`)
  write('ip', [
    'case "$*" in',
    `  *-6*) ${o.ip6 ? `echo "    inet6 ${o.ip6}/64 scope global"` : 'true'} ;;`,
    `  *-4*) ${o.ip4OnInterface ? 'echo "    inet 203.0.113.7/24 brd 203.0.113.255 scope global eth0"' : 'echo "    inet 10.0.0.5/24 scope global eth0"'} ;;`,
    'esac',
  ].join('\n'))
  if (o.docker && o.docker !== 'none') {
    write('docker', [
      'case "$*" in',
      '  "version --format {{.Server.Version}}") echo 29.0.1 ;;',
      '  "compose version --short") echo 2.40.0 ;;',
      `  "info --format {{.OperatingSystem}}") echo "${o.docker === 'desktop' ? 'Docker Desktop' : 'Ubuntu 24.04.3 LTS'}" ;;`,
      `  "info --format {{.SecurityOptions}}") echo "${o.docker === 'rootless' ? '[name=seccomp,profile=builtin name=rootless name=cgroupns]' : '[name=apparmor name=seccomp,profile=builtin name=cgroupns]'}" ;;`,
      '  *) true ;;',
      'esac',
    ].join('\n'))
  }
  return bin
}
function installOn(bin: string, ...args: string[]) {
  // Without a docker stub, docker must not be found: keep only the system directories (no Docker Desktop on PATH).
  const path = [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  const r = spawnSync('bash', [script, '--dry-run', '--skip-dns-check', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: path, NO_COLOR: '1' }, timeout: 60_000 })
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout }
}

test('dry run without a domain on Linux with IPv6: Caddy on the host\'s network (docker-compose.host-tls.yml)', () => {
  const linux = stubbedHost({ kernel: 'Linux', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: true, docker: 'engine' })
  const r = installOn(linux, '--ip', '203.0.113.7', '--source', root, '--dir', join(tmp, 'host-tls'))
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /IPv6 2a01:4f8:c17:1234::1 gets its own IP certificate: Caddy on the host's network \(docker-compose\.host-tls\.yml\)/)
  assert.ok(r.out.includes('SEPARE_IP_CERTIFICATE="203.0.113.7, [2a01:4f8:c17:1234::1]"'), r.out)
  assert.ok(r.out.includes('COMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml'), r.out)
  assert.match(r.out, /would allow 80\/tcp, 443\/tcp and 443\/udp in ufw if it is on/)
  const j = installOn(linux, '--json', '--ip', '203.0.113.7', '--source', root, '--dir', join(tmp, 'host-tls-json'))
  assert.equal(JSON.parse(j.stdout).hostTls, true)
  // Docker Engine not installed yet (it will be): the same, checked in a Debian container (the docs' test steps).

  // Never: macOS, Docker Desktop, an IPv4 address behind NAT, no IPv6, a domain.
  const never: [ReturnType<typeof stubbedHost>, string[], RegExp | null][] = [
    [stubbedHost({ kernel: 'Darwin', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: true, docker: 'desktop' }), ['--ip', '203.0.113.7'], /shares the IPv4 certificate \(host networking needs Linux\)/],
    [stubbedHost({ kernel: 'Linux', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: true, docker: 'desktop' }), ['--ip', '203.0.113.7'], /shares the IPv4 certificate \(Docker Desktop/],
    [stubbedHost({ kernel: 'Linux', release: '5.15.167.4-microsoft-standard-WSL2', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: true, docker: 'engine' }), ['--ip', '203.0.113.7'], /shares the IPv4 certificate \(WSL/],
    [stubbedHost({ kernel: 'Linux', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: true, docker: 'rootless' }), ['--ip', '203.0.113.7'], /shares the IPv4 certificate \(rootless Docker/],
    [stubbedHost({ kernel: 'Linux', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: false, docker: 'engine' }), ['--ip', '203.0.113.7'], /shares the IPv4 certificate \(203\.0\.113\.7 is behind NAT, not on an interface of this server\)/],
    [stubbedHost({ kernel: 'Linux', ip4OnInterface: true, docker: 'engine' }), ['--ip', '203.0.113.7'], null],
    [stubbedHost({ kernel: 'Linux', ip6: '2a01:4f8:c17:1234::1', ip4OnInterface: true, docker: 'engine' }), ['--domain', 'cms.example.com'], null],
  ]
  for (const [bin, args, message] of never) {
    const n = installOn(bin, ...args, '--source', root, '--dir', join(tmp, `no-host-tls-${Math.random().toString(36).slice(2)}`))
    assert.equal(n.code, 0, n.out)
    assert.doesNotMatch(n.out, /COMPOSE_FILE=|host-tls\.yml\)|in ufw if it is on/, args.join(' '))
    if (message) assert.match(n.out, message)
    if (args[0] === '--ip') assert.match(n.out, /SEPARE_IP_CERTIFICATE=203\.0\.113\.7\n/)
  }

  // An upgrade keeps .env: with the overlay in COMPOSE_FILE it says so; without it, it points at the guide.
  const up = join(tmp, 'host-tls-upgrade')
  mkdirSync(up, { recursive: true })
  writeFileSync(join(up, '.env'), 'COMPOSE_PROFILES=tls\nSEPARE_IP_CERTIFICATE="203.0.113.7, [2a01:4f8:c17:1234::1]"\nCOMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml\n')
  writeFileSync(join(up, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const u = installOn(linux, '--source', root, '--dir', up)
  assert.equal(u.code, 0, u.out)
  assert.match(u.out, /Caddy on the host's network \(docker-compose\.host-tls\.yml in COMPOSE_FILE\)/)
  // A port that is not a number never reaches Caddy's UPSTREAM (the Caddyfile is text: no directives from .env).
  writeFileSync(join(up, '.env'), 'COMPOSE_PROFILES=tls\nSEPARE_HOST_PORT="4400 {"\nCOMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml\n')
  const badPort = installOn(linux, '--source', root, '--dir', up)
  assert.equal(badPort.code, 1, badPort.out)
  assert.match(badPort.out, /SEPARE_HOST_PORT in .*\.env must be a port number/)
  writeFileSync(join(up, '.env'), 'COMPOSE_PROFILES=tls\nSEPARE_IP_CERTIFICATE=203.0.113.7\n')
  const hint = installOn(linux, '--source', root, '--dir', up)
  assert.match(hint.out, /IPv6 2a01:4f8:c17:1234::1 shares the IPv4 certificate\. To give it its own: .*deployment\.md#ipv6-ip-certificates-host-networking/)
})

test('docker-compose.host-tls.yml merges with docker-compose.yml: Caddy on the host\'s network, no ports, both IP sites, no default_sni', { skip: spawnSync('docker', ['compose', 'version']).status !== 0 && 'docker compose not installed' }, () => {
  const dir = mkdtempSync(join(tmp, 'compose-'))
  for (const f of ['docker-compose.yml', 'docker-compose.host-tls.yml']) writeFileSync(join(dir, f), readFileSync(join(root, f)))
  mkdirSync(join(dir, 'deploy'))
  writeFileSync(join(dir, 'deploy/Caddyfile'), readFileSync(join(root, 'deploy/Caddyfile')))
  writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tls\nCOMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml\nSEPARE_IP_CERTIFICATE="203.0.113.7, [2001:db8::7]"\nSEPARE_HOST_PORT=4500\n')
  const r = spawnSync('docker', ['compose', 'config', '--format', 'json'], { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const caddy = JSON.parse(r.stdout).services.caddy
  assert.equal(caddy.network_mode, 'host')
  assert.equal(caddy.ports, undefined, 'no published ports')
  assert.deepEqual(caddy.cap_add, ['NET_BIND_SERVICE'])
  assert.deepEqual(caddy.cap_drop, ['ALL'])
  assert.equal(caddy.read_only, true)
  assert.deepEqual(caddy.environment, {
    ACME_CA_OPTION: '', ACME_EMAIL_OPTION: '', ADMIN_OPTION: 'admin unix//tmp/caddy-admin.sock', DEFAULT_SNI_OPTION: '',
    TLS_IP_SITES: '203.0.113.7, [2001:db8::7]', UPSTREAM: '127.0.0.1:4500',
  })
  // SEPARE_HOST_PORT ends up in the Caddyfile's text (UPSTREAM): Compose itself refuses one that is not a port, and
  // the install script refuses anything but digits (above).
  writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tls\nCOMPOSE_FILE=docker-compose.yml:docker-compose.host-tls.yml\nSEPARE_HOST_PORT="4400 {"\n')
  const injected = spawnSync('docker', ['compose', 'config', '-q'], { cwd: dir, encoding: 'utf8' })
  assert.notEqual(injected.status, 0)
  assert.match(injected.stderr, /invalid hostPort/)
  // Without the overlay the default stays as it is: published ports, the Compose network, default_sni.
  writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tls\nSEPARE_IP_CERTIFICATE=203.0.113.7\n')
  const base = JSON.parse(spawnSync('docker', ['compose', 'config', '--format', 'json'], { cwd: dir, encoding: 'utf8' }).stdout).services.caddy
  assert.equal(base.network_mode, undefined)
  assert.equal(base.ports.length, 3)
  assert.equal(base.environment.DEFAULT_SNI_OPTION, 'default_sni 203.0.113.7')
  assert.equal(base.environment.UPSTREAM, undefined, 'the Caddyfile default separe:4400 applies')
})

test('--json: the result alone on stdout, progress on stderr; --staging writes SEPARE_ACME_CA', () => {
  const r = spawnSync('bash', [script, '--dry-run', '--skip-dns-check', '--json', '--staging', '--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'json')],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: engineEnv, timeout: 60_000 })
  assert.equal(r.status, 0, r.stderr)
  const j = JSON.parse(r.stdout)
  assert.equal(j.ok, true)
  assert.equal(j.exitCode, 0)
  assert.equal(j.action, 'install')
  assert.equal(j.dryRun, true)
  assert.equal(j.mode, 'domain')
  assert.equal(j.url, 'https://cms.example.com')
  assert.equal(j.studio, 'https://cms.example.com/admin/')
  assert.equal(j.version, version)
  assert.ok(Array.isArray(j.steps) && j.steps.some((s: { step: string }) => s.step === 'Building the image'))
  assert.match(r.stderr, /SEPARE_ACME_CA=https:\/\/acme-staging-v02\.api\.letsencrypt\.org\/directory/)
})

test('dry run with --with storage and --firewall: ufw where it is, firewalld and others only get the rules to add', () => {
  const r = dryRun('--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'storage'), '--with', 'storage', '--firewall')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /COMPOSE_PROFILES=tls,storage/)
  assert.match(r.out, /SEPARE_DATABASE_URL=postgres:\/\/separe:…@postgres:5432\/separe/)
  assert.match(r.out, /SEPARE_S3_URL=s3\+http:\/\/separe:…@s3:9000\/separe\?createBucket=1/)
  assert.match(r.out, /Enabling the firewall/)
  assert.doesNotMatch(r.out, /SEPARE_ACME_EMAIL/)
  const firewall = (tools: Record<string, string>) => {
    const bin = mkdtempSync(join(tmp, 'bin-fw-'))
    for (const [name, body] of Object.entries(tools)) writeStub(join(bin, name), `#!/bin/sh\n${body}\n`)
    return installOn(bin, '--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'fw'), '--firewall')
  }
  const ufw = firewall({ ufw: 'exit 0' })
  assert.match(ufw.out, /would install ufw, allow 22[^\n]*80, 443/)
  const firewalld = firewall({ 'firewall-cmd': '[ "$1" = --state ] && echo running' })
  assert.match(firewalld.out, /firewalld is on: the installer leaves it as it is/)
  assert.match(firewalld.out, /sudo firewall-cmd --permanent --add-service=ssh --add-service=http --add-service=https --add-port=443\/udp && sudo firewall-cmd --reload/)
  assert.doesNotMatch(firewalld.out, /would install ufw/)
  const none = firewall({})
  assert.equal(none.code, 0, none.out)
  assert.match(none.out, /No ufw on this server \(and no apt to install it\): --firewall changes nothing\. Allow only SSH \(22\), 80\/tcp, 443\/tcp and 443\/udp/)
})

test('dry run with --with postgres: Postgres without the S3 server', () => {
  const r = dryRun('--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'postgres-only'), '--with', 'postgres')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /COMPOSE_PROFILES=tls,postgres/)
  assert.match(r.out, /SEPARE_DATABASE_URL=postgres:\/\/separe:…@postgres:5432\/separe/)
  assert.doesNotMatch(r.out, /SEPARE_S3_URL|SEPARE_S3_ROOT_PASSWORD/)
  const both = dryRun('--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'postgres-both'), '--with', 'postgres,storage')
  assert.match(both.out, /COMPOSE_PROFILES=tls,storage/)
  const purge = join(tmp, 'purge-postgres')
  mkdirSync(purge, { recursive: true })
  writeFileSync(join(purge, '.env'), 'COMPOSE_PROFILES=postgres\n')
  assert.match(install('--dry-run', '--purge', '--dir', purge).out, /\(COMPOSE_PROFILES=postgres: postgres\)/)
})

test('--analytics: the Postgres of the content, or another one whose URL never shows (TES-995)', () => {
  const base = ['--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'analytics')]
  const url = 'postgres://separe:s3cretpw@db.example.com/analytics'
  assert.match(dryRun(...base, '--with', 'postgres', '--analytics', 'main').out, /SEPARE_ANALYTICS_DATABASE_URL=main/)
  assert.doesNotMatch(dryRun(...base, '--analytics', 'sqlite').out, /SEPARE_ANALYTICS_DATABASE_URL/)
  const alone = dryRun(...base, '--analytics', 'main')
  assert.equal(alone.code, 2)
  assert.match(alone.out, /add --with postgres/)
  const from = (value: string) => installWith({ ...engineEnv, SEPARE_ANALYTICS_DATABASE_URL: value }, '--dry-run', '--skip-dns-check', ...base, '--analytics', 'postgres')
  const other = from(url)
  assert.equal(other.code, 0, other.out)
  assert.match(other.out, /SEPARE_ANALYTICS_DATABASE_URL=postgres:\/\/…/)
  const local = from(url.replace('db.example.com', 'localhost'))
  assert.equal(local.code, 2)
  for (const r of [other, local]) assert.doesNotMatch(r.out, /s3cretpw/)
  assert.equal(dryRun(...base, '--analytics', 'postgres').code, 2, 'no URL')
})

test('dry run with --version clones that release tag from GitHub (no network in a dry run)', () => {
  const r = dryRun('--domain', 'cms.example.com', '--version', '0.39.0', '--dir', join(tmp, 'pinned'))
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /Install Separe v0\.39\.0/)
  assert.ok(r.out.includes('would clone https://github.com/separecms/separe.git at tag v0.39.0'), r.out)
  const latest = dryRun('--domain', 'cms.example.com', '--dir', join(tmp, 'latest'))
  assert.equal(latest.code, 0, latest.out)
  assert.match(latest.out, /the latest release \(looked up when it runs\)/)
})

test('dry run of an existing install is an upgrade that keeps .env (a 0.41 .env with SEPARE_PUBLIC_URL pins the address)', () => {
  const dir = join(tmp, 'existing')
  mkdirSync(dir, { recursive: true })
  const env = 'SEPARE_PUBLIC_URL=https://old.example.com\nSEPARE_DOMAIN=old.example.com\nCOMPOSE_PROFILES=tls,storage\nSEPARE_HOST_PORT=4500\n'
  writeFileSync(join(dir, '.env'), env)
  writeFileSync(join(dir, 'package.json'), '{\n  "name": "separe",\n  "version": "0.1.0"\n}\n')
  const r = dryRun('--source', root, '--dir', dir, '--domain', 'new.example.com', '--with', 'storage', '--staging')
  assert.equal(r.code, 0, r.out)
  assert.ok(r.out.includes(`Upgrade the Separe in ${dir} from v0.1.0 to v${version} (https://old.example.com)`), r.out)
  assert.match(r.out, /--domain is ignored on an upgrade\. Change the address in the Studio \(Server admin › Site address\)/)
  assert.match(r.out, /SEPARE_PUBLIC_URL in \.env pins the address to https:\/\/old\.example\.com\. Remove it \(and SEPARE_DOMAIN\)/)
  assert.match(r.out, /--staging is ignored/)
  assert.match(r.out, /Keeping \.env/)
  assert.match(r.out, /tag the running image separe:previous/)
  assert.match(r.out, /make a server backup archive of the databases while separe runs \(separe-server backup server create --upgrade\)/) // TES-435
  assert.match(r.out, /archive the data volume to \/var\/backups\/separe\/separe-data-0\.1\.0-/)
  assert.match(r.out, /dump Postgres/)
  assert.ok(r.out.includes('http://127.0.0.1:4500/healthz'))
  assert.doesNotMatch(r.out, /SEPARE_SECRET_KEY=<generated>|would store the site address|reaches this server/)
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), env)

  // A 0.42 .env has no address at all (it is a setting).
  const dir2 = join(tmp, 'existing-042')
  mkdirSync(dir2, { recursive: true })
  writeFileSync(join(dir2, '.env'), 'COMPOSE_PROFILES=tls\nSEPARE_SERVER_IPS="203.0.113.7"\n')
  writeFileSync(join(dir2, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const up = dryRun('--source', root, '--dir', dir2)
  assert.equal(up.code, 0, up.out)
  assert.match(up.out, /\(its current address\)/)
})

test('an existing install is never downgraded, a folder without .env is not taken over, and Caddy must be on', () => {
  const dir = join(tmp, 'newer')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tls\n')
  writeFileSync(join(dir, 'package.json'), '{\n  "version": "99.0.0"\n}\n')
  const r = dryRun('--dir', dir, '--version', '0.39.0')
  assert.equal(r.code, 1)
  assert.match(r.out, /runs v99\.0\.0, which is newer than v0\.39\.0/)

  const other = join(tmp, 'other')
  mkdirSync(other, { recursive: true })
  writeFileSync(join(other, 'notes.txt'), 'mine')
  const o = dryRun('--dir', other, '--domain', 'cms.example.com')
  assert.equal(o.code, 1)
  assert.match(o.out, /exists but has no \.env/)

  const noTls = join(tmp, 'no-tls')
  mkdirSync(noTls, { recursive: true })
  writeFileSync(join(noTls, '.env'), 'SEPARE_PUBLIC_URL=http://localhost:4400\n')
  const n = dryRun('--dir', noTls)
  assert.equal(n.code, 1)
  assert.match(n.out, /has no tls in COMPOSE_PROFILES/)
})

test('--uninstall keeps the data and .env; --purge deletes everything; both need an install', () => {
  const dir = join(tmp, 'remove')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tls\n')
  const u = install('--dry-run', '--uninstall', '--dir', dir)
  assert.equal(u.code, 0, u.out)
  assert.match(u.out, /dry run of --uninstall/)
  assert.match(u.out, /the data and Caddy's certificates \(Docker volumes\), and .*\.env with the secret key/)
  assert.match(u.out, /would docker compose down --remove-orphans in /)
  assert.doesNotMatch(u.out, /--volumes/)
  assert.match(u.out, /would delete .* except \.env/)
  const p = install('--dry-run', '--purge', '--dir', dir)
  assert.equal(p.code, 0, p.out)
  assert.match(p.out, /DELETE its data: the database, media, Caddy's certificates, the backups/)
  assert.match(p.out, /would docker compose down --remove-orphans --volumes/)
  assert.match(p.out, /Docker, the swap file and the firewall stay as they are/)
  assert.ok(existsSync(join(dir, '.env')), 'a dry run deletes nothing')
  const none = install('--dry-run', '--uninstall', '--dir', join(tmp, 'nothing-here'))
  assert.equal(none.code, 1)
  assert.match(none.out, /No Separe install in .* \(no \.env\)/)
})

// --behind-proxy (0.84): a server whose own web server holds ports 80 and 443. Separe runs without Caddy on
// 127.0.0.1:<port>, the installer prints a Caddy and an nginx block and checks the domain through that web server; it
// never changes the web server or the firewall. `ss` is stubbed to say which ports are taken.
function proxyHost(listening: number[], who = 'nginx') {
  const bin = mkdtempSync(join(tmp, 'bin-proxy-'))
  writeFileSync(join(bin, 'listening'), listening.join(' '))
  writeStub(join(bin, 'ss'), [
    '#!/bin/sh',
    '# ss -Hltn[p] "sport = :<port>": one listening line for a taken port',
    'for a in "$@"; do case "$a" in "sport = :"*) port="${a#sport = :}" ;; esac; done',
    'for p in $(cat "${0%/*}/listening"); do',
    `  if [ "$p" = "$port" ]; then echo "LISTEN 0 511 0.0.0.0:$p 0.0.0.0:* users:((\\"${who}\\",pid=1,fd=6))"; fi`,
    'done',
    'exit 0',
  ].join('\n') + '\n')
  // Docker Engine is installed (a dry run on macOS cannot plan its installation: no /etc/os-release).
  writeStub(join(bin, 'docker'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "version --format {{.Server.Version}}") echo 29.0.1 ;;',
    '  "compose version --short") echo 2.40.0 ;;',
    '  *) true ;;',
    'esac',
  ].join('\n') + '\n')
  return bin
}

test('dry run with --behind-proxy: no Caddy, Separe on loopback, the Caddy and nginx blocks, no change to the web server', () => {
  const dir = join(tmp, 'behind')
  const bin = proxyHost([80, 443])
  const r = installOn(bin, '--behind-proxy', '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /ports 80 and 443: nginx \(your web server; the installer leaves it as it is\)/)
  assert.match(r.out, /Separe listens on 127\.0\.0\.1:4400\n/)
  assert.doesNotMatch(r.out, /In use:|Caddy needs ports 80 and 443|Let's Encrypt are checked/)
  assert.ok(r.out.includes(`Install Separe v${version} in ${dir} for https://cms.example.com`), r.out)
  assert.match(r.out, /Behind the web server of this server \(--behind-proxy\): no Caddy of Separe's own; Separe on 127\.0\.0\.1:4400/)
  // .env: the mode, the port, no tls profile, and trusted proxies for Docker's hop from loopback.
  for (const line of ['# separe-install: behind-proxy', 'SEPARE_HOST_PORT=4400', '(no COMPOSE_PROFILES: no Caddy)', 'SEPARE_TRUSTED_PROXIES=private', 'SEPARE_SECRET_KEY=<generated>'])
    assert.ok(r.out.includes(line), line)
  assert.doesNotMatch(r.out, /COMPOSE_PROFILES=tls|SEPARE_IP_CERTIFICATE|SEPARE_ACME|COMPOSE_FILE|ufw|separe-check\/<token>|reaches this server/)
  assert.match(r.out, /would store the site address https:\/\/cms\.example\.com in the database/)
  assert.match(r.out, /docker compose up -d \(profiles: none, no Caddy\)/)
  assert.ok(r.out.includes('http://127.0.0.1:4400/healthz'))
  assert.doesNotMatch(r.out, /a certificate at https:\/\/cms\.example\.com/)
  // The step that connects the web server: both blocks, then the check through the domain.
  assert.match(r.out, /Connecting your web server to Separe/)
  const caddy = ['    cms.example.com {', '    \tencode zstd gzip', '    \t\tmax_size 2GB', '    \treverse_proxy 127.0.0.1:4400 {', '    \t\tflush_interval -1']
  for (const line of caddy) assert.ok(r.out.includes(line), line)
  const nginx = [
    '      listen 443 ssl;', '      server_name cms.example.com;', '      return 301 https://$host$request_uri;',
    '      ssl_certificate     /etc/letsencrypt/live/cms.example.com/fullchain.pem;', '      client_max_body_size 2g;',
    '        proxy_pass http://127.0.0.1:4400;', '        proxy_http_version 1.1;', '        proxy_set_header Host $host;',
    '        proxy_set_header X-Forwarded-For $remote_addr;', '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_set_header X-Forwarded-Host $host;', '        proxy_buffering off;', '        proxy_read_timeout 1h;',
  ]
  for (const line of nginx) assert.ok(r.out.includes(line), line)
  assert.doesNotMatch(r.out, /\tca https:|Strict-Transport-Security/)
  assert.match(r.out, /would check https:\/\/cms\.example\.com\/healthz through your web server\n/) // --skip-dns-check: no round-trip
  assert.match(r.out, /then finishes with HTTPS pending \(exit 0; --require-https: exit 1\)/)
  assert.match(r.out, /The web server, its configuration and the firewall are never changed\./)
  assert.equal(existsSync(dir), false)

  // Without --skip-dns-check, the DNS check before and the token round-trip through the web server after the start.
  const checked = spawnSync('bash', [script, '--dry-run', '--behind-proxy', '--domain', 'cms.example.com', '--source', root, '--dir', dir],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), NO_COLOR: '1' }, timeout: 60_000 })
  assert.equal(checked.status, 0, checked.stderr)
  assert.match(checked.stdout, /DNS: /)
  assert.match(checked.stdout, /would check https:\/\/cms\.example\.com\/healthz through your web server, then a token round-trip through it \(separe-server instance address check\)/)
  assert.doesNotMatch(checked.stdout, /separe-check\/<token>|port 80 and fetch/)

  // --staging puts Let's Encrypt staging into the Caddy block (the web server gets the certificate, not Separe).
  const staging = installOn(bin, '--behind-proxy', '--staging', '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.equal(staging.code, 0, staging.out)
  assert.ok(staging.out.includes('    \ttls {\n    \t\tca https://acme-staging-v02.api.letsencrypt.org/directory\n    \t}\n'), staging.out)
  assert.doesNotMatch(staging.out, /SEPARE_ACME_CA/)

  // --json: the mode, the upstream and both blocks, for an agent to put into the web server.
  const j = installOn(bin, '--json', '--behind-proxy', '--domain', 'cms.example.com', '--with', 'storage', '--source', root, '--dir', dir)
  assert.equal(j.code, 0, j.out)
  const res = JSON.parse(j.stdout)
  assert.equal(res.mode, 'behind-proxy')
  assert.equal(res.behindProxy, true)
  assert.equal(res.upstream, '127.0.0.1:4400')
  assert.equal(res.url, 'https://cms.example.com')
  assert.equal(res.hostTls, false)
  assert.match(res.proxyConfig.caddy, /^cms\.example\.com \{\n\tencode zstd gzip\n/m)
  assert.match(res.proxyConfig.nginx, /proxy_pass http:\/\/127\.0\.0\.1:4400;/)
  assert.match(j.out, /COMPOSE_PROFILES=storage {3}\(no tls: no Caddy\)/)
  // Not behind a proxy: no such fields.
  const plain = JSON.parse(installOn(bin, '--json', '--domain', 'cms.example.com', '--source', root, '--dir', dir).stdout)
  assert.equal(plain.behindProxy, false)
  assert.equal(plain.upstream, null)
  assert.equal(plain.proxyConfig, null)
})

test('--behind-proxy takes 4400 or the next free port, --port must be free, and the default mode points at --behind-proxy', () => {
  const dir = join(tmp, 'behind-ports')
  const busy = installOn(proxyHost([80, 443, 4400, 4401]), '--behind-proxy', '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.equal(busy.code, 0, busy.out)
  assert.match(busy.out, /Separe listens on 127\.0\.0\.1:4402 \(4400 to 4401 are in use\)/)
  assert.match(busy.out, /SEPARE_HOST_PORT=4402/)
  assert.match(busy.out, /reverse_proxy 127\.0\.0\.1:4402 \{/)
  assert.match(busy.out, /proxy_pass http:\/\/127\.0\.0\.1:4402;/)
  const one = installOn(proxyHost([80, 443, 4400]), '--behind-proxy', '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.match(one.out, /Separe listens on 127\.0\.0\.1:4401 \(4400 is in use\)/)
  const given = installOn(proxyHost([80, 443, 4400]), '--behind-proxy', '--domain', 'cms.example.com', '--port', '4500', '--source', root, '--dir', dir)
  assert.match(given.out, /Separe listens on 127\.0\.0\.1:4500 \(--port\)/)
  assert.match(given.out, /SEPARE_HOST_PORT=4500/)
  const taken = installOn(proxyHost([80, 443, 4500]), '--behind-proxy', '--domain', 'cms.example.com', '--port', '4500', '--source', root, '--dir', dir)
  assert.equal(taken.code, 0, taken.out)
  assert.match(taken.out, /stop {2}Port 4500 \(--port\) is in use by nginx\./)
  assert.match(taken.out, /A real run would stop at the checks marked stop/)
  // No web server at all: a warning, the default installer is the better fit.
  const none = installOn(proxyHost([]), '--behind-proxy', '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.match(none.out, /Nothing listens on ports 80 and 443: --behind-proxy expects a web server on this server/)
  // Without --behind-proxy, a taken port 80 or 443 stops the run and names the way out.
  const plain = installOn(proxyHost([80, 443]), '--domain', 'cms.example.com', '--source', root, '--dir', dir)
  assert.match(plain.out, /stop {2}In use: port 80 \(nginx\) port 443 \(nginx\)\./)
  assert.match(plain.out, /install behind it: --behind-proxy --domain <name> \(.*install-script\.md#on-a-server-that-already-runs-a-web-server\)/)
})

test('an install behind a proxy keeps its mode: upgrade, --uninstall and --purge read it from .env', () => {
  const dir = join(tmp, 'behind-upgrade')
  mkdirSync(dir, { recursive: true })
  const env = 'SEPARE_SERVER_IPS="203.0.113.7"\n# separe-install: behind-proxy\nSEPARE_HOST_PORT=4410\nSEPARE_TRUSTED_PROXIES=private\n'
  writeFileSync(join(dir, '.env'), env)
  writeFileSync(join(dir, 'package.json'), '{\n  "version": "0.1.0"\n}\n')
  const bin = proxyHost([80, 443])
  // No mode flags needed: the mode, the port and the missing tls profile come from .env (no "has no tls" refusal).
  const up = installOn(bin, '--json', '--source', root, '--dir', dir, '--behind-proxy', '--port', '4500')
  assert.equal(up.code, 0, up.out)
  assert.ok(up.out.includes(`Upgrade the Separe in ${dir} from v0.1.0 to v${version}`), up.out)
  assert.match(up.out, /Behind the web server of this server \(--behind-proxy, kept from \.env\): Separe on 127\.0\.0\.1:4410, no Caddy/)
  assert.match(up.out, /--port is ignored: \.env exists and is kept \(SEPARE_HOST_PORT=4410\)/)
  assert.match(up.out, /port 4410 on 127\.0\.0\.1 is free \(SEPARE_HOST_PORT in \.env\)/)
  assert.match(up.out, /Keeping \.env/)
  assert.ok(up.out.includes('http://127.0.0.1:4410/healthz'))
  assert.match(up.out, /Connecting your web server to Separe/)
  assert.match(up.out, /would check https:\/\/<the site address>\/healthz through your web server/)
  assert.doesNotMatch(up.out, /has no tls|Add one of these|SEPARE_SECRET_KEY=<generated>|--staging is ignored/)
  const j = JSON.parse(up.stdout)
  assert.equal(j.action, 'upgrade')
  assert.equal(j.mode, 'behind-proxy')
  assert.equal(j.upstream, '127.0.0.1:4410')
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), env)
  const plainUp = installOn(bin, '--source', root, '--dir', dir)
  assert.equal(plainUp.code, 0, plainUp.out)
  assert.match(plainUp.out, /kept from \.env/)

  // An install with its own Caddy stays one: --behind-proxy does not convert it.
  const tls = join(tmp, 'behind-not')
  mkdirSync(tls, { recursive: true })
  writeFileSync(join(tls, '.env'), 'COMPOSE_PROFILES=tls\n')
  writeFileSync(join(tls, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const kept = installOn(bin, '--behind-proxy', '--source', root, '--dir', tls)
  assert.equal(kept.code, 0, kept.out)
  assert.match(kept.out, /--behind-proxy is ignored: this install runs its own Caddy and \.env is kept/)
  assert.doesNotMatch(kept.out, /Connecting your web server/)

  // --uninstall and --purge: no Caddy certificates to keep or delete, and the web server is left as it is.
  const u = install('--dry-run', '--uninstall', '--dir', dir)
  assert.equal(u.code, 0, u.out)
  assert.match(u.out, /- the data \(Docker volumes\), and .*\.env with the secret key and the mode \(--behind-proxy\)/)
  assert.match(u.out, /the web server and its configuration stay as they are/)
  assert.match(u.out, /Its block for Separe \(passing to 127\.0\.0\.1:4410\) answers 502 until you reinstall/)
  assert.doesNotMatch(u.out, /Caddy's certificates/)
  const p = install('--dry-run', '--purge', '--dir', dir)
  assert.equal(p.code, 0, p.out)
  assert.match(p.out, /DELETE its data: the database, media, the backups/)
  assert.match(p.out, /Its block for Separe \(passing to 127\.0\.0\.1:4410\) then answers 502: remove it yourself and reload the web server/)
  assert.match(p.out, /the images of the services this install ran \(COMPOSE_PROFILES=none: none\) that no other container uses/)
  // A Caddy install with storage: its Caddy, Postgres and RustFS images, and nothing of the mail profile.
  const withStorage = join(tmp, 'purge-storage')
  mkdirSync(withStorage, { recursive: true })
  writeFileSync(join(withStorage, '.env'), 'COMPOSE_PROFILES=tls,storage\n')
  const ps = install('--dry-run', '--purge', '--dir', withStorage)
  assert.match(ps.out, /\(COMPOSE_PROFILES=tls,storage: caddy, postgres, rustfs\)/)
  assert.doesNotMatch(ps.out, /mailpit/)
  assert.match(p.out, /Docker, the swap file and the firewall stay as they are/)
  assert.doesNotMatch(p.out, /Caddy's certificates/)
  assert.ok(existsSync(join(dir, '.env')), 'a dry run deletes nothing')
})

test('behind a proxy, --firewall is refused for a new and an existing install, and an ignored --behind-proxy refuses nothing', () => {
  const bin = proxyHost([80, 443])
  const dir = join(tmp, 'behind-firewall')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), '# separe-install: behind-proxy\nSEPARE_HOST_PORT=4400\n')
  writeFileSync(join(dir, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  // An existing install behind a proxy: the mode comes from .env, so --firewall without --behind-proxy is refused too.
  const existing = installOn(bin, '--firewall', '--source', root, '--dir', dir)
  assert.equal(existing.code, 2, existing.out)
  assert.match(existing.out, /--firewall does not go with --behind-proxy: this install runs behind the web server of this server \(\.env\)/)
  assert.doesNotMatch(existing.out, /Enabling the firewall/)
  const fresh = installOn(bin, '--behind-proxy', '--domain', 'cms.example.com', '--firewall', '--source', root, '--dir', join(tmp, 'behind-firewall-new'))
  assert.equal(fresh.code, 2, fresh.out)
  // An install with its own Caddy ignores --behind-proxy, so its --firewall still works and --port is only warned about.
  const tls = join(tmp, 'behind-firewall-tls')
  mkdirSync(tls, { recursive: true })
  writeFileSync(join(tls, '.env'), 'COMPOSE_PROFILES=tls\n')
  writeFileSync(join(tls, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const caddy = installOn(bin, '--behind-proxy', '--port', '4500', '--firewall', '--source', root, '--dir', tls)
  assert.equal(caddy.code, 0, caddy.out)
  assert.match(caddy.out, /--behind-proxy is ignored: this install runs its own Caddy/)
  assert.match(caddy.out, /--port is ignored: it goes with --behind-proxy, and this install runs its own Caddy/)
  assert.match(caddy.out, /Enabling the firewall/)
})

/** One function of the installer, by name, as text (from `name() {` to the next `}` at the start of a line). */
function scriptFunction(name: string): string {
  const text = readFileSync(script, 'utf8')
  const start = text.indexOf(`\n${name}() {`)
  assert.ok(start >= 0, name)
  return text.slice(start + 1, text.indexOf('\n}\n', start) + 3)
}

// A new install is rolled back when the installer exits with an error, and Ctrl-C is one (exit 130). While it waits
// for the web server, Ctrl-C must stop the wait only: Separe is healthy and keeps running.
test('Ctrl-C while waiting for the web server stops the wait, not the installer (no rollback)', async () => {
  const harness = join(tmp, 'proxy-wait.sh')
  writeFileSync(harness, [
    'set -Eeuo pipefail',
    'on_exit() { local rc=$?; trap - EXIT; echo "on_exit rc=$rc"; exit "$rc"; }',
    'trap on_exit EXIT',
    'DIM="" RESET="" PROXY_RETRY=1 HTTPS_CAUSE=""',
    'info() { echo "waiting"; }', // proxy_wait says so after each check, right before it sleeps
    'proxy_check() { HTTPS_CAUSE="proxy_tls"; return 1; }',
    scriptFunction('proxy_wait'),
    'if proxy_wait cms.example.com; then echo "wait=ok"; else echo "wait=stopped"; fi',
    'echo "after the wait"',
  ].join('\n') + '\n')
  const child = spawn('bash', [harness], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', interrupted = false
  child.stdout.on('data', (d) => {
    out += d
    if (out.includes('waiting') && !interrupted) { interrupted = true; child.kill('SIGINT') }
  })
  const code = await new Promise<number | null>((resolve) => child.on('close', (c) => resolve(c)))
  assert.equal(code, 0, out)
  assert.match(out, /wait=stopped\nafter the wait\non_exit rc=0/)
})

test('an explicit skip in the terminal keeps the install, also with --require-https, and says HTTPS is not verified', () => {
  const harness = join(tmp, 'proxy-skip.sh')
  writeFileSync(harness, [
    'set -Eeuo pipefail',
    'DIM="" RESET="" PROXY_RETRY=1 BEHIND_PROXY=1 DRY_RUN=0 EXISTING=0 INTERACTIVE=1 REQUIRE_HTTPS=1 WAIT_MINUTES=0',
    'SITE_URL="https://cms.example.com" HOST_PORT=4400 INSTALL_DIR=/opt/separe SKIP_DNS=0 HTTPS_STATE="" HTTPS_CAUSE="" HTTPS_HINT=""',
    'step() { :; }; step_done() { :; }; info() { :; }; ok() { echo "ok $*"; }; warn() { echo "warn $*"; }',
    'die() { echo "die $1"; exit 1; }',
    'proxy_blocks() { :; }; print_proxy_blocks() { :; }; menu() { :; }',
    'ask() { printf -v "$2" "%s" s; }',
    'proxy_check() { HTTPS_STATE="pending" HTTPS_CAUSE="proxy_tls" HTTPS_HINT="no site yet"; return 1; }',
    scriptFunction('check_proxy'),
    'check_proxy',
    'echo "skipped=$PROXY_SKIPPED state=$HTTPS_STATE"',
  ].join('\n') + '\n')
  const r = spawnSync('bash', [harness], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /warn HTTPS through cms\.example\.com is not verified: you skipped the check \(so --require-https does not apply\)\. Separe keeps running\./)
  assert.doesNotMatch(r.stdout, /^die /m)
  assert.match(r.stdout, /skipped=1 state=pending/)
  // Without a terminal nobody chose: --require-https fails the run.
  const unattended = readFileSync(harness, 'utf8').replace('INTERACTIVE=1', 'INTERACTIVE=0')
  writeFileSync(harness, unattended)
  const u = spawnSync('bash', [harness], { encoding: 'utf8' })
  assert.equal(u.status, 1, u.stdout + u.stderr)
  assert.match(u.stdout, /die cms\.example\.com does not reach Separe through the web server \(proxy_tls\)\./)
})

// Before the launch the repository is private and has no public release: a real run without --source stops before the
// root check, writes nothing and says so. A local server stands in for GitHub (SEPARE_INSTALL_REPO), so no network.
test('without --source, a repository that is not public (yet) stops the run before anything changes', async () => {
  const routes: Record<string, [number, string?]> = {}
  const server: Server = createServer((req, res) => {
    const [status, location] = routes[req.url ?? ''] ?? [404]
    res.writeHead(status, location ? { location } : {}).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const repo = `http://127.0.0.1:${(server.address() as AddressInfo).port}/separecms/separe`
  const run = (...args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn('bash', [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...engineEnv, SEPARE_INSTALL_REPO: repo } })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
  try {
    const dir = join(tmp, 'not-public')
    // The repository answers 404 to anonymous requests (private).
    let r = await run('--json', '--yes', '--server', '--dir', dir)
    assert.equal(r.code, 1, r.stderr)
    assert.match(r.stderr, /Separe is not public yet\. See https:\/\/separe\.dev\n/)
    assert.match(r.stderr, /is not a public repository yet, so there is no release to download\. Nothing was changed on this (server|computer)\..*--source <path>/)
    assert.doesNotMatch(r.stderr, /Run the installer as root|Checking the server/)
    const j = JSON.parse(r.stdout)
    assert.equal(j.ok, false)
    assert.equal(j.exitCode, 1)
    assert.equal(j.error, 'Separe is not public yet. See https://separe.dev')
    assert.match(j.hint, /--source <path>/)
    assert.equal(existsSync(dir), false)

    // Public, but no release yet: /releases/latest redirects to /releases.
    routes['/separecms/separe'] = [200]
    routes['/separecms/separe/releases/latest'] = [302, `${repo}/releases`]
    r = await run('--yes', '--dir', dir)
    assert.equal(r.code, 1, r.stderr)
    assert.match(r.stderr, /Separe is not public yet\. See https:\/\/separe\.dev\n.* has no release yet\./)

    // A pinned version that is not released.
    r = await run('--yes', '--version', '0.39.0', '--dir', dir)
    assert.equal(r.code, 1, r.stderr)
    assert.match(r.stderr, /There is no release v0\.39\.0 at/)

    // A release exists: the check passes and the run goes on to the next check (root).
    routes['/separecms/separe/releases/latest'] = [302, `${repo}/releases/tag/v9.9.9`]
    if (process.getuid?.() !== 0) {
      r = await run('--yes', '--server', '--dir', dir)
      assert.equal(r.code, 1, r.stderr)
      assert.match(r.stderr, /Run the installer as root\./)
      assert.doesNotMatch(r.stderr, /not public/)
    }

    // TES-775: an upgrade's dry run looks the latest release up (read-only), so at the version that runs already it plans
    // what the real run does: no backup and no image tag.
    const existing = join(tmp, 'dry-upgrade')
    mkdirSync(existing, { recursive: true })
    writeFileSync(join(existing, '.env'), 'SEPARE_DOMAIN=cms.example.com\nCOMPOSE_PROFILES=tls\n')
    writeFileSync(join(existing, 'package.json'), '{\n  "name": "separe",\n  "version": "9.9.9"\n}\n')
    r = await run('--dry-run', '--skip-dns-check', '--dir', existing)
    assert.equal(r.code, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /no backup needed/)
    assert.doesNotMatch(r.stdout, /tag the running image|backup archive of the databases/)
    // A newer release: the backup and the image tag are planned.
    routes['/separecms/separe/releases/latest'] = [302, `${repo}/releases/tag/v10.0.0`]
    r = await run('--dry-run', '--skip-dns-check', '--dir', existing)
    assert.equal(r.code, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /backup archive of the databases/)
    assert.match(r.stdout, /tag the running image/)
    assert.doesNotMatch(r.stdout, /could not be looked up/)

    // --source and --dry-run never ask GitHub.
    routes['/separecms/separe'] = [404]
    r = await run('--dry-run', '--skip-dns-check', '--domain', 'cms.example.com', '--dir', join(tmp, 'not-public-dry'))
    assert.equal(r.code, 0, r.stderr)
    assert.doesNotMatch(r.stdout + r.stderr, /not public/)
  } finally {
    server.close()
  }
})

// TES-737: the installer runs on this computer too (--local, detected on macOS, WSL, Docker Desktop and Linux without
// root), and as a server install on any Linux with a working Docker Engine. The machine is faked: `uname`, `id`,
// `sw_vers`, `docker`, `ss` and `node` come first in PATH, and HOME is a temporary folder.
type FakeHost = {
  kernel?: 'Darwin' | 'Linux'
  release?: string
  uid?: number
  docker?: 'desktop' | 'engine' | 'old' | 'down' | 'podman' | 'none'
  memMb?: number
  listening?: number[]
  node?: string
  /** TES-745: `docker compose ps -aq separe` names a container of the install. */
  container?: boolean
}
function fakeHost(o: FakeHost = {}) {
  const bin = mkdtempSync(join(tmp, 'bin-host-'))
  const write = (name: string, body: string) => writeStub(join(bin, name), `#!/bin/sh\n${body}\n`)
  writeFileSync(join(bin, 'listening'), (o.listening ?? []).join(' '))
  const kernel = o.kernel ?? 'Darwin'
  write('uname', `case "$1" in -s) echo ${kernel} ;; -m) echo arm64 ;; -r) echo ${o.release ?? (kernel === 'Darwin' ? '25.6.0' : '6.8.0-49-generic')} ;; *) echo ${kernel} ;; esac`)
  write('id', `[ "$1" = "-u" ] && { echo ${o.uid ?? 501}; exit 0; }; /usr/bin/id "$@"`)
  write('sw_vers', '[ "$1" = "-productVersion" ] && echo 15.6')
  write('ss', [
    'port=""',
    'for a in "$@"; do case "$a" in "sport = :"*) port="${a#sport = :}" ;; esac; done',
    'for p in $(cat "${0%/*}/listening"); do',
    '  if [ "$p" = "$port" ]; then echo "LISTEN 0 511 127.0.0.1:$p 0.0.0.0:* users:((\\"node\\",pid=1,fd=6))"; fi',
    'done',
    'exit 0',
  ].join('\n'))
  if (o.node) write('node', `echo ${o.node}`)
  const docker = o.docker ?? 'desktop'
  if (docker !== 'none') {
    const engine = docker === 'old' ? '27.5.1' : docker === 'down' ? '' : '29.2.1'
    write('docker', [
      'case "$*" in',
      `  "--version") echo "${docker === 'podman' ? 'podman version 5.4.0' : 'Docker version 29.2.1, build a5c7197'}" ;;`,
      `  "version --format {{.Server.Version}}") ${engine ? `echo ${engine}` : 'echo "Cannot connect to the Docker daemon" >&2; exit 1'} ;;`,
      '  "compose version --short") echo 2.40.0 ;;',
      `  "info --format {{.OperatingSystem}}") echo "${docker === 'desktop' ? 'Docker Desktop' : 'Ubuntu 24.04.3 LTS'}" ;;`,
      `  "info --format {{.MemTotal}}") echo ${(o.memMb ?? 7836) * 1024 * 1024} ;;`,
      ...(o.container ? ['  "compose ps -aq separe") echo 0123456789ab ;;'] : []),
      '  *) true ;;',
      'esac',
    ].join('\n'))
  }
  return bin
}
const hostEnv = { SUDO_USER: '', XDG_STATE_HOME: '', COMPOSE_PROJECT_NAME: '', SEPARE_IMAGE: '', NO_COLOR: '1' }
function runOn(bin: string, env: Record<string, string>, ...args: string[]) {
  const path = [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...hostEnv, ...env, PATH: path }, timeout: 60_000 })
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout, stderr: r.stderr }
}
const newHome = () => mkdtempSync(join(tmp, 'home-'))

test('on a Mac with Docker Desktop and no flags: this computer, ~/separe, the next free port; no root, Caddy, swap or firewall', () => {
  const home = newHome()
  const r = runOn(fakeHost({ listening: [4400] }), { HOME: home }, '--dry-run', '--source', root)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /Checking this computer/)
  assert.match(r.out, /ok {4}macOS 15\.6: Separe runs on this computer \(for a server install, run the installer on the server\)/)
  assert.match(r.out, /Docker 29\.2\.1 with Compose 2\.40\.0 \(Docker Desktop\)/)
  assert.match(r.out, /Docker has 7836 MB of memory/)
  assert.match(r.out, /Separe listens on 127\.0\.0\.1:4401 \(4400 is in use\)/)
  assert.match(r.out, /outbound HTTPS: GitHub and the Docker registry are checked when it runs/)
  assert.ok(r.out.includes(`Install Separe v${version} in ${home}/separe on this computer: http://localhost:4401`), r.out)
  for (const line of ['# separe-install: local', 'SEPARE_HOST_PORT=4401', 'SEPARE_INSTALLER=local', `SEPARE_INSTALL_DIR='${home}/separe'`, 'SEPARE_SECRET_KEY=<generated>', '(no COMPOSE_PROFILES: no Caddy)', 'SEPARE_TRUSTED_PROXIES=   (empty: no proxy in front of Separe)'])
    assert.ok(r.out.includes(line), line)
  assert.match(r.out, /\[1\/5\] Getting Separe/)
  assert.match(r.out, /would store the site address http:\/\/localhost:4401 in the database/)
  assert.match(r.out, /docker compose up -d \(profiles: none, no Caddy\)/)
  assert.match(r.out, /wait up to 300s for http:\/\/127\.0\.0\.1:4401\/healthz/)
  assert.doesNotMatch(r.out, /Checking the server|as root|Installing Docker|swap|ufw|firewall|Let's Encrypt|certificate at|SEPARE_SERVER_IPS|COMPOSE_PROFILES=tls|stop {2}/)
  assert.equal(existsSync(join(home, 'separe')), false)
  assert.equal(existsSync(join(home, '.local')), false, 'a dry run writes no log')

  // --json: the mode and the address, for agents.
  const j = runOn(fakeHost(), { HOME: home }, '--dry-run', '--json', '--source', root, '--port', '4471', '--with', 'postgres')
  assert.equal(j.code, 0, j.stderr)
  const res = JSON.parse(j.stdout)
  assert.equal(res.mode, 'local')
  assert.equal(res.url, 'http://localhost:4471')
  assert.equal(res.studio, 'http://localhost:4471/admin/')
  assert.equal(res.dir, join(home, 'separe'))
  assert.equal(res.log, join(home, '.local/state/separe/install.log'))
  assert.equal(res.behindProxy, false)
  assert.equal(res.hostTls, false)
  assert.match(j.stderr, /Separe listens on 127\.0\.0\.1:4471 \(--port\)/)
  assert.match(j.stderr, /SEPARE_DATABASE_URL=postgres:\/\/separe:…@postgres:5432\/separe/)
  // --dir and XDG_STATE_HOME move the folder and the state.
  const moved = runOn(fakeHost(), { HOME: home, XDG_STATE_HOME: join(home, 'state') }, '--dry-run', '--json', '--source', root, '--dir', join(home, 'cms'))
  assert.equal(JSON.parse(moved.stdout).dir, join(home, 'cms'))
  assert.equal(JSON.parse(moved.stdout).log, join(home, 'state/separe/install.log'))
})

test('which machine is this computer: macOS, WSL, Docker Desktop, Linux without root; Linux as root is a server', () => {
  const home = newHome()
  const mode = (o: FakeHost, ...args: string[]) => {
    const r = runOn(fakeHost(o), { HOME: home }, '--dry-run', '--json', '--skip-dns-check', '--source', root, ...args)
    return { ...JSON.parse(r.stdout), out: r.out }
  }
  assert.equal(mode({ kernel: 'Darwin' }).mode, 'local')
  const wsl = mode({ kernel: 'Linux', release: '5.15.167.4-microsoft-standard-WSL2', uid: 0, docker: 'engine' })
  assert.equal(wsl.mode, 'local')
  assert.match(wsl.out, /Windows \(WSL 2\)/)
  assert.equal(mode({ kernel: 'Linux', uid: 0, docker: 'desktop' }).mode, 'local')
  const user = mode({ kernel: 'Linux', uid: 1000, docker: 'engine' })
  assert.equal(user.mode, 'local')
  assert.match(user.out, /not root, and Docker works for this user; for a server install, run the installer on the server with sudo/)
  // Linux without root where Docker does not answer: a server that needs sudo.
  const noDocker = mode({ kernel: 'Linux', uid: 1000, docker: 'down' })
  assert.equal(noDocker.mode, 'ip')
  assert.match(noDocker.out, /stop {2}Run the installer as root\.\n.*On your own computer: add --local/)
  const server = mode({ kernel: 'Linux', uid: 0, docker: 'engine' })
  assert.equal(server.mode, 'ip')
  assert.equal(server.dir, '/opt/separe')
  // The flags decide over the detection.
  assert.equal(mode({ kernel: 'Linux', uid: 0, docker: 'engine' }, '--local').mode, 'local')
  assert.equal(mode({ kernel: 'Darwin' }, '--domain', 'cms.example.com').mode, 'domain')
  const macServer = mode({ kernel: 'Darwin' }, '--server')
  assert.equal(macServer.mode, 'ip')
  assert.match(macServer.out, /stop {2}A server install runs on Linux \(found: macOS 15\.6\)\.\n.*Separe then runs on http:\/\/localhost/)
  // Root through sudo on this computer: refused, the files would belong to root.
  const sudo = runOn(fakeHost({ kernel: 'Linux', uid: 0, docker: 'engine' }), { HOME: home, SUDO_USER: 'sam' }, '--dry-run', '--local', '--source', root)
  assert.match(sudo.out, /stop {2}Run the installer without sudo on this computer\.\n.*Separe then runs as sam/)
})

test('this computer without Docker: how to get it, and the npm path with Node.js 24; Docker that is off, old, small or Podman', () => {
  const home = newHome()
  const dry = (o: FakeHost) => runOn(fakeHost(o), { HOME: home }, '--dry-run', '--source', root)
  const mac = dry({ docker: 'none', node: '24.11.1' })
  assert.equal(mac.code, 0, mac.out)
  assert.match(mac.out, /stop {2}Docker is not installed on this computer\.\n.*Install Docker Desktop \(https:\/\/docs\.docker\.com\/desktop\/setup\/install\/mac-install\/\), OrbStack or Colima/)
  assert.match(mac.out, /Or run Separe without Docker \(Node\.js 24 is installed\): npm create separe my-cms, then cd my-cms && npm start/)
  assert.match(dry({ docker: 'none', node: '22.12.0' }).out, /Or run Separe without Docker: install Node\.js 24 or newer \(https:\/\/nodejs\.org\), then npm create separe my-cms/)
  const wsl = runOn(fakeHost({ kernel: 'Linux', release: '6.6.87.2-microsoft-standard-WSL2', docker: 'none' }), { HOME: home }, '--dry-run', '--local', '--source', root)
  assert.match(wsl.out, /turn on its WSL integration for this distribution/)
  assert.match(dry({ docker: 'down' }).out, /stop {2}Docker is installed but its daemon does not answer\.\n.*Start Docker Desktop \(or OrbStack, or: colima start\)/)
  assert.match(dry({ docker: 'old' }).out, /stop {2}Docker Engine 27\.5\.1 is too old.*\n.*Update Docker \(Docker Desktop, OrbStack, Colima or Docker Engine\)/)
  assert.match(dry({ docker: 'podman' }).out, /stop {2}The docker command here is Podman, not Docker Engine\./)
  assert.match(dry({ memMb: 700 }).out, /stop {2}Docker has only 700 MB of memory\./)
  assert.match(dry({ memMb: 1500 }).out, /Docker has 1500 MB of memory; the image build needs about 2 GB/)
  // A real run without a terminal stops at the first failed check and creates nothing but its log.
  const real = runOn(fakeHost({ docker: 'none' }), { HOME: home }, '--json', '--yes', '--source', root)
  assert.equal(real.code, 1, real.out)
  const res = JSON.parse(real.stdout)
  assert.equal(res.error, 'Docker is not installed on this computer.')
  assert.equal(res.mode, 'local')
  assert.equal(existsSync(join(home, 'separe')), false)
  assert.ok(existsSync(join(home, '.local/state/separe/install.log')))
  assert.equal(existsSync(join(home, '.local/state/separe/install.lock.d')), false, 'the lock is released')
})

test('an install on this computer keeps its mode: upgrade, --uninstall and --purge read it from .env, no root needed', () => {
  const home = newHome()
  const dir = join(home, 'separe')
  mkdirSync(dir, { recursive: true })
  const env = '# separe-install: local\nSEPARE_HOST_PORT=4410\nSEPARE_TRUSTED_PROXIES=\n'
  writeFileSync(join(dir, '.env'), env)
  writeFileSync(join(dir, 'package.json'), '{\n  "version": "0.1.0"\n}\n')
  // Linux as root would be a server, but .env says this computer.
  const bin = fakeHost({ kernel: 'Linux', uid: 0, docker: 'engine' })
  const up = runOn(bin, { HOME: home }, '--dry-run', '--json', '--source', root, '--dir', dir, '--port', '4500')
  assert.equal(up.code, 0, up.out)
  assert.ok(up.out.includes(`Upgrade the Separe in ${dir} from v0.1.0 to v${version}`), up.out)
  assert.match(up.out, /On this computer \(kept from \.env\): Separe on http:\/\/localhost:4410, no Caddy, no HTTPS/)
  assert.match(up.out, /--port is ignored: \.env exists and is kept \(SEPARE_HOST_PORT=4410\)/)
  assert.match(up.out, /port 4410 on 127\.0\.0\.1 is free \(SEPARE_HOST_PORT in \.env\)/)
  assert.ok(up.out.includes(`archive the data volume to ${home}/.local/state/separe/backups/separe-data-0.1.0-`), up.out)
  assert.ok(up.out.includes('http://127.0.0.1:4410/healthz'))
  assert.doesNotMatch(up.out, /Checking the server|has no tls|SEPARE_SECRET_KEY=<generated>|certificate at/)
  const j = JSON.parse(up.stdout)
  assert.equal(j.action, 'upgrade')
  assert.equal(j.mode, 'local')
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), env)
  // Server flags on it are ignored with a warning; --local on a server install too.
  assert.match(runOn(bin, { HOME: home }, '--dry-run', '--source', root, '--dir', dir, '--server').out, /The server options are ignored: .* is an install on this computer \(\.env\)/)
  const serverDir = join(tmp, 'server-install')
  mkdirSync(serverDir, { recursive: true })
  writeFileSync(join(serverDir, '.env'), 'COMPOSE_PROFILES=tls\n')
  writeFileSync(join(serverDir, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const localOnServer = runOn(bin, { HOME: home }, '--dry-run', '--source', root, '--dir', serverDir, '--local')
  assert.match(localOnServer.out, /--local is ignored: .* is a server install \(\.env\)/)
  assert.match(localOnServer.out, /Checking the server/)
  // --uninstall and --purge: found in ~/separe without flags, no root, Docker stays.
  const mac = fakeHost()
  const u = runOn(mac, { HOME: home }, '--dry-run', '--uninstall')
  assert.equal(u.code, 0, u.out)
  assert.ok(u.out.includes(`- the data (Docker volumes), and ${dir}/.env with the secret key and the mode (this computer)`), u.out)
  assert.match(u.out, /Docker stays as it is\./)
  assert.doesNotMatch(u.out, /Caddy's certificates|swap|firewall|as root/)
  const p = runOn(mac, { HOME: home }, '--dry-run', '--purge')
  assert.equal(p.code, 0, p.out)
  assert.ok(p.out.includes('DELETE its data: the database, media, the backups'), p.out)
  assert.ok(p.out.includes(`in ${home}/.local/state/separe/backups and .env`), p.out)
  assert.ok(existsSync(join(dir, '.env')), 'a dry run deletes nothing')
})

test('COMPOSE_PROJECT_NAME and SEPARE_IMAGE name a second install; a new install writes them into .env', () => {
  const home = newHome()
  const r = runOn(fakeHost(), { HOME: home, COMPOSE_PROJECT_NAME: 'separe-two', SEPARE_IMAGE: 'separe-two:local' }, '--dry-run', '--source', root)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /COMPOSE_PROJECT_NAME=separe-two\n.*SEPARE_IMAGE=separe-two:local/)
  // Another project name alone gets its own image name: two installs never share separe:local and separe:previous.
  const own = runOn(fakeHost(), { HOME: home, COMPOSE_PROJECT_NAME: 'tes2' }, '--dry-run', '--source', root)
  assert.match(own.out, /COMPOSE_PROJECT_NAME=tes2\n.*SEPARE_IMAGE=separe-tes2:local/)
  const named = runOn(fakeHost(), { HOME: home, COMPOSE_PROJECT_NAME: 'separe-two' }, '--dry-run', '--source', root)
  assert.match(named.out, /SEPARE_IMAGE=separe-two:local/)
  const bad = runOn(fakeHost(), { HOME: home, COMPOSE_PROJECT_NAME: 'Bad Name' }, '--dry-run', '--source', root)
  assert.equal(bad.code, 2, bad.out)
  assert.match(bad.out, /COMPOSE_PROJECT_NAME must be lowercase letters, digits, dashes and underscores/)
  // An upgrade reads them from .env: the rollback image is <image>:previous.
  const dir = join(home, 'two')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), '# separe-install: local\nSEPARE_HOST_PORT=4412\nCOMPOSE_PROJECT_NAME=separe-two\nSEPARE_IMAGE=separe-two:local\n')
  writeFileSync(join(dir, 'package.json'), '{\n  "version": "0.1.0"\n}\n')
  assert.match(runOn(fakeHost(), { HOME: home }, '--dry-run', '--source', root, '--dir', dir).out, /tag the running image separe-two:previous/)
  assert.match(runOn(fakeHost(), { HOME: home }, '--dry-run', '--purge', '--dir', dir).out, /the images separe-two:local and separe-two:previous/)
})

/** runOn without blocking this process: a test server here answers the installer's requests meanwhile. */
function runOnAsync(bin: string, env: Record<string, string>, ...args: string[]) {
  const path = [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  return new Promise<{ code: number | null; out: string; stdout: string }>((resolve) => {
    const child = spawn('bash', [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...hostEnv, ...env, PATH: path } })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => resolve({ code, out: stdout + stderr, stdout }))
  })
}

// TES-745: after the documented rollback the previous image runs while the folder already holds the new release. The
// version the container runs (its /healthz) decides whether the upgrade backs up, not the folder alone.
test('an upgrade starts from the version the container runs: after a rollback it backs up although the folder is the new release', async () => {
  let answer: string | null = null
  const server: Server = createServer((req, res) => {
    if (req.url === '/healthz' && answer) res.writeHead(200, { 'content-type': 'application/json' }).end(answer)
    else { res.writeHead(503).end(); }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  try {
    const home = newHome()
    const dir = join(home, 'separe')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.env'), `# separe-install: local\nSEPARE_HOST_PORT=${port}\n`)
    writeFileSync(join(dir, 'package.json'), `{\n  "version": "${version}"\n}\n`) // the folder: already this release
    const bin = fakeHost({ container: true })
    const up = () => runOnAsync(bin, { HOME: home }, '--dry-run', '--json', '--source', root, '--dir', dir)

    // The rolled-back container runs 0.1.0: backed up before this release migrates its database.
    answer = '{"ok":true,"mode":"production","database":"sqlite","version":"0.1.0"}'
    let r = await up()
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, new RegExp(`Separe v0\\.1\\.0 runs, and the folder holds v${version.replace(/\./g, '\\.')} \\(a rollback\\): the version that runs decides`))
    assert.ok(r.out.includes(`Upgrade the Separe in ${dir} from v0.1.0 (running; the folder holds v${version}) to v${version}`), r.out)
    assert.match(r.out, /would tag the running image separe:previous/)
    assert.match(r.out, /would make a server backup archive of the databases while separe runs/)
    assert.match(r.out, /would if the running version cannot make that archive: stop separe and archive the data volume to .*separe-data-0\.1\.0-/)
    assert.doesNotMatch(r.out, /no backup needed|would from a version/)
    let j = JSON.parse(r.stdout)
    assert.equal(j.previousVersion, '0.1.0')
    assert.equal(j.backup, null, 'a dry run makes none')

    // It runs this release already: no backup, as before.
    answer = `{"ok":true,"version":"${version}"}`
    r = await up()
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, new RegExp(`ok {4}same version \\(v${version.replace(/\./g, '\\.')} runs\\): no backup needed`))
    assert.doesNotMatch(r.out, /would tag the running image|would make a server backup archive/)
    assert.equal(JSON.parse(r.stdout).previousVersion, version)

    // A container that does not answer: its version is unknown, so the upgrade backs up.
    answer = null
    r = await up()
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, /Separe does not answer on 127\.0\.0\.1:\d+, so the version it runs is unknown: the upgrade backs up first/)
    assert.match(r.out, /\(the folder's; the running version is unknown\)/)
    assert.match(r.out, /would make a server backup archive/)

    // A container that runs a newer release than the target: never downgraded.
    answer = '{"ok":true,"version":"99.0.0"}'
    r = await up()
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /runs v99\.0\.0, which is newer than v/)
    j = JSON.parse(r.stdout)
    assert.equal(j.ok, false)
  } finally {
    server.close()
  }
})

// TES-745: every install on a machine has its own log, result file and backups, keyed by its Compose project name; the
// default project keeps the paths of earlier installs. --purge of one install never touches another one's.
test('every install has its own state: the plan names it, and --purge deletes only its own result file and backups', () => {
  const home = newHome()
  const state = join(home, 'state')
  // A new second install: its own folder under installs/<project>.
  const two = runOn(fakeHost(), { HOME: home, XDG_STATE_HOME: state, COMPOSE_PROJECT_NAME: 'separe-two', SEPARE_IMAGE: 'separe-two:local' }, '--dry-run', '--json', '--source', root, '--dir', join(home, 'separe-two'), '--port', '4410')
  assert.equal(two.code, 0, two.out)
  assert.ok(two.out.includes(`Log, result and backups of this install: ${state}/separe/installs/separe-two/ (install.log, install.json, backups/)`), two.out)
  assert.equal(JSON.parse(two.stdout).log, join(state, 'separe/installs/separe-two/install.log'))
  // The default project keeps the single-install layout of earlier versions of the script.
  const one = runOn(fakeHost(), { HOME: home, XDG_STATE_HOME: state }, '--dry-run', '--json', '--source', root)
  assert.ok(one.out.includes(`Log, result and backups of this install: ${state}/separe/ (install.log`), one.out)
  assert.equal(JSON.parse(one.stdout).log, join(state, 'separe/install.log'))
  // A server: the default names, or the project in the names.
  const server = withLib('LOCAL=0; PROJECT=separe; set_paths; echo "$LOG_FILE $RESULT_FILE $LOCK_FILE $BACKUP_DIR"; PROJECT=two; set_paths; echo "$LOG_FILE $RESULT_FILE $LOCK_FILE $BACKUP_DIR"; state_plan_line')
  assert.match(server, /\/var\/log\/separe-install\.log \/var\/log\/separe-install\.json \/run\/separe-install\.lock \/var\/backups\/separe\n/)
  assert.match(server, /\/var\/log\/separe-install-two\.log \/var\/log\/separe-install-two\.json \/run\/separe-install-two\.lock \/var\/backups\/separe-two\n/)
  assert.match(server, /Log and result of this install: \/var\/log\/separe-install-two\.log and \/var\/log\/separe-install-two\.json; volume backups: \/var\/backups\/separe-two/)

  // Both installs with their state, then a real --purge of the second one (docker is a stub that changes nothing).
  const keep = [join(state, 'separe/install.json'), join(state, 'separe/backups/separe-data-0.1.0-20261208-120000.tar.gz')]
  const gone = [join(state, 'separe/installs/separe-two/install.json'), join(state, 'separe/installs/separe-two/backups/separe-data-0.1.0-20261208-120000.tar.gz')]
  for (const f of [...keep, ...gone]) { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, 'x') }
  const dir = join(home, 'separe-two')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), '# separe-install: local\nSEPARE_HOST_PORT=4410\nCOMPOSE_PROJECT_NAME=separe-two\nSEPARE_IMAGE=separe-two:local\n')
  const plan = runOn(fakeHost(), { HOME: home, XDG_STATE_HOME: state }, '--dry-run', '--purge', '--dir', dir)
  assert.ok(plan.out.includes(`${state}/separe/installs/separe-two/backups and ${state}/separe/installs/separe-two/install.json`), plan.out)
  assert.ok(!plan.out.includes(`${state}/separe/backups`), plan.out)
  // TES-742: flock leaves its lock file (Linux); a purge removes it with the rest, only the log stays.
  const lock = join(state, 'separe/installs/separe-two/install.lock')
  writeFileSync(lock, '')
  const purge = runOn(fakeHost(), { HOME: home, XDG_STATE_HOME: state }, '--purge', '--yes', '--dir', dir)
  assert.equal(purge.code, 0, purge.out)
  for (const f of keep) assert.ok(existsSync(f), `kept: ${f}`)
  for (const f of gone) assert.equal(existsSync(f), false, `deleted: ${f}`)
  assert.equal(existsSync(dir), false)
  assert.ok(existsSync(join(state, 'separe/installs/separe-two/install.log')), 'the log stays')
  assert.equal(existsSync(lock), false, 'no lock file beside the log')
  assert.equal(existsSync(`${lock}.d`), false, 'no lock directory beside the log')
  // --uninstall keeps the images, and says so.
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), '# separe-install: local\nSEPARE_HOST_PORT=4410\nCOMPOSE_PROJECT_NAME=separe-two\nSEPARE_IMAGE=separe-two:local\n')
  assert.match(runOn(fakeHost(), { HOME: home, XDG_STATE_HOME: state }, '--dry-run', '--uninstall', '--dir', dir).out, /- the images separe-two:local and separe-two:previous, so a reinstall needs no new build \(--purge deletes them\)/)
})

test('the end screen of an upgrade names the backup, the way back, the database stamp and doctor; the local texts fit a computer', () => {
  const bin = fakeHost()
  writeStub(join(bin, 'docker'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "compose logs --no-color --no-log-prefix --since "*) echo "[separe] listening on 0.0.0.0:4400"; echo "[separe] The database /data/separe.db: recognized the database of an earlier release (latest migration 042_ai_agent_templates.sql) and stamped it to the baseline of 0.140.0; nothing changed in the data" ;;',
    '  *) true ;;',
    'esac',
  ].join('\n') + '\n')
  const dir = mkdtempSync(join(tmp, 'screen-'))
  const screen = (vars: string) => withLib(`LOCAL=1; MODE=local; DRY_RUN=0; HOST_PORT=1; INSTALL_DIR="$1"; SITE_URL=http://localhost:4400; PREVIOUS_IMAGE=separe:previous; ${vars}; migration_note >/dev/null; summary`, bin, { HOME: '/home/sam' }, dir)
  let out = screen('EXISTING=1; UPGRADING=1; FROM_VERSION=0.139.0; RUNNING_VERSION=0.140.0; UP_SINCE=2026-12-08T12:00:00Z; ARCHIVE_BACKUP=/data/backups/upgrade/separe-20261208-120000-abcdef.tar')
  assert.match(out, /Upgraded: {4}v0\.139\.0 to v0\.140\.0/)
  // TES-395: a reinstall over kept data (no container ran) does not print "v?"
  assert.match(screen('EXISTING=1; UPGRADING=1; FROM_VERSION=; RUNNING_VERSION=0.200.0'), /Installed: {3}v0\.200\.0 over the kept data \(the version before is unknown: no container ran\)/)
  assert.match(out, /Backup: {6}\/data\/backups\/upgrade\/separe-20261208-120000-abcdef\.tar \(a server backup archive in the data volume; Server admin › Backups, "Before upgrade"\)/)
  assert.match(out, /Database: {4}The database \/data\/separe\.db: recognized the database of an earlier release .* stamped it to the baseline of 0\.140\.0; nothing changed in the data/)
  assert.ok(out.includes(`Roll back:   curl -fsSL https://separe.dev/install.sh | bash -s -- --rollback --dir ${dir} (the previous image is separe:previous: `), out)
  assert.match(out, /Roll back: .*install-script\.md#roll-back-an-upgrade\)/)
  assert.ok(out.includes(`Check:       cd ${dir} && docker compose exec separe separe-server doctor`), out)
  out = screen('EXISTING=1; UPGRADING=1; FROM_VERSION=0.139.0; RUNNING_VERSION=0.140.0; VOLUME_BACKUP=/home/sam/.local/state/separe/backups/separe-data-0.139.0-x.tar.gz')
  assert.match(out, /Backup: {6}\/home\/sam\/\.local\/state\/separe\/backups\/separe-data-0\.139\.0-x\.tar\.gz \(the data volume\)/)
  assert.doesNotMatch(out, /Database:/)
  out = screen('EXISTING=1; UPGRADING=0; FROM_VERSION=0.140.0; RUNNING_VERSION=0.140.0')
  assert.match(out, /Version: {5}v0\.140\.0, as before \(rebuilt and restarted; no backup needed\)/)
  assert.doesNotMatch(out, /Backup:|Roll back:/)
  // A new install on this computer: the wizard's questions on a computer (no domain, email or backups).
  out = screen('EXISTING=0; SETUP_TOKEN=tok')
  assert.match(out, /the setup wizard asks for your account, then the site address\n.*\(keep http:\/\/localhost:1 on this computer\)/)
  assert.doesNotMatch(out, /the domain|Upgraded:|small server/)
  // TES-742: a server install that --dir moved prints its folder in Check and in the Upgrade command; /opt/separe needs no flag.
  const server = (installDir: string) => withLib(`LOCAL=0; MODE=domain; DRY_RUN=0; HOST_PORT=1; INSTALL_DIR="$1"; SITE_URL=https://cms.example.com; EXISTING=0; migration_note >/dev/null; summary`, bin, {}, installDir)
  out = server('/srv/separe')
  assert.ok(out.includes('Check:       cd /srv/separe && sudo docker compose exec separe separe-server doctor'), out)
  assert.ok(out.includes('Upgrade:     curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --dir /srv/separe (backs up the data first)'), out)
  assert.doesNotMatch(out, /\/opt\/separe/)
  assert.ok(server('/opt/separe').includes('Upgrade:     curl -fsSL https://separe.dev/install.sh | sudo bash (backs up the data first)'))
  // The build step's text on a computer and on a server.
  assert.match(scriptFunction('build_image'), /This takes a few minutes; later builds reuse Docker's cache\./)
})

/** The installer's functions (all lines but the last, which runs main), with /dev/tty replaced by stdout. */
function scriptLib() {
  const lib = join(tmp, 'install-functions.sh')
  if (!existsSync(lib)) writeFileSync(lib, readFileSync(script, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n').replaceAll('/dev/tty', '/dev/stdout') + '\n')
  return lib
}
/** Runs bash code after sourcing the installer's functions and init_settings, with PATH starting at bin. */
function withLib(code: string, bin?: string, env: Record<string, string> = {}, ...args: string[]) {
  return withLibRun(code, bin, env, ...args).out
}
/** withLib with the exit code. TES-775: the host command goes to HOST_COMMAND_FILE (default: a temporary folder), never to /usr/local/bin. */
function withLibRun(code: string, bin?: string, env: Record<string, string> = {}, ...args: string[]) {
  const path = [...(bin ? [bin] : []), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  const r = spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; shift; init_settings; init_colors; HOST_COMMAND_FILE="$TEST_HOST_COMMAND_FILE"\n${code}`, 'lib', scriptLib(), ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...hostEnv, TEST_HOST_COMMAND_FILE: join(tmp, 'host-bin', 'separe-server'), ...env, PATH: path }, timeout: 30_000 })
  return { code: r.status, out: r.stdout + r.stderr }
}

test('other distributions: a server install with the Docker that is there; Docker is installed on Ubuntu and Debian only', () => {
  const check = (release: string, docker: FakeHost['docker']) => {
    const f = join(tmp, `os-release-${Math.random().toString(36).slice(2)}`)
    writeFileSync(f, release)
    return withLib('DRY_RUN=1; OS_RELEASE="$1"; detect_platform; LOCAL=0; check_os; check_docker; echo "can_install=$CAN_INSTALL_DOCKER need=$NEED_DOCKER failed=$PREFLIGHT_FAILED"',
      fakeHost({ kernel: 'Linux', uid: 0, docker }), {}, f)
  }
  const fedora = 'NAME="Fedora Linux"\nID=fedora\nVERSION_ID=41\nPRETTY_NAME="Fedora Linux 41 (Server Edition)"\n'
  let out = check(fedora, 'engine')
  assert.match(out, /ok {4}Fedora Linux 41 \(Server Edition\) \(the installer uses the Docker installed here; it installs Docker on Ubuntu and Debian only\)/)
  assert.match(out, /ok {4}Docker 29\.2\.1 with Compose 2\.40\.0/)
  assert.match(out, /can_install=0 need=0 failed=0/)
  out = check(fedora, 'none')
  assert.match(out, /stop {2}Docker is not installed, and the installer installs it on Ubuntu and Debian only \(found: Fedora Linux 41 \(Server Edition\)\)\.\n.*https:\/\/docs\.docker\.com\/engine\/install\/fedora\//)
  assert.match(out, /failed=1/)
  assert.match(check('ID=rocky\nVERSION_ID=9.5\nPRETTY_NAME="Rocky Linux 9.5 (Blue Onyx)"\n', 'none'), /https:\/\/docs\.docker\.com\/engine\/install\/centos\//)
  assert.match(check('ID=alpine\nVERSION_ID=3.21.0\nPRETTY_NAME="Alpine Linux v3.21"\n', 'none'), /apk add docker docker-cli-compose/)
  assert.match(check('ID=arch\nPRETTY_NAME="Arch Linux"\n', 'none'), /pacman -S docker docker-compose/)
  assert.match(check('ID="opensuse-leap"\nVERSION_ID="15.6"\nPRETTY_NAME="openSUSE Leap 15.6"\n', 'none'), /zypper install docker docker-compose/)
  // An old Docker (Amazon Linux's own package) is refused with the way to a current one, not Ubuntu's page.
  out = check('ID="amzn"\nVERSION_ID="2023"\nPRETTY_NAME="Amazon Linux 2023.6.20241212"\n', 'old')
  assert.match(out, /stop {2}Docker Engine 27\.5\.1 is too old/)
  assert.match(out, /Remove it and install Docker Engine 28\.0\.0 or newer .*https:\/\/docs\.docker\.com\/engine\/install\//)
  assert.doesNotMatch(out, /install\/ubuntu|install\/amzn/)
  assert.match(check(fedora, 'podman'), /stop {2}The docker command here is Podman, not Docker Engine\./)
  // Ubuntu and Debian: Docker is installed when missing; old releases are refused as before.
  assert.match(check('ID=ubuntu\nVERSION_ID="24.04"\nPRETTY_NAME="Ubuntu 24.04.3 LTS"\n', 'none'), /Docker: not installed yet \(it will be installed\)\ncan_install=1 need=1 failed=0/)
  assert.match(check('ID=debian\nVERSION_ID="11"\nPRETTY_NAME="Debian GNU/Linux 11 (bullseye)"\n', 'engine'), /stop {2}Debian GNU\/Linux 11 \(bullseye\) is too old\./)
  assert.match(check('', 'engine'), /ok {4}Linux without \S+ \(the installer uses the Docker installed here/)
})

test('version_ge compares dotted versions in plain bash (no sort -V)', () => {
  const pairs: Array<[string, string, boolean]> = [
    ['29.0.1', '28.0.0', true], ['28.0.0', '28.0.0', true], ['27.5.1', '28.0.0', false], ['2.40.0', '2.24.0', true],
    ['5.1.0', '2.24.0', true], ['2.9.0', '2.24.0', false], ['22.04', '22.04', true], ['20.04', '22.04', false],
    ['12', '12', true], ['11', '12', false], ['28.0.0-rc.1', '28.0.0', true], ['0.138.0', '0.99.9', true], ['0.42.0', '0.138.0', false],
  ]
  const out = withLib(pairs.map(([a, b]) => `if version_ge ${a} ${b}; then echo "${a} ${b} true"; else echo "${a} ${b} false"; fi`).join('\n'))
  for (const [a, b, want] of pairs) assert.ok(out.includes(`${a} ${b} ${want}`), `${a} >= ${b}: ${out}`)
})

test('a taken port is found without ss or lsof: a connection to 127.0.0.1', async () => {
  const server = createServer(() => {})
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  try {
    // Only bash's own /dev/tcp: run it with an empty PATH (bash, sed and the like by absolute path are not needed).
    const empty = mkdtempSync(join(tmp, 'bin-empty-'))
    const r = spawnSync('/bin/bash', ['-c', `source "$1"; init_settings; echo "taken=[$(port_holder ${port})]"; echo "free=[$(port_holder 1)]"`, 'lib', scriptLib()],
      { encoding: 'utf8', env: { PATH: empty, HOME: tmp }, timeout: 30_000 })
    assert.match(r.stdout, /taken=\[unknown process\]/, r.stdout + r.stderr)
    assert.match(r.stdout, /free=\[\]/)
  } finally {
    server.close()
  }
})

test('the wizard: where it runs (pre-selected from the machine), the port, the storage, the domain', () => {
  // ask, confirm and menu read the terminal; here they take the answers from a list and print the question.
  const drive = (o: FakeHost, answers: string[], code: string, env: Record<string, string> = {}) => withLib([
    `ANSWERS=(${answers.map((a) => `'${a}'`).join(' ')}); N=0`,
    'ask() { local a="${ANSWERS[$N]:-}"; N=$((N + 1)); echo "Q: $1 -> $a"; printf -v "$2" "%s" "${a:-${3:-}}"; }',
    'confirm() { local a="${ANSWERS[$N]:-}"; N=$((N + 1)); echo "Q: $1 -> $a"; [[ "${a:-$2}" =~ ^[Yy] ]]; }',
    'menu() { printf "  %s\\n" "$@"; }',
    code,
  ].join('\n'), fakeHost(o), { HOME: newHome(), ...env })
  const linuxRoot: FakeHost = { kernel: 'Linux', uid: 0, docker: 'engine' }
  const pick = 'detect_platform; LOCAL_REASON="$(local_reason)"; wizard_where; echo "LOCAL=$LOCAL WHERE=$WIZARD_WHERE PROXY=$BEHIND_PROXY"'
  let out = drive(linuxRoot, [''], pick)
  assert.match(out, /1 {2}On this computer: http:\/\/localhost/)
  assert.match(out, /4 {2}On this server, behind the web server it already runs/)
  assert.match(out, /Q: Choose \[1-4\] \(Enter: 3\):/)
  assert.match(out, /LOCAL=0 WHERE=ip PROXY=0/)
  // A web server on ports 80 and 443: "behind the web server" is pre-selected.
  assert.match(drive({ ...linuxRoot, listening: [80, 443] }, [''], pick), /Enter: 4\)[\s\S]*LOCAL=0 WHERE= PROXY=1/)
  // Not root and Docker works: "this computer" is pre-selected. A wrong answer asks again.
  assert.match(drive({ ...linuxRoot, uid: 1000 }, ['7', ''], pick), /Enter: 1\)[\s\S]*Choose 1, 2, 3 or 4\.[\s\S]*LOCAL=1 WHERE= PROXY=0/)
  assert.match(drive(linuxRoot, ['2'], pick), /LOCAL=0 WHERE=domain PROXY=0/)

  // The whole flow through resolve_mode and gather_inputs on Linux as root. 1 = this computer, then the port (80 is
  // refused, 4400 is taken, Enter takes the suggestion) and the storage.
  const flow = 'INTERACTIVE=1; detect_platform; resolve_mode; set_paths; gather_inputs; echo "LOCAL=$LOCAL MODE=$MODE DIR=$INSTALL_DIR PORT=$PORT_ARG PROFILES=$PROFILES LOG=$LOG_FILE"'
  out = drive({ ...linuxRoot, listening: [4400] }, ['1', '80', '4400', '', '3'], flow, { HOME: '/home/tester' })
  assert.match(out, /Q: Port \(Enter: 4401\): -> 80\n {2}Not a port from 1024 to 65535: 80/)
  assert.match(out, /Q: Port \(Enter: 4401\): -> 4400\n {2}Port 4400 is in use by node\./)
  assert.match(out, /Where should the content be stored\?/)
  assert.match(out, /LOCAL=1 MODE=local DIR=\/home\/tester\/separe PORT=4401 PROFILES=storage LOG=\/home\/tester\/\.local\/state\/separe\/install\.log/)
  // 2 = a server with a domain: the domain is required, then the optional email.
  out = drive(linuxRoot, ['2', '', 'cms.example.com', 'you@example.com', ''], flow)
  assert.match(out, /Q: Domain: -> \n {2}Not a domain name: \(empty\)\nQ: Domain: -> cms\.example\.com/)
  assert.match(out, /LOCAL=0 MODE=domain DIR=\/opt\/separe PORT= PROFILES=tls LOG=\/var\/log\/separe-install\.log/)
  // 3 = by IP: no domain question. 4 = behind the web server: the domain, no email.
  out = drive(linuxRoot, ['3', '2'], flow)
  assert.doesNotMatch(out, /Q: Domain/)
  assert.match(out, /MODE=ip .* PROFILES=tls,postgres /)
  out = drive({ ...linuxRoot, listening: [80, 443] }, ['', 'cms.example.com', ''], flow)
  assert.match(out, /MODE=behind-proxy .* PROFILES= /)
  assert.doesNotMatch(out, /Q: Email/)
  // On a Mac there is nothing to choose: this computer, then the port and the storage.
  out = drive({ kernel: 'Darwin' }, ['4480', '1'], flow)
  assert.doesNotMatch(out, /Where should Separe run/)
  assert.match(out, /LOCAL=1 MODE=local .* PORT=4480 PROFILES= /)
  // Flags answer the questions: --port and --with leave nothing to ask.
  assert.doesNotMatch(drive({ kernel: 'Darwin' }, [], `WITH_GIVEN=1; PORT_ARG=4490; ${flow}`), /Q: /)
  // --yes never asks.
  assert.match(withLib('ASSUME_YES=1; detect_interactive; echo "interactive=$INTERACTIVE"'), /interactive=0/)
})

test('ask sets the caller\'s variable whatever its name, and a closed terminal stops instead of looping', () => {
  // The real ask and confirm, reading stdin in place of the terminal.
  const lib = join(tmp, 'install-functions-stdin.sh')
  writeFileSync(lib, readFileSync(script, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n').replaceAll('</dev/tty', '</dev/stdin').replaceAll('>/dev/tty', '>/dev/stderr') + '\n')
  const run = (input: string, code: string) => spawnSync('bash', ['-c', `source "$1"; init_settings; init_colors\n${code}`, 'lib', lib],
    { encoding: 'utf8', input, env: { ...process.env, NO_COLOR: '1' }, timeout: 30_000 })
  // --purge asks into a variable named answer, the wizard's port too.
  let r = run('purge\n', 'f() { local answer=""; ask "Type purge:" answer; echo "got=[$answer]"; }; f')
  assert.match(r.stdout, /got=\[purge\]/, r.stderr)
  r = run('\n', 'f() { local answer=""; ask "Port:" answer 4401; echo "got=[$answer]"; }; f')
  assert.match(r.stdout, /got=\[4401\]/)
  r = run('n\n', 'if confirm "Go?" y; then echo yes; else echo no; fi')
  assert.match(r.stdout, /^no$/m)
  r = run('', 'f() { local answer=""; ask "Port:" answer 4401; echo "got=[$answer]"; }; f')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /No answer: the terminal closed\./)
  assert.doesNotMatch(r.stdout, /got=/)
})

// ------------------------------------------------------------------------------------------------ TES-775: the host command
// A server install gets /usr/local/bin/separe-server: `upgrade` runs the installer of the latest release (checked against
// its SHA-256) with --dir of the install, every other command runs in the container. Here it is written into temporary
// folders (HOST_COMMAND_FILE), and `docker` and `curl` are fakes on PATH: nothing is installed or downloaded.

/** A server install in a temporary folder, its .env (mode 600) and where its host command goes. */
function hostInstall(env = 'COMPOSE_PROFILES=tls\nSEPARE_SERVER_IPS="203.0.113.7"\n') {
  const dir = mkdtempSync(join(tmp, 'host-install-'))
  writeFileSync(join(dir, '.env'), env, { mode: 0o600 })
  const file = join(mkdtempSync(join(tmp, 'host-bin-')), 'separe-server')
  return { dir, env: join(dir, '.env'), file }
}
const writeHostCommand = (dir: string, file: string, bin?: string) =>
  withLibRun('LOCAL=0; DRY_RUN=0; INSTALL_DIR="$1"; install_host_command "$1/.env"', bin, { TEST_HOST_COMMAND_FILE: file }, dir)

test('TES-775: a server install gets the host command and the .env marker; a second run changes nothing', () => {
  const { dir, env, file } = hostInstall()
  const r = writeHostCommand(dir, file)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /ok {4}host command .*separe-server: sudo separe-server upgrade, sudo separe-server doctor/)
  assert.match(r.out, /added SEPARE_HOST_COMMAND in \.env/)
  const body = readFileSync(file, 'utf8')
  assert.equal(statSync(file).mode & 0o777, 0o755)
  assert.ok(body.startsWith('#!/usr/bin/env bash\n'), body)
  assert.match(body, /^# separe-install: host command$/m)
  assert.ok(body.includes(`SEPARE_DIR='${dir}'\n`), body)
  assert.ok(body.includes("INSTALLER_URL='https://separe.dev/install.sh'\n"), body)
  assert.doesNotMatch(body, /SEPARE_INSTALL_REPO/, 'the default repository needs no line')
  const marked = readFileSync(env, 'utf8')
  assert.match(marked, /^COMPOSE_PROFILES=tls\nSEPARE_SERVER_IPS="203\.0\.113\.7"\n\n# The command on the host that upgrades[^\n]*\nSEPARE_HOST_COMMAND=separe-server\n$/)
  assert.equal(statSync(env).mode & 0o777, 0o600, '.env keeps its mode')
  // Every run rewrites the file; the .env line is there once.
  assert.equal(writeHostCommand(dir, file).code, 0)
  assert.equal(readFileSync(env, 'utf8'), marked)
  assert.equal(readFileSync(file, 'utf8'), body)
  // The generated script is clean bash, too.
  if (spawnSync('shellcheck', ['--version']).status === 0) {
    const sc = spawnSync('shellcheck', [file], { encoding: 'utf8' })
    assert.equal(sc.status, 0, sc.stdout)
  }
  // A mirror (SEPARE_INSTALL_REPO) carries over to the upgrades.
  const mirror = hostInstall()
  assert.equal(withLibRun('LOCAL=0; DRY_RUN=0; INSTALL_DIR="$1"; install_host_command "$1/.env"', undefined, { TEST_HOST_COMMAND_FILE: mirror.file, SEPARE_INSTALL_REPO: 'https://git.example.com/me/separe' }, mirror.dir).code, 0)
  assert.match(readFileSync(mirror.file, 'utf8'), /^export SEPARE_INSTALL_REPO='https:\/\/git\.example\.com\/me\/separe'$/m)
  // On this computer: no host command and no marker.
  const local = hostInstall('# separe-install: local\nSEPARE_INSTALLER=local\n')
  const l = withLibRun('LOCAL=1; DRY_RUN=0; INSTALL_DIR="$1"; install_host_command "$1/.env"; echo done', undefined, { TEST_HOST_COMMAND_FILE: local.file }, local.dir)
  assert.equal(l.code, 0, l.out)
  assert.doesNotMatch(l.out, /host command/)
  assert.equal(existsSync(local.file), false)
  assert.equal(readFileSync(local.env, 'utf8'), '# separe-install: local\nSEPARE_INSTALLER=local\n')
})

test('TES-775: the host command never replaces another separe-server (npm\'s), nor one that serves another install', () => {
  // A separe-server that is not the installer's in its place (the npm package installed there): left alone, no marker,
  // and a marker from an earlier run goes.
  const npm = hostInstall('COMPOSE_PROFILES=tls\n\n# The command on the host that upgrades and runs commands for this install (sudo separe-server upgrade); Server admin › Updates shows it. The installer keeps it current.\nSEPARE_HOST_COMMAND=separe-server\nSEPARE_SECRET_KEY=x\n')
  writeFileSync(npm.file, '#!/usr/bin/env node\nconsole.log("npm")\n', { mode: 0o755 })
  let r = writeHostCommand(npm.dir, npm.file)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /No host command separe-server: .*separe-server is another program \(such as the npm package @separecms\/server\), and the installer leaves it as it is\. Upgrade with: curl -fsSL https:\/\/separe\.dev\/install\.sh \| sudo bash -s -- --dir /)
  assert.match(r.out, /removed SEPARE_HOST_COMMAND from \.env/)
  assert.equal(readFileSync(npm.file, 'utf8'), '#!/usr/bin/env node\nconsole.log("npm")\n')
  assert.equal(readFileSync(npm.env, 'utf8'), 'COMPOSE_PROFILES=tls\n\nSEPARE_SECRET_KEY=x\n')
  // One elsewhere on root's PATH (npm with the /usr prefix: /usr/bin) would be shadowed by /usr/local/bin: left alone too.
  const onPath = hostInstall()
  const bin = mkdtempSync(join(tmp, 'bin-npm-'))
  writeFileSync(join(bin, 'separe-server'), '#!/bin/sh\necho npm\n', { mode: 0o755 })
  r = writeHostCommand(onPath.dir, onPath.file, bin)
  assert.ok(r.out.includes(`No host command separe-server: ${join(bin, 'separe-server')} is another program`), r.out)
  assert.equal(existsSync(onPath.file), false)
  assert.doesNotMatch(readFileSync(onPath.env, 'utf8'), /SEPARE_HOST_COMMAND/)
  // The installer's command for another install that still exists: left to that install. For one that is gone: taken over.
  const first = hostInstall()
  assert.equal(writeHostCommand(first.dir, first.file).code, 0)
  const second = hostInstall()
  r = writeHostCommand(second.dir, first.file)
  assert.ok(r.out.includes(`separe-server serves the install in ${first.dir}.`), r.out)
  assert.ok(readFileSync(first.file, 'utf8').includes(`SEPARE_DIR='${first.dir}'`))
  rmSync(first.dir, { recursive: true })
  assert.match(writeHostCommand(second.dir, first.file).out, /ok {4}host command/)
  assert.ok(readFileSync(first.file, 'utf8').includes(`SEPARE_DIR='${second.dir}'`))
  // A folder with a quote cannot be written into the script: no host command.
  assert.match(withLibRun('LOCAL=0; DRY_RUN=1; INSTALL_DIR="/srv/it\'s"; host_command_check; echo "$HOST_COMMAND_STATE: $HOST_COMMAND_WHY"').out, /skip: the install folder has a quote or a line break/)
})

/** A fake `docker` that logs every call (with SEPARE_IMAGE and the folder) to <bin>/docker.log, prints its arguments and exits with $DOCKER_EXIT. */
function loggingDocker() {
  const bin = mkdtempSync(join(tmp, 'bin-docker-'))
  writeStub(join(bin, 'docker'), [
    '#!/bin/bash',
    'log="${0%/*}/docker.log"',
    'printf "%s|%s|" "${SEPARE_IMAGE:-}" "$PWD" >>"$log"; for a in "$@"; do printf "[%s]" "$a" >>"$log"; done; echo >>"$log"',
    'for a in "$@"; do printf "arg=[%s]\\n" "$a"; done',
    'exit "${DOCKER_EXIT:-0}"',
  ].join('\n') + '\n')
  return bin
}

test('TES-775: every other command runs in the container, with its arguments, its exit code and no TTY in a pipe', () => {
  const { dir, file } = hostInstall()
  assert.equal(writeHostCommand(dir, file).code, 0)
  const bin = loggingDocker()
  const path = [bin, '/usr/bin', '/bin'].join(':')
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync('bash', [file, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: path, ...env }, timeout: 30_000 })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }
  let r = run(['instance', 'address', 'set', 'cms.example.com', '--note', 'two words'], { DOCKER_EXIT: '7' })
  assert.equal(r.code, 7, 'the exit code of the command in the container')
  assert.equal(r.out, ['compose', 'exec', '-T', 'separe', 'separe-server', 'instance', 'address', 'set', 'cms.example.com', '--note', 'two words'].map((a) => `arg=[${a}]\n`).join(''))
  assert.ok(readFileSync(join(bin, 'docker.log'), 'utf8').startsWith(`|${dir}|`), 'docker compose runs in the install folder')
  // --help names the host's own upgrade, then the container's help.
  r = run(['--help'])
  assert.equal(r.code, 0)
  assert.match(r.out, /Host command of the Separe install in .*: sudo separe-server upgrade --help shows how to upgrade\./)
  assert.match(r.out, /arg=\[separe-server\]\narg=\[--help\]/)
  // A terminal gets a TTY in the container (no -T): through `script`, where it gives one.
  const pty = process.platform === 'darwin' ? spawnSync('script', ['-q', '/dev/null', 'bash', file, 'doctor'], { encoding: 'utf8', env: { ...process.env, PATH: path }, timeout: 30_000 })
    : spawnSync('script', ['-qec', `bash ${file} doctor`, '/dev/null'], { encoding: 'utf8', env: { ...process.env, PATH: path }, timeout: 30_000 })
  if (pty.status === 0 && pty.stdout.includes('arg=')) assert.match(pty.stdout, /arg=\[exec\]\r?\narg=\[separe\]/, pty.stdout)
  // A .env this user cannot read: the hint to use sudo. A folder that is gone: the hint to install again.
  if (process.getuid?.() !== 0) {
    const locked = hostInstall()
    assert.equal(writeHostCommand(locked.dir, locked.file).code, 0)
    spawnSync('chmod', ['000', locked.env])
    const x = spawnSync('bash', [locked.file, 'doctor'], { encoding: 'utf8', env: { ...process.env, PATH: path } })
    assert.equal(x.status, 1)
    assert.match(x.stderr, /separe-server: .*\/\.env cannot be read: run it with sudo\.\n {2}sudo separe-server doctor/)
  }
  rmSync(dir, { recursive: true })
  r = run(['doctor'])
  assert.equal(r.code, 1)
  assert.match(r.err, /No Separe install in .*\n {2}Install it again with the installer: curl -fsSL https:\/\/separe\.dev\/install\.sh \| sudo bash -s -- --dir /)
})

test('TES-775: upgrade runs the installer of the latest release for this install, only when its SHA-256 matches', () => {
  const { dir, file } = hostInstall()
  assert.equal(writeHostCommand(dir, file).code, 0)
  // A fake curl: install.sh is a stub that prints its arguments; install.sh.sha256 its checksum (or FAKE_SUM).
  const bin = mkdtempSync(join(tmp, 'bin-curl-'))
  const installer = '#!/usr/bin/env bash\necho "installer: $*"\nexit 3\n'
  const sum = createHash('sha256').update(installer).digest('hex')
  writeFileSync(join(bin, 'installer.sh'), installer)
  writeStub(join(bin, 'curl'), [
    '#!/bin/bash',
    'out=""; url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; --retry) shift ;; -*) ;; *) url="$1" ;; esac; shift; done',
    'echo "$url" >>"${0%/*}/curl.log"',
    `case "$url" in *.sha256) echo "\${FAKE_SUM:-${sum}}  install.sh" >"$out" ;; *) cp "\${0%/*}/installer.sh" "$out" ;; esac`,
  ].join('\n') + '\n')
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync('bash', [file, 'upgrade', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), ...env }, timeout: 30_000 })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  let r = run(['--to', 'v1.2.3', '--dry-run', '-y', '--json'])
  assert.equal(r.code, 3, `the installer's exit code: ${r.out}`)
  assert.equal(r.out, `installer: --dir ${dir} --version v1.2.3 --dry-run --yes --json\n`)
  assert.deepEqual(readFileSync(join(bin, 'curl.log'), 'utf8').trim().split('\n'), ['https://separe.dev/install.sh', 'https://separe.dev/install.sh.sha256'])
  assert.equal(run(['--rollback', '--dry-run']).out, `installer: --dir ${dir} --rollback --dry-run\n`)
  assert.equal(run(['--version=v1.2.4', '--dry-run', '--build-timeout', '45']).out, `installer: --dir ${dir} --version v1.2.4 --dry-run --build-timeout 45\n`)
  // A checksum that does not match: the installer does not run.
  r = run(['--dry-run'], { FAKE_SUM: '0'.repeat(64) })
  assert.equal(r.code, 1)
  assert.match(r.out, /separe-server: The installer does not match its published SHA-256 \(got [0-9a-f]{64}, expected 0{64}\)\.\n {2}Run it again in a minute.*Nothing was changed\./)
  assert.doesNotMatch(r.out, /installer:/)
  // Options that do not belong to an upgrade, and missing values: exit 2.
  for (const [args, message] of [[['--domain', 'x.example.com'], /Unknown option for upgrade: --domain/], [['--version'], /--version needs a value\./]] as const) {
    r = run([...args])
    assert.equal(r.code, 2, r.out)
    assert.match(r.out, message)
  }
  assert.match(run(['--help']).out, /sudo separe-server upgrade --rollback \[--dry-run\] \[--yes\] \[--json\]/)
  // A real upgrade needs root (a dry run does not).
  if (process.getuid?.() !== 0) {
    r = run(['--version', 'v1.2.3'])
    assert.equal(r.code, 1)
    assert.match(r.out, /separe-server: Upgrading needs root\.\n {2}sudo separe-server upgrade --version v1\.2\.3/)
  }
})

test('TES-775: the end screen, --uninstall and --purge, and a failed new install use or remove the host command', () => {
  const { dir, file } = hostInstall()
  assert.equal(writeHostCommand(dir, file).code, 0)
  const bin = fakeHost()
  // With the host command: Check, Upgrade and Roll back name it.
  const screen = withLib('LOCAL=0; MODE=domain; DRY_RUN=0; HOST_PORT=1; INSTALL_DIR="$1"; SITE_URL=https://cms.example.com; EXISTING=1; UPGRADING=1; FROM_VERSION=0.139.0; RUNNING_VERSION=0.140.0; ARCHIVE_BACKUP=/data/backups/x.tar; summary', bin, { TEST_HOST_COMMAND_FILE: file }, dir)
  assert.match(screen, /Check: {7}sudo separe-server doctor \(every separe-server command runs in the container this way\)/)
  assert.match(screen, /Upgrade: {5}sudo separe-server upgrade \(backs up the data first\)/)
  assert.match(screen, /Roll back: {3}sudo separe-server upgrade --rollback \(the previous image is separe:previous: /)
  // The dry runs of --uninstall and --purge say they remove it; a real removal takes only the installer's own file for
  // this install.
  for (const action of ['uninstall', 'purge']) {
    const out = withLib(`LOCAL=0; DRY_RUN=1; IS_ROOT=1; ACTION=${action}; INSTALL_DIR="$1"; do_uninstall`, bin, { TEST_HOST_COMMAND_FILE: file }, dir)
    assert.ok(out.includes(`would remove the host command ${file}`), out)
  }
  assert.equal(withLib('LOCAL=0; DRY_RUN=0; INSTALL_DIR="$1"; remove_host_command', bin, { TEST_HOST_COMMAND_FILE: file }, join(tmp, 'another-install')), '')
  assert.ok(existsSync(file), 'another install\'s removal leaves it')
  assert.match(withLib('LOCAL=0; DRY_RUN=0; INSTALL_DIR="$1"; remove_host_command', bin, { TEST_HOST_COMMAND_FILE: file }, dir), /removed the host command/)
  assert.equal(existsSync(file), false)
  writeFileSync(file, '#!/bin/sh\necho npm\n', { mode: 0o755 })
  withLib('LOCAL=0; DRY_RUN=0; INSTALL_DIR="$1"; remove_host_command', bin, { TEST_HOST_COMMAND_FILE: file }, dir)
  assert.ok(existsSync(file), 'never someone else\'s')
  // A new install that fails removes the host command it wrote.
  const fresh = hostInstall()
  const out = withLib('LOCAL=0; DRY_RUN=0; LOG_FILE=/dev/null; ACTION=install; EXISTING=0; CHANGED=1; INSTALL_DIR="$1"; install_host_command "$1/.env" >/dev/null; [[ -f "$HOST_COMMAND_FILE" ]] && echo written; rollback 2>&1; [[ -e "$HOST_COMMAND_FILE" ]] || echo gone',
    loggingDocker(), { TEST_HOST_COMMAND_FILE: fresh.file }, fresh.dir)
  assert.match(out, /written[\s\S]*Rolling back the new install[\s\S]*gone/)
})

test('TES-775: the dry run of a server install or upgrade names the host command', () => {
  // This machine's own /usr/local/bin/separe-server decides which of the two lines a dry run shows.
  const hostLine = /would write the host command \/usr\/local\/bin\/separe-server \(mode 755\): sudo separe-server upgrade runs this installer for .*, and every other command runs in the container|No host command separe-server: /
  const fresh = dryRun('--domain', 'cms.example.com', '--source', root, '--dir', join(tmp, 'host-fresh'))
  assert.equal(fresh.code, 0, fresh.out)
  assert.match(fresh.out, hostLine)
  if (!existsSync('/usr/local/bin/separe-server')) assert.match(fresh.out, /would add SEPARE_HOST_COMMAND=separe-server in \.env \(Server admin › Updates shows sudo separe-server upgrade\)/)
  const { dir } = hostInstall()
  writeFileSync(join(dir, 'package.json'), `{\n  "version": "${version}"\n}\n`)
  const up = dryRun('--source', root, '--dir', dir)
  assert.equal(up.code, 0, up.out)
  assert.match(up.out, hostLine)
  // On this computer: none.
  assert.doesNotMatch(runOn(fakeHost(), { HOME: newHome() }, '--dry-run', '--source', root).out, /host command|SEPARE_HOST_COMMAND/)
})

// --rollback undoes the last upgrade with the backup its result names and <image>:previous. On this computer (the result
// file is in a temporary XDG_STATE_HOME), with a fake docker and a fake curl for /healthz.
function rollbackHost(result: Record<string, unknown> | null, env = '# separe-install: local\nSEPARE_HOST_PORT=4410\n') {
  const home = newHome()
  const state = mkdtempSync(join(tmp, 'state-'))
  const dir = join(home, 'separe')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.env'), env)
  writeFileSync(join(dir, 'package.json'), '{\n  "version": "0.140.0"\n}\n')
  mkdirSync(join(state, 'separe'), { recursive: true })
  if (result) writeFileSync(join(state, 'separe', 'install.json'), JSON.stringify(result) + '\n')
  const bin = fakeHost()
  // docker logs every call; `compose up` marks that the previous image runs, and curl's /healthz then answers its version.
  const log = join(bin, 'docker.log')
  writeStub(join(bin, 'docker'), [
    '#!/bin/bash',
    'log="${0%/*}/docker.log"; printf "%s|" "${SEPARE_IMAGE:-}" >>"$log"; printf "[%s]" "$@" >>"$log"; echo >>"$log"',
    'case "$*" in',
    '  "version --format {{.Server.Version}}") echo 29.2.1 ;;',
    '  "compose version --short") echo 2.40.0 ;;',
    '  "compose ps -aq separe") echo 0123456789ab ;;',
    '  "compose up -d --no-build separe") touch "${0%/*}/up" ;;',
    '  *) true ;;',
    'esac',
  ].join('\n') + '\n')
  writeStub(join(bin, 'curl'), `#!/bin/sh\nif [ -e "\${0%/*}/up" ]; then echo '{"ok":true,"version":"0.139.0"}'; else echo '{"ok":true,"version":"0.140.0"}'; fi\n`)
  const run = (...args: string[]) => runOn(bin, { HOME: home, XDG_STATE_HOME: state }, '--rollback', ...args)
  return { run, log: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') }
}
const upgradeResult = { ok: true, exitCode: 0, action: 'upgrade', dryRun: false, version: '0.140.0', previousVersion: '0.139.0', backup: '/data/backups/server/separe-20261210-120000-abc.tar', mode: 'local' }

test('TES-775: --rollback restores the backup of the last upgrade with the previous image, and only once', () => {
  const h = rollbackHost(upgradeResult)
  const dry = h.run('--dry-run')
  assert.equal(dry.code, 0, dry.out)
  assert.match(dry.out, /dry run of --rollback, nothing is changed/)
  assert.match(dry.out, /ok {4}the previous image separe:previous is there/)
  assert.match(dry.out, /Roll the Separe in .* back from v0\.140\.0 to v0\.139\.0:/)
  assert.match(dry.out, /would SEPARE_IMAGE=separe:previous docker compose run --rm --no-deps separe backup server restore \/data\/backups\/server\/separe-20261210-120000-abc\.tar --yes/)
  assert.match(dry.out, /would SEPARE_IMAGE=separe:previous docker compose up -d --no-build separe, and wait up to 300s for http:\/\/127\.0\.0\.1:4410\/healthz/)
  assert.match(dry.out, /Dry run: nothing was changed\./)
  assert.doesNotMatch(h.log(), /\[compose\]\[(stop|run|up)\]/, 'a dry run changes nothing')
  // Without a terminal it needs --yes.
  const noYes = h.run()
  assert.equal(noYes.code, 2, noYes.out)
  assert.match(noYes.out, /--rollback without a terminal needs --yes\./)
  // The rollback: stop, restore with the previous image, start it, check /healthz.
  const r = h.run('--yes', '--json')
  assert.equal(r.code, 0, r.out)
  assert.deepEqual(h.log().split('\n').filter((l) => /\[compose\]\[(stop|run|up)\]/.test(l)), [
    '|[compose][stop][separe]',
    'separe:previous|[compose][run][--rm][--no-deps][-T][separe][backup][server][restore][/data/backups/server/separe-20261210-120000-abc.tar][--yes]',
    'separe:previous|[compose][up][-d][--no-build][separe]',
  ])
  assert.match(r.stderr, /Rolled back: v0\.140\.0 to v0\.139\.0, with the data of \/data\/backups\/server\/separe-20261210-120000-abc\.tar/)
  assert.match(r.stderr, /Go forward: {2}curl -fsSL https:\/\/separe\.dev\/install\.sh \| bash \(it backs up the rolled-back data first\)/)
  const j = JSON.parse(r.stdout)
  assert.deepEqual([j.ok, j.action, j.version, j.previousVersion, j.backup], [true, 'rollback', '0.139.0', '0.140.0', '/data/backups/server/separe-20261210-120000-abc.tar'])
  // Once: the next --rollback says so and changes nothing.
  const again = h.run('--yes')
  assert.equal(again.code, 1)
  assert.match(again.out, /The last run of the installer rolled back already \(to v0\.139\.0\)\./)
})

test('TES-775: --rollback refuses without an upgrade, without a backup, and for a volume archive with Postgres; a failed rollback can be tried again', () => {
  let r = rollbackHost(null).run('--dry-run')
  assert.equal(r.code, 1)
  assert.match(r.out, /Nothing to roll back: .*install\.json names no upgrade\./)
  r = rollbackHost({ ...upgradeResult, action: 'install' }).run('--dry-run')
  assert.match(r.out, /Nothing to roll back: the last run of the installer was not an upgrade but install\./)
  r = rollbackHost({ ...upgradeResult, backup: null }).run('--dry-run')
  assert.match(r.out, /Nothing to roll back: the last upgrade made no backup/)
  r = rollbackHost({ ...upgradeResult, backup: '/home/sam/.local/state/separe/backups/separe-data-0.139.0-x.tar.gz' }, '# separe-install: local\nCOMPOSE_PROFILES=postgres\n').run('--dry-run')
  assert.equal(r.code, 1)
  assert.match(r.out, /--rollback restores only server backup archives with Postgres/)
  // A volume archive that is gone: the dry run reports the stop.
  r = rollbackHost({ ...upgradeResult, backup: '/nowhere/separe-data-0.139.0-x.tar.gz' }).run('--dry-run')
  assert.match(r.out, /stop {2}The volume archive \/nowhere\/separe-data-0\.139\.0-x\.tar\.gz is gone\./)
  // A rollback that failed: its result keeps the backup and the version, so the same command tries again.
  r = rollbackHost({ ok: false, exitCode: 1, action: 'rollback', version: '0.139.0', previousVersion: '0.140.0', backup: '/data/backups/server/a.tar' }).run('--dry-run')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /back from v0\.140\.0 to v0\.139\.0/)
})

test('TES-775 (step 2): --with updater writes the secret and the profile once, needs the host command, and is ignored on a computer', () => {
  const { dir, env, file } = hostInstall()
  const run = (code: string, f = file, d = dir) => withLibRun(`LOCAL=0; DRY_RUN=0; INSTALL_DIR="$1"; ${code}`, undefined, { TEST_HOST_COMMAND_FILE: f }, d)
  // Without --with updater and without the profile: nothing.
  let r = run('install_host_command "$1/.env"; setup_updater "$1/.env"')
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(readFileSync(env, 'utf8'), /UPDATER/)
  r = run('install_host_command "$1/.env"; WITH_UPDATER=1; setup_updater "$1/.env"')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /changed COMPOSE_PROFILES in \.env/)
  assert.match(r.out, /added SEPARE_UPDATER_SECRET in \.env/)
  assert.doesNotMatch(r.out, /SEPARE_UPDATER_SECRET=[0-9a-f]/, 'the secret is never printed')
  const written = readFileSync(env, 'utf8')
  assert.match(written, /^COMPOSE_PROFILES=tls,updater$/m)
  assert.match(written, /^SEPARE_UPDATER_SECRET=[0-9a-f]{64}$/m)
  assert.equal(statSync(env).mode & 0o777, 0o600)
  // An upgrade keeps it (the profile in .env), without --with: no change, the same secret.
  r = run('install_host_command "$1/.env"; setup_updater "$1/.env"')
  assert.equal(r.code, 0, r.out)
  assert.equal(readFileSync(env, 'utf8'), written)
  // The dry run says what it would do, without a secret.
  const fresh = hostInstall()
  r = withLibRun('LOCAL=0; DRY_RUN=1; INSTALL_DIR="$1"; host_command_check; WITH_UPDATER=1; setup_updater "$1/.env"', undefined, { TEST_HOST_COMMAND_FILE: fresh.file }, fresh.dir)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /would change COMPOSE_PROFILES=tls,updater in \.env/)
  assert.match(r.out, /would add SEPARE_UPDATER_SECRET=<generated>/)
  assert.doesNotMatch(readFileSync(fresh.env, 'utf8'), /updater/)
  // Without the host command (another separe-server in its place): no updater, and why.
  const other = hostInstall()
  writeFileSync(other.file, '#!/bin/sh\necho npm separe-server\n', { mode: 0o755 })
  r = run('install_host_command "$1/.env"; WITH_UPDATER=1; setup_updater "$1/.env"', other.file, other.dir)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /No updater: it runs the host command separe-server, and this install has none/)
  assert.doesNotMatch(readFileSync(other.env, 'utf8'), /updater/i)
  // On this computer: ignored with a warning.
  const local = hostInstall('# separe-install: local\nSEPARE_INSTALLER=local\n')
  r = withLibRun('LOCAL=1; DRY_RUN=0; INSTALL_DIR="$1"; WITH_UPDATER=1; setup_updater "$1/.env"', undefined, { TEST_HOST_COMMAND_FILE: local.file }, local.dir)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /--with updater is ignored: the updater is for server installs/)
  // --with updater is accepted with the others; an unknown one names the three.
  const bad = install('--with', 'cache', '--dry-run')
  assert.equal(bad.code, 2)
  assert.match(bad.out, /supported: storage, postgres, updater/)
})

test('TES-775 (step 2): the host command passes --with on, and runs only the installer whose SHA-256 the updater pinned', () => {
  const { dir, file } = hostInstall()
  assert.equal(writeHostCommand(dir, file).code, 0)
  const bin = mkdtempSync(join(tmp, 'bin-curl-'))
  const installer = '#!/usr/bin/env bash\necho "installer: $*"\n'
  const sum = createHash('sha256').update(installer).digest('hex')
  writeFileSync(join(bin, 'installer.sh'), installer)
  writeStub(join(bin, 'curl'), [
    '#!/bin/bash',
    'out=""; url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; --retry) shift ;; -*) ;; *) url="$1" ;; esac; shift; done',
    `case "$url" in *.sha256) echo "${sum}  install.sh" >"$out" ;; *) cp "\${0%/*}/installer.sh" "$out" ;; esac`,
  ].join('\n') + '\n')
  const run = (args: string[]) => {
    const r = spawnSync('bash', [file, 'upgrade', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':') }, timeout: 30_000 })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  assert.equal(run(['--with', 'updater', '--dry-run']).out, `installer: --dir ${dir} --with updater --dry-run\n`)
  assert.equal(run(['--installer-sha256', sum, '--version', 'v1.2.3', '--dry-run']).out, `installer: --dir ${dir} --version v1.2.3 --dry-run\n`)
  const other = run(['--installer-sha256', 'f'.repeat(64), '--dry-run'])
  assert.equal(other.code, 1)
  assert.match(other.out, /The installer is not the one the updater checked/)
  assert.doesNotMatch(other.out, /installer: /)
  assert.equal(run(['--installer-sha256', 'not-a-sum', '--dry-run']).code, 2)
})
