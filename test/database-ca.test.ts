// TES-529: SEPARE_DATABASE_CA, the Postgres CA certificate as text (platforms without a disk for `sslrootcert`).
// The connection-options builder is tested on its own and through pg's own parameter parsing (which lets the URL's TLS
// parameters replace a `ssl` option): no TLS server is needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { databaseCa, driverOptions } from '../src/store/postgres/connection.ts'
import { runDoctor } from '../src/setup/doctor.ts'

const CERT = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ2E=\nAbCdEf==\n-----END CERTIFICATE-----'
const OTHER = '-----BEGIN CERTIFICATE-----\nMIIBOTHER=\n-----END CERTIFICATE-----'

test('databaseCa: unset, PEM text, escaped line breaks, a bundle; text without a certificate is an error with a hint', () => {
  assert.equal(databaseCa({}), undefined)
  assert.equal(databaseCa({ SEPARE_DATABASE_CA: '  ' }), undefined)
  assert.equal(databaseCa({ SEPARE_DATABASE_CA: CERT }), CERT + '\n')
  assert.equal(databaseCa({ SEPARE_DATABASE_CA: CERT.replace(/\n/g, '\\n') }), CERT + '\n', 'one line with \\n escapes, as some dashboards keep it')
  assert.equal(databaseCa({ SEPARE_DATABASE_CA: `# DigitalOcean\n${CERT}\n\n${OTHER}\n` }), `${CERT}\n${OTHER}\n`)
  assert.throws(() => databaseCa({ SEPARE_DATABASE_CA: '/etc/ssl/ca.pem' }), (e: Error & { code?: string; hint?: string }) => e.code === 'database_ca_invalid' && /BEGIN CERTIFICATE/.test(e.hint ?? ''))
})

test('driverOptions: without a CA the URL is untouched', () => {
  const url = 'postgres://u:p@db.example.com:25060/separe?sslmode=require&statement_timeout=1'
  assert.deepEqual(driverOptions(url), { connectionString: url })
  assert.deepEqual(driverOptions(url, undefined), { connectionString: url })
})

test('driverOptions: with a CA, verified TLS by sslmode; the URL loses its TLS parameters', () => {
  for (const q of ['', '?sslmode=require', '?sslmode=prefer', '?sslmode=verify-full', '?sslmode=require&sslrootcert=/missing.pem']) {
    const o = driverOptions(`postgres://u:p@db.example.com:25060/separe${q}`, CERT)
    assert.equal(o.connectionString, 'postgres://u:p@db.example.com:25060/separe', q)
    assert.deepEqual(o.ssl, { ca: CERT }, `${q || 'no sslmode'}: the chain and the host name are checked`)
  }
  const ca = driverOptions('postgres://u:p@10.0.0.5/separe?sslmode=verify-ca&application_name=x', CERT)
  assert.equal(ca.connectionString, 'postgres://u:p@10.0.0.5/separe?application_name=x', 'other parameters stay')
  assert.equal(ca.ssl?.ca, CERT)
  assert.equal(typeof ca.ssl?.checkServerIdentity, 'function', 'verify-ca: the chain only')
  // The URL says no TLS, or no check: the CA changes nothing.
  for (const url of ['postgres://u:p@h/db?sslmode=disable', 'postgres://u:p@h/db?sslmode=no-verify', 'postgres://u:p@h/db?ssl=0']) assert.deepEqual(driverOptions(url, CERT), { connectionString: url })
  // A client certificate is read from its files, as the driver would.
  const files: Record<string, string> = { '/c.pem': 'CERT-TEXT', '/k.pem': 'KEY-TEXT' }
  const client = driverOptions('postgres://u@h/db?sslmode=verify-full&sslcert=/c.pem&sslkey=/k.pem', CERT, (p) => files[p])
  assert.deepEqual(client, { connectionString: 'postgres://u@h/db', ssl: { ca: CERT, cert: 'CERT-TEXT', key: 'KEY-TEXT' } })
})

test('pg keeps the CA: the options survive its own parsing of the connection string', (t) => {
  let pg: { Client: new (o: object) => { connectionParameters: { ssl: unknown; host: string; port: number } } }
  try { pg = createRequire(import.meta.url)('pg') } catch { t.skip('the pg driver is not installed'); return }
  // The ready-made URL of DigitalOcean's managed databases ends in sslmode=require.
  const url = 'postgresql://doadmin:secret@db-postgresql-fra1-1.b.db.ondigitalocean.com:25060/defaultdb?sslmode=require'
  const without = new pg.Client({ connectionString: url, ssl: { ca: CERT } }).connectionParameters.ssl as { ca?: string }
  assert.equal(without.ca, undefined, 'passed next to the URL as it is, pg drops the CA (why connection.ts exists)')
  const p = new pg.Client(driverOptions(url, CERT)).connectionParameters
  assert.deepEqual(p.ssl, { ca: CERT })
  assert.equal(p.host, 'db-postgresql-fra1-1.b.db.ondigitalocean.com')
  assert.equal(p.port, 25060)
  const noVerify = new pg.Client(driverOptions(url.replace('require', 'no-verify'), CERT)).connectionParameters.ssl as { rejectUnauthorized?: boolean }
  assert.equal(noVerify.rejectUnauthorized, false, 'no-verify stays no-verify')
})

test('the doctor: a CA counts as TLS to a remote host; a broken one is reported', async () => {
  const url = 'postgres://u:p@db.example.com:5432/separe'
  const run = async (extra: Record<string, string>) => (await runDoctor({ where: 'server', offline: true, only: ['postgres'], env: { SEPARE_DATABASE_URL: url, ...extra } })).checks.find((c) => c.id === 'postgres')
  assert.match((await run({}))?.message ?? '', /not required to use TLS/)
  const ok = await run({ SEPARE_DATABASE_CA: CERT })
  assert.doesNotMatch(ok?.message ?? '', /TLS/)
  assert.match(ok?.message ?? '', /CA from SEPARE_DATABASE_CA/)
  assert.match((await run({ SEPARE_DATABASE_CA: 'nonsense' }))?.message ?? '', /holds no PEM certificate/)
})
