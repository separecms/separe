// TES-355: a mocked update source for the e2e servers (SEPARE_UPDATE_URL, served by support/preview-site.ts at
// /updates/server): the registry document shape with two newer releases than the repository's version, and their notes
// in `releases` (the GitHub releases shape), so the Studio's Server admin › Updates has highlights and a security fix to
// show. No request leaves the machine.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './paths.ts'

export const UPDATE_SOURCE_PATH = '/updates/server'

export function updateVersions() {
  const current = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
  const [major, minor, patch] = current.split(/[.-]/).map(Number)
  return { current, patch: `${major}.${minor}.${patch + 1}`, minor: `${major}.${minor + 1}.0` }
}

export function updateSourceDocument() {
  const v = updateVersions()
  const version = (n: string) => ({ name: '@separecms/server', version: n })
  return {
    name: '@separecms/server',
    'dist-tags': { latest: v.minor },
    versions: { [v.current]: version(v.current), [v.patch]: version(v.patch), [v.minor]: version(v.minor) },
    releases: [
      { tag_name: `v${v.minor}`, body: '### Security\n- **Session cookies** are rotated on every sign-in.\n\n### Added\n- **Update check.** Instance admins learn about new releases in Server admin › Updates.\n\n### Changed\n- **Tokens** start with a new prefix.\n' },
      { tag_name: `v${v.patch}`, body: '### Fixed\n- **Uploads** of large images no longer time out.\n' },
    ],
  }
}
