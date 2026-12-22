// `separe doctor`, check geoip (TES-695): SEPARE_GEOIP_DB is optional. When set: readable, a MaxMind-format database, and
// how old it is (DB-IP Lite and GeoLite2 change monthly; the operator replaces the file, Separe never downloads it).
import { readFileSync } from 'node:fs'
import { env as table } from '../config.ts'
import { MmdbReader } from '../firewall/geoip.ts'
import type { DoctorCheck } from './doctor.ts'

export const GEOIP_CHECK: DoctorCheck = {
  id: 'geoip',
  run({ env, now, add }) {
    const path = table.raw('SEPARE_GEOIP_DB', env)
    if (!path) add('ok', 'Not set: countries come only from a trusted proxy\'s geo header (email details and client details); firewall country rules on the CMS layer are unavailable', { hint: 'Optional: a free country database such as DB-IP Lite (docs/self-hosting/deployment.md#country-database)' })
    else {
      try {
        const reader = new MmdbReader(readFileSync(path))
        const built = Number(reader.metadata.build_epoch) * 1000
        const days = Number.isFinite(built) && built > 0 ? Math.floor((now() - built) / 864e5) : null
        const what = `${String(reader.metadata.database_type ?? 'MaxMind DB')}${days !== null ? `, built ${days} day${days === 1 ? '' : 's'} ago` : ''}`
        if (days !== null && days > 62) add('warn', `${path}: ${what}`, { hint: 'Download this month\'s file and replace it (docs/self-hosting/deployment.md#country-database); countries of moved address blocks are wrong until then', details: { path, days } })
        else add('ok', `${path}: ${what}`, { details: { path, days } })
      } catch (e) {
        add('warn', `SEPARE_GEOIP_DB (${path}) cannot be read: ${(e as Error).message}`, { hint: 'Point it at a country database in MaxMind format (.mmdb), e.g. dbip-country-lite.mmdb (docs/self-hosting/deployment.md#country-database)' })
      }
    }
  },
}
