#!/usr/bin/env node
// The list of server environment variables in docs/reference/configuration.md, generated from the one table the
// server reads them through (ENV in src/config.ts). The block between the two markers is rewritten; the rest of the
// page is written by hand.
//
//   node --disable-warning=ExperimentalWarning scripts/env-reference.mjs           rewrite the block
//   node --disable-warning=ExperimentalWarning scripts/env-reference.mjs --check   exit 1 when it is out of date
//
// scripts/check-docs-coverage.mjs runs the same check (a gate).
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ENV_PAGE = 'docs/reference/configuration.md'
export const START = '<!-- env-table:start (generated from src/config.ts by scripts/env-reference.mjs; do not edit) -->'
export const END = '<!-- env-table:end -->'

const GROUPS = ['Server', 'Storage', 'Secrets and bootstrap', 'Network and security', 'Limits', 'Backups']
const TYPE = { string: 'Text', number: 'Number', boolean: '`1` or `0`', list: 'List, separated by commas or spaces', secret: 'Secret' }
/** Literal values the descriptions name, as code. */
const LITERALS = ['GET /v1/instance/metrics', 'env:NAME', 'X-Forwarded-*', 'separe.config.{ts,mts,mjs,js,json}', 'secret.key', 'settings.cache', 'sslrootcert', 'pipeline=0', 'npm i pg', 'docker-compose.yml', 'Restart=', 'llms.txt', 'separe init', 'separe doctor', 'separe login', 'separe-server backup server verify', 'postgres://', 's3://KEY:SECRET@host/bucket?region=…']
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const CODE = new RegExp(`(${LITERALS.map(esc).join('|')}|\\b(?:SEPARE_[A-Z0-9_]+|AWS_[A-Z_]*\\*?|PORT)(?![\\w*])|\\b[a-z]+(?:_[a-z]+)+\\b|https?:\\/\\/[^\\s,;)]*[^\\s,;).])`, 'g')
/** Variable names, snake_case codes, URLs and other literals in a description, as code. */
const code = (s) => s.replace(CODE, '`$1`')

/** Where each variable is explained at length: appended to its line as a link. */
const SEE = {
  SEPARE_PUBLIC_URL: ['When to set SEPARE_PUBLIC_URL', '#when-to-set-separe_public_url'],
  SEPARE_DATA_DIR: ['Data directory layout', '#data-directory-layout'],
  SEPARE_CONFIG: ['Plugins', '../extending/plugins.md'],
  SEPARE_RUN_AS: ['Deployment: Docker', '../self-hosting/deployment.md#docker'],
  SEPARE_SUPERVISED: ['Restore from the Studio', '../self-hosting/server-backups.md#restore-from-the-studio'],
  SEPARE_UPDATE_CHECK: ['Learning about new releases', '../self-hosting/deployment.md#learning-about-new-releases'],
  SEPARE_DATABASE_URL: ['Storage: Postgres', '../self-hosting/storage.md#postgres'],
  SEPARE_DATABASE_CA: ['Storage: TLS', '../self-hosting/storage.md#tls'],
  SEPARE_S3_URL: ['Storage: the URL format', '../self-hosting/storage.md#the-url-format'],
  SEPARE_MEDIA_URL: ['Media CDN', '../self-hosting/performance-and-caching.md#media-cdn'],
  SEPARE_GEOIP_DB: ['Firewall', '../self-hosting/firewall.md'],
  SEPARE_SECRET_KEY: ['The secret key', '../self-hosting/install-and-configure.md#the-secret-key'],
  SEPARE_SETUP_TOKEN: ['The setup token', '../self-hosting/install-and-configure.md#the-setup-token'],
  SEPARE_TRUSTED_PROXIES: ['Trusted proxies', '../self-hosting/security.md#trusted-proxies'],
  SEPARE_ALLOWED_HOSTS: ['Project hosts', '../self-hosting/project-hosts.md'],
  SEPARE_ALLOW_PRIVATE_NETWORK: ['Outbound requests', '../self-hosting/security.md#outbound-requests-ssrf'],
  SEPARE_FIREWALL_SHARED: ['Firewall', '../self-hosting/firewall.md'],
  SEPARE_FIREWALL_LISTS_URL: ['Firewall', '../self-hosting/firewall.md'],
  SEPARE_SERVER_IPS: ['Docker', '#docker'],
  SEPARE_IP_CERTIFICATE: ['Docker', '#docker'],
  SEPARE_ACME_CA: ['Docker', '#docker'],
  SEPARE_QUERY_CACHE_MAX_MB: ['The query result cache', '../self-hosting/performance-and-caching.md#the-query-result-cache'],
  SEPARE_BACKUP_DIR: ['Server backups: targets', '../self-hosting/server-backups.md#targets'],
  SEPARE_BACKUP_ROOTS: ['Backup targets', 'backup-targets.md'],
  SEPARE_BACKUP_PASSPHRASE: ['Encryption and the secret key', '../self-hosting/server-backups.md#encryption-and-the-secret-key'],
}

/** The Markdown of the generated block (without the markers). */
export function renderEnvReference(ENV) {
  const out = []
  for (const group of GROUPS) {
    const vars = Object.entries(ENV).filter(([, v]) => v.group === group && !v.internal)
    if (!vars.length) continue
    out.push(`### ${group}`, '')
    for (const [name, v] of vars) {
      const def = v.default === undefined ? '' : ` Default: \`${v.default === true ? '1' : v.default === false ? '0' : v.default}\`.`
      const see = SEE[name] ? ` See [${SEE[name][0].replace(/SEPARE_\w+/, '`$&`')}](${SEE[name][1]}).` : ''
      out.push(`- **\`${name}\`**: ${code(v.description)} ${TYPE[v.type]}.${def}${v.external ? ' Not a Separe variable: the platform or another tool sets it.' : ''}${see}`)
    }
    out.push('')
  }
  return out.join('\n').trimEnd()
}

/** The page with the block replaced, or null when the markers are missing. */
export function withEnvReference(page, ENV) {
  const a = page.indexOf(START), b = page.indexOf(END)
  if (a < 0 || b < a) return null
  return `${page.slice(0, a)}${START}\n\n${renderEnvReference(ENV)}\n\n${page.slice(b)}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ENV } = await import('../src/config.ts')
  const file = join(ROOT, ENV_PAGE)
  const page = readFileSync(file, 'utf8')
  const next = withEnvReference(page, ENV)
  if (next === null) { console.error(`${ENV_PAGE}: the markers are missing:\n${START}\n${END}`); process.exit(1) }
  if (process.argv.includes('--check')) {
    if (next !== page) { console.error(`${ENV_PAGE}: the variable list is out of date. Run: node --disable-warning=ExperimentalWarning scripts/env-reference.mjs`); process.exit(1) }
    console.log(`${ENV_PAGE}: the variable list matches src/config.ts`)
  } else {
    if (next !== page) writeFileSync(file, next)
    console.log(next !== page ? `${ENV_PAGE}: variable list updated` : `${ENV_PAGE}: already up to date`)
  }
}
