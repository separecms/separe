#!/usr/bin/env node
// Docker gate (scripts/gates.sh). Fails when
//  - the Studio imports a server module through a Vite alias that the Dockerfile's studio stage does not COPY, or the
//    pack stage misses an input of scripts/pack.mjs (the image runs the @separecms/server package it builds). The Docker
//    build only sees the copied paths, so a missing COPY breaks the image but not local builds;
//  - the image, .dockerignore, docker-compose.yml, docker-compose.host-tls.yml (TES-397) or deploy/Caddyfile lose a
//    security invariant: a pinned base image,
//    a non-root server (SEPARE_RUN_AS, Compose's user), a build context without secrets, loopback-only ports, pinned
//    third-party images, no capabilities, no-new-privileges, the proxy directives Separe relies on;
//  - TES-529: the Dockerfile stops building on every builder (BuildKit, the legacy builder, kaniko: no `RUN --mount`,
//    no `# syntax=` frontend), declares a VOLUME (Railway refuses it), or fixes SEPARE_PORT (a platform's PORT must work);
//  - an environment variable named in docker-compose.yml, deploy/Caddyfile, .env.example or the Dockerfile is missing
//    from docs/reference/configuration.md.
// Verified end to end (local Caddy CA and Let's Encrypt): docs/self-hosting/deployment.md#verified-deployment.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { INPUTS } from './pack.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')
const problems = []
const fail = (msg) => problems.push(msg)

// ------------------------------------------------------------------------------------------------ Dockerfile stages
const vite = read('admin/vite.config.ts')
const docker = read('Dockerfile')
const studio = docker.slice(docker.indexOf('AS studio'), docker.indexOf('FROM', docker.indexOf('AS studio') + 1))
const copied = [...studio.matchAll(/^COPY\s+(\S+)\s+\/app\/(\S+)/gm)].map((m) => m[1].replace(/\/$/, ''))
// Both the Vite aliases (the build) and the tsconfig paths (the typecheck that runs first, e.g. a `.d.ts` next to a `.js`).
const tsPaths = read('admin/tsconfig.app.json').match(/"paths"\s*:\s*\{[^}]*\}/)?.[0] ?? ''
// And relative imports that leave admin/ (`'../../../../src/query/filter-ops.ts'`, kept relative so test/ can import
// the file under Node): 0.54 and 0.55 shipped one without a COPY, and the image build failed.
const adminFiles = (dir) => readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? adminFiles(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [])
const escaping = adminFiles('admin/src').flatMap((f) => [...read(f).matchAll(/\bfrom\s+'(\.{1,2}\/[^']+)'|\bimport\(\s*'(\.{1,2}\/[^']+)'/g)]
  .map((m) => relative(ROOT, resolve(ROOT, dirname(f), m[1] ?? m[2]))).filter((t) => !t.startsWith('admin/')))
