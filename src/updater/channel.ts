// TES-775 (step 2): the updater checks a release against the official channel before it runs anything. The version comes
// from the request; everything else is fixed here, never from the request or the web process:
//
//   1. npm: @separecms/server@<version> is published, stable and not deprecated, and its provenance attestation (made by
//      the publishing workflow with trusted publishing) names the separecms/separe repository, its publishing workflow
//      (.github/workflows/publish-npm.yml, which builds from the tag) and the same tarball (the statement's sha512 is the
//      package's integrity). The Sigstore signature itself is verified by npm when the package is published; the
//      updater checks that the attestation fits this release.
//   2. GitHub: the tag v<version> exists in separecms/separe (the installer builds the image from it).
//   3. The installer: https://separe.dev/install.sh matches its published .sha256, and the same file is in the tag of
//      the latest release on GitHub (two independent places must agree). The host command then refuses an installer
//      with another checksum (--installer-sha256), so the file cannot change between this check and the run.
//
// Every request has a short timeout and a size limit; a failure is an UpdaterError with a code and a hint.
import { createHash } from 'node:crypto'
import { compareVersions } from '../lib/semver.ts'
import { UpdaterError, newerThan, stableVersion, type ReleaseCheck } from './protocol.ts'

export const OFFICIAL = {
  package: '@separecms/server',
  registry: 'https://registry.npmjs.org',
  repository: 'https://github.com/separecms/separe',
  githubApi: 'https://api.github.com/repos/separecms/separe',
  raw: 'https://raw.githubusercontent.com/separecms/separe',
  installer: 'https://separe.dev/install.sh',
  workflow: '.github/workflows/publish-npm.yml',
} as const
export type Channel = { [K in keyof typeof OFFICIAL]: string }

const TIMEOUT_MS = 15_000
const MAX_BYTES = 4 * 1024 * 1024

export interface ChannelOptions { fetch?: typeof fetch; channel?: Channel; now?: () => number; timeoutMs?: number }

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

async function get(f: typeof fetch, url: string, timeoutMs: number, accept = 'application/json'): Promise<{ status: number; body: Uint8Array }> {
  let res: Response
  try { res = await f(url, { headers: { accept, 'user-agent': 'separe-updater' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) }) } catch (e) {
    throw new UpdaterError(503, 'channel_unreachable', `Could not reach ${new URL(url).host}: ${(e as Error).message}`, 'Check the server\'s outbound HTTPS and try again in a minute')
  }
  const buf = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)))
  if (buf.byteLength > MAX_BYTES) throw new UpdaterError(502, 'channel_unreachable', `${new URL(url).host} answered with more than ${MAX_BYTES} bytes`)
  return { status: res.status, body: buf }
}
async function json(f: typeof fetch, url: string, timeoutMs: number): Promise<{ status: number; data: unknown }> {
  const r = await get(f, url, timeoutMs)
  if (r.status === 404) return { status: 404, data: null }
  if (r.status >= 400) throw new UpdaterError(503, 'channel_unreachable', `${new URL(url).host} answered HTTP ${r.status}`, 'Try again in a few minutes')
  try { return { status: r.status, data: JSON.parse(new TextDecoder().decode(r.body)) } } catch { throw new UpdaterError(502, 'channel_unreachable', `${new URL(url).host} did not answer with JSON`) }
}

