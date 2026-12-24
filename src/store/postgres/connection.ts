// TES-529: the TLS options of the Postgres connection. A CA certificate normally comes as a file (`sslrootcert` in
// SEPARE_DATABASE_URL); a platform without a disk (DigitalOcean App Platform) can only hand over text, so
// SEPARE_DATABASE_CA takes the PEM itself. The driver (`pg`) lets the URL's TLS parameters replace a `ssl` option
// passed next to it, so with a CA the TLS parameters leave the URL and this module builds the `ssl` option from them:
// the same modes, the CA from the variable.
import { readFileSync } from 'node:fs'
import { env, type Environment } from '../../config.ts'
import { SepareError } from '../../lib/errors.ts'

/** The oldest Postgres Separe works with (server_version_num). */
export const PG_MIN_VERSION_NUM = 140000

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

/**
 * SEPARE_DATABASE_CA: one or more PEM certificates. Escaped line breaks (`\n` as two characters, as some platforms keep
 * a multi-line value) are turned back into line breaks. Undefined when unset; `database_ca_invalid` when it holds no
 * certificate.
 */
export function databaseCa(e?: Environment): string | undefined {
  const raw = e ? env.raw('SEPARE_DATABASE_CA', e) : env.raw('SEPARE_DATABASE_CA')
  if (!raw) return undefined
  const text = raw.includes('\n') ? raw : raw.replace(/(\\r)?\\n/g, '\n')
  const certs = text.match(PEM)
  if (!certs) {
    throw new SepareError(500, 'database_ca_invalid', 'SEPARE_DATABASE_CA holds no PEM certificate', {
      hint: 'Paste the whole CA certificate, from -----BEGIN CERTIFICATE----- to -----END CERTIFICATE-----, or unset the variable',
    })
  }
  return certs.join('\n') + '\n'
}

export interface TlsOptions { ca: string; cert?: string; key?: string; checkServerIdentity?: () => undefined }
export interface DriverOptions { connectionString: string; ssl?: TlsOptions }

/** The URL's TLS parameters that the driver would turn into a `ssl` option of its own. */
const TLS_PARAMS = ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']

/**
 * The options for `new pg.Client(…)`. Without a CA: the URL as it is. With one, by the URL's `sslmode`:
 *  - none, `prefer`, `require`, `verify-full`: verified TLS (the chain against the CA, and the host name);
 *  - `verify-ca`: the chain only;
 *  - `no-verify`, `disable`: the URL decides as without a CA (no check, no TLS).
 * `sslcert` and `sslkey` (a client certificate) are read from their files, as the driver would.
 */
export function driverOptions(url: string, ca?: string, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): DriverOptions {
  if (!ca) return { connectionString: url }
  let u: URL
  try { u = new URL(url) } catch { return { connectionString: url } }
  const mode = (u.searchParams.get('sslmode') ?? '').toLowerCase()
  if (mode === 'disable' || mode === 'no-verify' || u.searchParams.get('ssl') === '0') return { connectionString: url }
  const ssl: TlsOptions = { ca }
  const cert = u.searchParams.get('sslcert'), key = u.searchParams.get('sslkey')
  if (cert) ssl.cert = read(cert)
  if (key) ssl.key = read(key)
  if (mode === 'verify-ca') ssl.checkServerIdentity = () => undefined
  for (const k of TLS_PARAMS) u.searchParams.delete(k)
  return { connectionString: u.toString(), ssl }
}

/** The `pg` driver (an optional dependency without bundled types); `pg_driver_missing` when it is not installed. */
export async function loadDriver(variable = 'SEPARE_DATABASE_URL'): Promise<any> {
  const mod = 'pg'
  try { const pg = await import(mod); return pg.default ?? pg } catch {
    throw new SepareError(500, 'pg_driver_missing', `${variable} points at Postgres, but the "pg" driver is not installed`, { hint: 'Install it next to Separe: npm i pg (the Docker image includes it)' })
  }
}