const targets = [...new Set([
  ...[...vite.matchAll(/path\.resolve\(import\.meta\.dirname,\s*'(\.\.\/[^']+)'\)/g)].map((m) => m[1]),
  ...[...tsPaths.matchAll(/"(\.\.\/[^"*]+)"/g)].map((m) => m[1]),
].map((t) => relative(ROOT, resolve(ROOT, 'admin', t))).concat(escaping))]
// 2026-12-01: and what those files import themselves, type imports included: the Studio's `tsc -b` in the image needs
// every file a shared module names (src/schema/byline.ts imported types from ./types.ts, and the image build failed
// while this check passed).
const isFile = (t) => { try { return !readdirSync(resolve(ROOT, dirname(t)), { withFileTypes: true }).find((e) => e.name === t.split('/').pop())?.isDirectory() } catch { return false } }
const closure = new Set()
const follow = (t) => {
  if (closure.has(t) || !/\.(ts|tsx|js|mjs)$/.test(t) || !isFile(t)) return
  closure.add(t)
  let text = ''
  try { text = read(t) } catch { return }
  for (const m of text.matchAll(/\bfrom\s+'(\.{1,2}\/[^']+)'|\bimport\(\s*'(\.{1,2}\/[^']+)'/g)) follow(relative(ROOT, resolve(ROOT, dirname(t), m[1] ?? m[2])))
}
for (const t of targets) follow(t)
const missing = [...new Set([...targets, ...closure])].filter((t) => !t.startsWith('admin/') && !copied.some((c) => t === c || t.startsWith(c + '/')))
if (missing.length) fail(`Dockerfile studio stage is missing COPY lines for Studio aliases and imports:\n${missing.map((m) => `  COPY ${m} /app/${m}`).join('\n')}`)

// AA (0.21): the image runs the @separecms/server package. The pack stage copies every input of scripts/pack.mjs and
// packs; the deps stage installs the tarballs; the runtime stage holds only the installed node_modules.
const stage = (name) => { const i = docker.indexOf(`AS ${name}`); return i < 0 ? '' : docker.slice(i, docker.indexOf('\nFROM', i) < 0 ? undefined : docker.indexOf('\nFROM', i)) }
const pack = stage('pack'), deps = stage('deps'), runtime = docker.slice(docker.indexOf('AS runtime'))
if (!pack) fail('Dockerfile: a "pack" stage builds the packages with scripts/pack.mjs')
const packCopies = [...pack.matchAll(/^COPY\s+(?!--from)(.+)$/gm)].flatMap((m) => m[1].trim().split(/\s+/).slice(0, -1)).map((p) => p.replace(/\/$/, ''))
const missingInputs = INPUTS.filter((p) => !packCopies.includes(p))
if (missingInputs.length) fail(`Dockerfile pack stage must COPY every input of scripts/pack.mjs (INPUTS). Missing: ${missingInputs.join(', ')}`)
if (!/COPY --from=studio \/app\/admin\/dist \.\/admin\/dist/.test(pack)) fail('Dockerfile pack stage: COPY --from=studio /app/admin/dist ./admin/dist (the Studio goes into @separecms/server)')
if (!/^RUN node scripts\/pack\.mjs --out \/pack$/m.test(pack)) fail('Dockerfile pack stage: RUN node scripts/pack.mjs --out /pack')
if (!/npm install --omit=dev[^\n]*\/pack\/separe-\[0-9\]\*\.tgz \/pack\/separe-server-\*\.tgz/.test(deps)) fail('Dockerfile deps stage: npm install --omit=dev the separe and @separecms/server tarballs from /pack')
const runtimeCopies = [...runtime.matchAll(/^COPY\s+(.+)$/gm)].map((m) => m[1].trim())
// TES-442: plus the rclone binary from the rclone stage (a pinned release, checked against its SHA-256).
const RCLONE_COPY = '--from=rclone /rclone/rclone /usr/local/bin/rclone'
const CA_COPY = '--from=rclone /rclone/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt'
for (const c of runtimeCopies) if (!c.startsWith('--from=deps ') && c !== RCLONE_COPY && c !== CA_COPY) fail(`Dockerfile runtime stage copies "${c}": it must hold only what the deps stage installed (the packages) and the rclone binary, never repository files`)
const rcloneStage = stage('rclone')
if (!rcloneStage || !/^ARG PINNED_RCLONE_VERSION=\d+\.\d+\.\d+$/m.test(rcloneStage) || !/sha256sum -c/.test(rcloneStage) || !/^ARG PINNED_RCLONE_SHA256_AMD64=[0-9a-f]{64}$/m.test(rcloneStage) || !/^ARG PINNED_RCLONE_SHA256_ARM64=[0-9a-f]{64}$/m.test(rcloneStage)) {
  fail('Dockerfile: an "rclone" stage installs a pinned rclone (ARG PINNED_RCLONE_VERSION=x.y.z) and checks it with sha256sum -c against ARG PINNED_RCLONE_SHA256_AMD64 and PINNED_RCLONE_SHA256_ARM64')
}
if (!runtimeCopies.includes(CA_COPY)) fail(`Dockerfile runtime stage: COPY ${CA_COPY} (rclone verifies TLS certificates with it)`)
if (!runtimeCopies.includes(RCLONE_COPY)) fail(`Dockerfile runtime stage: COPY ${RCLONE_COPY} (SFTP, FTP and rclone backup targets run rclone)`)
if (!/^ENTRYPOINT \["node", "--disable-warning=ExperimentalWarning", "\/app\/node_modules\/@separecms\/server\/src\/cli\.js"\]$/m.test(runtime)) fail('Dockerfile: ENTRYPOINT runs the installed server CLI, /app/node_modules/@separecms/server/src/cli.js')

// ------------------------------------------------------------------------------------------------ Dockerfile invariants
const baseImage = /^ARG NODE_IMAGE=(\S+)/m.exec(docker)?.[1] ?? ''
// An exact Node.js release (node:24.22.2-bookworm-slim) or a digest; never node:24-slim or node:latest.
if (!/^node:\d+\.\d+\.\d+-[a-z]+-slim(@sha256:[0-9a-f]{64})?$|@sha256:[0-9a-f]{64}$/.test(baseImage)) fail(`Dockerfile: pin the base image to an exact Node.js release and Debian suite (ARG NODE_IMAGE=node:<major>.<minor>.<patch>-<suite>-slim), not "${baseImage}"`)
if ([...docker.matchAll(/^FROM\s+(\S+)/gm)].some((m) => m[1] !== '${NODE_IMAGE}')) fail('Dockerfile: every stage must build FROM ${NODE_IMAGE} (one pinned base image)')
// TES-529: the container starts as root and the server switches to SEPARE_RUN_AS (src/setup/run-as.ts) before anything
// else runs, so a volume a platform mounts as root can be given to node first. A USER line would defeat that.
if (/^USER\s/m.test(runtime)) fail('Dockerfile: no USER line in the runtime stage; the server switches to SEPARE_RUN_AS itself (src/setup/run-as.ts)')
if (!/^\s+SEPARE_RUN_AS=1000:1000\b/m.test(runtime)) fail('Dockerfile: ENV SEPARE_RUN_AS=1000:1000 in the runtime stage (the server runs as node, uid 1000)')
if (/^\s*(ENV\s+)?SEPARE_PORT=/m.test(runtime)) fail('Dockerfile: do not set SEPARE_PORT in the image; the server uses PORT, else 4400 (platforms set PORT)')
if (!/process\.env\.SEPARE_PORT\|\|process\.env\.PORT\|\|4400/.test(runtime)) fail('Dockerfile: the HEALTHCHECK probes SEPARE_PORT, else PORT, else 4400 (the port rule of src/config.ts)')
if (/^VOLUME\b/m.test(docker)) fail('Dockerfile: no VOLUME line (Railway refuses to build it); Compose and the platforms declare the /data volume')
if (/^RUN\s+--mount/m.test(docker)) fail('Dockerfile: no RUN --mount (builders without BuildKit, kaniko and Railway fail on it); keep npm ci right after the COPY of its lockfile for the layer cache')
if (/^#\s*syntax=/m.test(docker)) fail('Dockerfile: no "# syntax=" line; the built-in frontend of every builder reads this file')
if (!/^HEALTHCHECK\s/m.test(runtime) || !/\/healthz/.test(runtime)) fail('Dockerfile: the runtime stage needs a HEALTHCHECK on /healthz')
if (!/^STOPSIGNAL SIGTERM$/m.test(runtime)) fail('Dockerfile: STOPSIGNAL SIGTERM (the server shuts down cleanly on it)')
if (/^(ENV|ARG)\s+[^\n]*(SECRET|PASSWORD|TOKEN|_KEY)\b/im.test(docker)) fail('Dockerfile: no secrets in ENV or ARG (they end up in the image history)')
if (!/chown node:node \/data/.test(runtime)) fail('Dockerfile: /data must belong to the node user')

// ------------------------------------------------------------------------------------------------ .dockerignore
const ignoreLines = read('.dockerignore').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
if (ignoreLines[0] !== '*') fail('.dockerignore: start with "*" and allow only what the image needs (an allowlist keeps data/, .env, .git and worktrees out)')
const allowed = ignoreLines.filter((l) => l.startsWith('!')).map((l) => l.slice(1).replace(/\/$/, ''))
for (const d of [...INPUTS, 'admin']) if (!allowed.includes(d)) fail(`.dockerignore: the build needs "!${d}"`)
for (const bad of allowed.filter((a) => /^(data|\.env|\.git|\.claude|internal|test|e2e|examples|node_modules|dist)/.test(a))) fail(`.dockerignore: "!${bad}" must not be in the build context`)
for (const must of ['**/node_modules', '**/.env', '**/.env.*', '**/secret.key']) if (!ignoreLines.includes(must)) fail(`.dockerignore: exclude "${must}" inside the allowed folders too`)

// ------------------------------------------------------------------------------------------------ docker-compose.yml
const compose = read('docker-compose.yml')
/** Top-level service blocks under `services:` (two-space indent), keyed by name. */
const servicesBlock = compose.slice(compose.indexOf('\nservices:') + 1, compose.search(/\n(volumes|networks):/))
const services = Object.fromEntries([...servicesBlock.matchAll(/^ {2}([a-z0-9-]+):\n((?: {4}.*\n|\s*\n|  #.*\n)*)/gm)].map((m) => [m[1], m[2]]))
const expected = ['separe', 'updater', 'caddy', 'mailpit', 'postgres', 's3']
/** Services that run the Separe image itself (TES-775: the updater). */
const ownImage = new Set(['separe', 'updater'])
for (const name of expected) if (!services[name]) fail(`docker-compose.yml: service "${name}" not found`)
for (const [name, body] of Object.entries(services)) {
  const image = /^ {4}image:\s*(\S+)/m.exec(body)?.[1] ?? ''
  if (!ownImage.has(name) && !/^[a-z0-9./-]+:v?\d+\.\d+(\.\d+)?(@sha256:[0-9a-f]{64})?$/.test(image)) fail(`docker-compose.yml: ${name} must use an exact image version (e.g. caddy:2.11.9), not "${image}"`)
  if (!/^ {4}cap_drop: \[ALL\]$/m.test(body)) fail(`docker-compose.yml: ${name} needs cap_drop: [ALL]`)
  if (!/no-new-privileges:true/.test(body)) fail(`docker-compose.yml: ${name} needs security_opt no-new-privileges:true`)
  if (!/^ {4}restart: unless-stopped$/m.test(body)) fail(`docker-compose.yml: ${name} needs restart: unless-stopped`)
  if (!/^ {4}logging: \*logging$/m.test(body)) fail(`docker-compose.yml: ${name} needs the rotated logging (logging: *logging)`)
  const ports = [...body.matchAll(/^ {6}- "([^"]+)"$/gm)].map((m) => m[1]).filter((p) => /:\d+(\/udp)?$/.test(p))
  // Only Caddy is public (80 and 443); everything else is published on loopback or not at all.
  for (const p of ports) if (name === 'caddy' ? !/^(80:80|443:443|443:443\/udp)$/.test(p) : !p.startsWith('127.0.0.1:')) fail(`docker-compose.yml: ${name} publishes "${p}"; only Caddy may listen beyond 127.0.0.1`)
  if ((name === 'postgres' || name === 's3') && ports.length) fail(`docker-compose.yml: ${name} must not publish a port`)
}
const sep = services.separe ?? ''
if (!/^ {4}user: "1000:1000"$/m.test(sep)) fail('docker-compose.yml: separe needs user: "1000:1000" (the image starts as root; with cap_drop: [ALL] it cannot switch, so start it as node)')
if (!/^ {6}- separe-data:\/data$/m.test(sep) || !/^ {2}separe-data:$/m.test(compose)) fail('docker-compose.yml: separe mounts the named volume separe-data at /data (the image declares no VOLUME)')
if (!/^ {4}image: \$\{SEPARE_IMAGE:-separe:local\}$/m.test(sep)) fail('docker-compose.yml: separe image is ${SEPARE_IMAGE:-separe:local}')
for (const [re, what] of [[/^ {4}read_only: true$/m, 'read_only: true'], [/^ {4}init: true$/m, 'init: true'], [/^ {6}- \/tmp/m, 'a tmpfs on /tmp'], [/SEPARE_TRUSTED_PROXIES: \$\{SEPARE_TRUSTED_PROXIES-private\}/, 'SEPARE_TRUSTED_PROXIES defaulting to private (Caddy on the Compose network, port on loopback)'], [/SEPARE_HOST: 0\.0\.0\.0/, 'SEPARE_HOST: 0.0.0.0 (fixed in the container)'], [/^ {6}- "127\.0\.0\.1:\$\{SEPARE_HOST_PORT:-4400\}:4400"$/m, 'its port on 127.0.0.1 only']]) if (!re.test(sep)) fail(`docker-compose.yml: separe needs ${what}`)
if (!/^ {4}read_only: true$/m.test(services.caddy ?? '')) fail('docker-compose.yml: caddy needs read_only: true')
// TES-775: the updater is opt-in (its profile), runs the Separe image, takes only its secret from .env (no env_file: the
// server's other secrets stay out of it) and shares the socket folder with separe, which mounts it read-only.
const upd = services.updater ?? ''
if (!/^ {4}profiles: \["updater"\]$/m.test(upd)) fail('docker-compose.yml: updater runs only with the updater profile (opt-in)')
if (!/^ {4}image: \$\{SEPARE_IMAGE:-separe:local\}$/m.test(upd)) fail('docker-compose.yml: updater image is ${SEPARE_IMAGE:-separe:local}, the server\'s')
if (/^ {4}env_file:/m.test(upd)) fail('docker-compose.yml: updater must not read .env (env_file): only SEPARE_UPDATER_SECRET goes in')
if (!/^ {6}- updater-run:\/run\/separe-updater:ro$/m.test(sep)) fail('docker-compose.yml: separe mounts updater-run at /run/separe-updater read-only')
if (!/caddy-data:\/data/.test(services.caddy ?? '')) fail('docker-compose.yml: caddy keeps certificates in the caddy-data volume (renewals survive restarts)')
if (!/\.\/deploy\/Caddyfile:\/etc\/caddy\/Caddyfile:ro/.test(services.caddy ?? '')) fail('docker-compose.yml: caddy mounts deploy/Caddyfile read-only')
if (/docs\/guides\/(deployment|storage|email)\.md/.test(compose + docker + read('.env.example'))) fail('docker-compose.yml, Dockerfile or .env.example point at docs/guides/ for self-hosting pages; they live in docs/self-hosting/')

// ------------------------------------------------------------------------------------------------ deploy/Caddyfile
const caddy = read('deploy/Caddyfile')
const caddyCode = caddy.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
for (const [re, what] of [
  // TES-396: certificates on demand for the names Separe approves, IP certificates, the reachability check path.
  // TES-397: the upstream is {$UPSTREAM:separe:4400} (127.0.0.1 with docker-compose.host-tls.yml) and {$ADMIN_OPTION} moves
  // Caddy's admin API to a socket there.
  [/^\{\n\t\{\$ACME_EMAIL_OPTION\}\n\t\{\$ACME_CA_OPTION\}\n\t\{\$DEFAULT_SNI_OPTION\}\n\t\{\$ADMIN_OPTION\}\n\tskip_install_trust\n\ton_demand_tls \{\n\t\task http:\/\/\{\$UPSTREAM:separe:4400\}\/internal\/tls\/ask\n\t\}\n\}$/m, 'the global block with {$ACME_EMAIL_OPTION}, {$ACME_CA_OPTION}, {$DEFAULT_SNI_OPTION}, {$ADMIN_OPTION} and on_demand_tls { ask http://{$UPSTREAM:separe:4400}/internal/tls/ask }'],
  [/^https:\/\/ \{\n\ttls \{\n\t\ton_demand\n\t\}/m, 'the catch-all site https:// with tls { on_demand }'],
  [/^\{\$TLS_IP_SITES\} \{\n\ttls \{\n\t\tissuer acme \{\n\t\t\tprofile shortlived/m, 'the IP site {$TLS_IP_SITES} with the shortlived profile'],
  [/@internal path \/internal\/\*\n\trespond @internal 404/, 'respond 404 to /internal/* (the ask endpoint is not for the internet)'],
  [/handle \/\.well-known\/separe-check\/\* \{\n\t\treverse_proxy \{\$UPSTREAM:separe:4400\}\n/, 'the HTTP route for /.well-known/separe-check/* to {$UPSTREAM:separe:4400}'],
  [/reverse_proxy \{\$UPSTREAM:separe:4400\} \{/, 'reverse_proxy {$UPSTREAM:separe:4400}'],
  [/flush_interval -1/, 'flush_interval -1 (live streams and MCP are not buffered)'],
]) if (!re.test(caddyCode)) fail(`deploy/Caddyfile needs ${what}`)
const maxSize = /max_size (\d+)MB/.exec(caddyCode)
if (!maxSize || Number(maxSize[1]) < 200) fail('deploy/Caddyfile: request_body max_size must cover SEPARE_MAX_FILE_MB (default 200 MB)')
// Without trusted_proxies Caddy replaces a client-sent X-Forwarded-For with the connecting address, which Separe trusts.
if (/trusted_proxies|header_up\s+\+?X-Forwarded-For/i.test(caddyCode)) fail('deploy/Caddyfile: keep Caddy\'s default X-Forwarded-For (no trusted_proxies, no header_up X-Forwarded-For): it replaces client-sent values')
if (/Strict-Transport-Security/i.test(caddyCode)) fail('deploy/Caddyfile: no HSTS header here; Separe sends it (one header)')
if (/tls internal|auto_https off|protocols tls1\.[01]/.test(caddyCode)) fail('deploy/Caddyfile: keep automatic HTTPS with TLS 1.2+')
// Every upstream goes through the one variable (a second hard-coded separe:4400 would break the host-network overlay).
if ((caddyCode.match(/reverse_proxy\s+(\S+)/g) ?? []).some((m) => !m.endsWith('{$UPSTREAM:separe:4400}')) || /separe:4400(?!\})/.test(caddyCode.replace(/\{\$UPSTREAM:separe:4400\}/g, ''))) fail('deploy/Caddyfile: reach Separe only through {$UPSTREAM:separe:4400}')

// ------------------------------------------------------------------------------------------------ docker-compose.host-tls.yml
// TES-397: the Linux overlay that puts Caddy on the host's network. It may change exactly these things about the caddy
// service and nothing else: no other service, no image, user, volume, privilege or security option, no capability but
// NET_BIND_SERVICE (cap_drop [ALL] of docker-compose.yml still applies).
const hostTls = read('docker-compose.host-tls.yml')
const hostCode = hostTls.split('\n').filter((l) => !l.trim().startsWith('#') && l.trim()).map((l) => l.replace(/\s+#.*$/, '')).join('\n')
const HOST_TLS = [
  'name: separe',
  'services:',
  '  caddy:',
  '    network_mode: host',
  '    ports: !reset []',
  '    cap_add: [NET_BIND_SERVICE]',
  '    environment:',
  '      UPSTREAM: 127.0.0.1:${SEPARE_HOST_PORT:-4400}',
  '      TLS_IP_SITES: ${SEPARE_IP_CERTIFICATE:-http://no-ip-certificate.invalid}',
  '      DEFAULT_SNI_OPTION: ""',
  '      ADMIN_OPTION: admin unix//tmp/caddy-admin.sock',
].join('\n')
if (hostCode !== HOST_TLS) fail(`docker-compose.host-tls.yml must be exactly (comments aside):\n${HOST_TLS}\n  found:\n${hostCode}`)
if (!/^ {6}- \/tmp$/m.test(services.caddy ?? '')) fail('docker-compose.yml: caddy needs a tmpfs on /tmp (the host-network overlay puts the admin socket there)')

// ------------------------------------------------------------------------------------------------ documented variables
const reference = read('docs/reference/configuration.md')
const sources = { 'docker-compose.yml': compose, 'docker-compose.host-tls.yml': hostTls, 'deploy/Caddyfile': caddy, '.env.example': read('.env.example'), Dockerfile: docker }
for (const [file, text] of Object.entries(sources)) {
  for (const name of new Set(text.match(/\b(?:SEPARE|ANTHROPIC)_[A-Z0-9_]+\b/g) ?? [])) {
    if (!reference.includes('`' + name + '`')) fail(`${file} names ${name}, which docs/reference/configuration.md does not document`)
  }
}

if (problems.length) {
  console.error(`Docker check failed:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`Docker studio stage covers ${targets.length} aliased server module(s); the pack stage copies the ${INPUTS.length} inputs of scripts/pack.mjs, the runtime stage only the installed packages; image, compose (${Object.keys(services).length} services), the host-TLS overlay, Caddyfile and documented variables pass.`)