/** The in-toto statement of an npm provenance bundle (DSSE envelope, base64 payload), or null. */
export function provenanceStatement(bundle: unknown): Record<string, any> | null {
  const list = isObj(bundle) && Array.isArray(bundle.attestations) ? bundle.attestations : []
  for (const a of list) {
    if (!isObj(a) || typeof a.predicateType !== 'string' || !a.predicateType.startsWith('https://slsa.dev/provenance/')) continue
    const payload = a.bundle?.dsseEnvelope?.payload
    if (typeof payload !== 'string') continue
    try { const s = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')); if (isObj(s)) return s } catch { /* next */ }
  }
  return null
}

/** sha512-<base64> (npm's integrity) as hex, or null. */
const integrityHex = (integrity: unknown) => (typeof integrity === 'string' && integrity.startsWith('sha512-') ? Buffer.from(integrity.slice(7), 'base64').toString('hex') : null)

/**
 * Check `version` against the official channel (the order above). `current` is the running version: a version that is
 * not newer is refused (no downgrades, no re-runs of the same version) before any request is made.
 */
export async function verifyRelease(versionIn: string, current: string | null, o: ChannelOptions = {}): Promise<ReleaseCheck> {
  const version = stableVersion(versionIn)
  if (!version) throw new UpdaterError(400, 'invalid_version', 'version must be a release version such as 0.201.0')
  if (!newerThan(version, current)) {
    throw new UpdaterError(409, 'update_not_newer', `Separe ${version} is not newer than the running ${current}: the updater never downgrades or reinstalls`, 'To go back after an update, run sudo separe-server upgrade --rollback on the server (docs/self-hosting/install-script.md#roll-back-an-upgrade)', { current, version })
  }
  const f = o.fetch ?? fetch
  const c = o.channel ?? OFFICIAL
  const t = o.timeoutMs ?? TIMEOUT_MS
  const pkg = encodeURIComponent(c.package).replace('%40', '@')
  const tag = `v${version}`
  const unverified = (what: string, hint = 'Wait for the release to finish publishing and try again; if it persists, report it (SECURITY.md)') => new UpdaterError(422, 'release_unverified', `Separe ${version} failed a release check: ${what}`, hint, { version })

  // 1. npm: the version manifest and the latest tag
  const man = await json(f, `${c.registry}/${pkg}/${version}`, t)
  if (man.status === 404 || !isObj(man.data)) throw new UpdaterError(422, 'release_not_found', `Separe ${version} is not a published release of ${c.package}`, 'Pick a version from Server admin › Updates', { version })
  if (typeof man.data.deprecated === 'string' && man.data.deprecated) throw new UpdaterError(422, 'release_not_found', `Separe ${version} is deprecated: ${man.data.deprecated.slice(0, 300)}`, 'Pick a newer version from Server admin › Updates', { version })
  if (man.data.version !== version) throw unverified(`the registry answered for ${String(man.data.version)}`)
  const tags = await json(f, `${c.registry}/-/package/${pkg}/dist-tags`, t)
  const latest = isObj(tags.data) ? stableVersion(tags.data.latest) : null
  if (!latest) throw unverified('the registry names no latest release')
  if (compareVersions(version, latest) > 0) throw unverified(`it is newer than the latest release ${latest}`)

  // Provenance: the attestation names the repository, the tag and this tarball.
  const integrity = typeof man.data.dist?.integrity === 'string' ? man.data.dist.integrity : null
  const attUrl = man.data.dist?.attestations?.url
  if (typeof attUrl !== 'string' || !attUrl.startsWith(`${c.registry}/`)) throw unverified('the package has no provenance attestation')
  const att = await json(f, attUrl, t)
  const st = provenanceStatement(att.data)
  if (!st) throw unverified('the provenance attestation could not be read')
  const subject = Array.isArray(st.subject) ? st.subject.find((s: any) => isObj(s) && isObj(s.digest)) : null
  if (!subject || !integrity || subject.digest.sha512 !== integrityHex(integrity)) throw unverified('the provenance attestation is for another tarball')
  const wf = st.predicate?.buildDefinition?.externalParameters?.workflow
  const repository = typeof wf?.repository === 'string' ? wf.repository.replace(/\.git$/, '') : null
  const ref = typeof wf?.ref === 'string' ? wf.ref : null
  if (repository !== c.repository) throw unverified(`the package was built from ${repository ?? 'an unknown repository'}, not ${c.repository}`)
  if (wf?.path !== c.workflow) throw unverified(`the package was published by ${typeof wf?.path === 'string' ? wf.path : 'an unknown workflow'}, not ${c.workflow}`)

  // 2. GitHub: the tag the installer builds from
  const ghTag = await json(f, `${c.githubApi}/git/ref/tags/${tag}`, t)
  if (ghTag.status === 404 || !isObj(ghTag.data) || ghTag.data.ref !== `refs/tags/${tag}`) throw unverified(`the tag ${tag} is not in ${c.repository}`)

  // 3. The installer: its .sha256, and the copy in the latest release's tag
  const script = await get(f, c.installer, t, 'text/plain')
  const sums = await get(f, `${c.installer}.sha256`, t, 'text/plain')
  if (script.status !== 200 || sums.status !== 200) throw new UpdaterError(503, 'channel_unreachable', `Could not download ${c.installer} and its .sha256 (HTTP ${script.status}, ${sums.status})`, 'Try again in a few minutes')
  const sum = sha256(script.body)
  const published = new TextDecoder().decode(sums.body).trim().split(/\s+/)[0]?.toLowerCase()
  if (sum !== published) throw unverified(`the installer does not match its published SHA-256 (got ${sum}, expected ${published || 'none'})`, 'separe.dev may be publishing a release: try again in a few minutes. Nothing was changed')
  const pinned = await get(f, `${c.raw}/v${latest}/scripts/install.sh`, t, 'text/plain')
  if (pinned.status !== 200) throw new UpdaterError(503, 'channel_unreachable', `Could not read the installer of v${latest} on GitHub (HTTP ${pinned.status})`, 'Try again in a few minutes')
  if (sha256(pinned.body) !== sum) throw unverified(`the installer on separe.dev is not the one in the tag v${latest}`, 'separe.dev may be publishing a release: try again in a few minutes. Nothing was changed')

  return {
    version, tag,
    npm: { integrity, provenance: true, repository, workflow: c.workflow, ref },
    installer: { url: c.installer, sha256: sum, tag: `v${latest}` },
    checkedAt: new Date((o.now ?? Date.now)()).toISOString(),
  }
}
