// TES-706: does a server backup leave the media without a second copy?
//
// With media in S3 the archive holds a list of the objects by default (the bucket stays the files' home). That is
// fine for a bucket somewhere else, and a trap for a bucket on this server (the installer's `--with storage`: a
// RustFS container on the Compose network): losing the server loses every file while the archive restores cleanly.
// So `s3Media: 'auto'` (the default) makes a full copy when the S3 endpoint is local, and the status (the Studio's
// Backups page, get_server_backups, `separe doctor`) warns while the media have no copy off this server.
// Used by src/backups/service.ts and src/setup/doctor.ts. Guide: docs/self-hosting/server-backups.md#media-in-s3.
import { isIP } from 'node:net'
import { isPrivateAddress } from '../lib/outbound.ts'

export const S3_MEDIA = ['auto', 'manifest', 'copy'] as const
export type S3MediaSetting = (typeof S3_MEDIA)[number]

/**
 * True when an S3 endpoint is on this server or its private network: a loopback, private or link-local address,
 * `localhost` (and `*.localhost`), Docker's `host.docker.internal`, or a single-label host name (a Compose service
 * such as `s3` or `minio`). No endpoint (AWS) and public names are not local; an unparsable endpoint is not either.
 */
export function isLocalEndpoint(endpoint: string | undefined | null): boolean {
  if (!endpoint) return false
  let host: string
  try { host = new URL(endpoint).hostname.toLowerCase() } catch { return false }
  host = host.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) return false
  if (isIP(host)) return isPrivateAddress(host)
  if (host === 'localhost' || host.endsWith('.localhost') || host === 'host.docker.internal') return true
  return !host.includes('.')
}

/** The S3 media mode a backup uses: `auto` is a full copy when the endpoint is local, a list otherwise. */
export function s3MediaInUse(setting: S3MediaSetting | undefined, endpoint: string | undefined | null): 'manifest' | 'copy' {
  const s = setting ?? 'auto'
  if (s === 'auto') return isLocalEndpoint(endpoint) ? 'copy' : 'manifest'
  return s
}

export interface MediaCopyInput {
  /** The S3 media configuration (undefined: media in the data directory). */
  s3?: { endpoint?: string } | null
  /** The stored backup settings (partial: the doctor reads them raw). */
  settings: { media?: boolean; s3Media?: S3MediaSetting; targets?: { enabled?: boolean }[] }
}

export interface MediaCopyWarning { code: 'media_no_copy' | 'media_copy_same_disk'; message: string; hint: string }

/**
 * The warning for media without a second copy, or null. Only for S3 media on a local endpoint (a remote bucket is
 * its own copy; files in the data directory go into the archive with every backup):
 *   media_no_copy          the archives hold no files (media off, or only the list of the objects)
 *   media_copy_same_disk   the archives hold the files, but no target off this server is on
 */
export function mediaCopyWarning(input: MediaCopyInput): MediaCopyWarning | null {
  const endpoint = input.s3?.endpoint
  if (!input.s3 || !isLocalEndpoint(endpoint)) return null
  const s = input.settings
  const copy = s.media !== false && s3MediaInUse(s.s3Media, endpoint) === 'copy'
  const offServer = (s.targets ?? []).some((t) => t.enabled !== false)
  const addTarget = 'add a target off this server: S3, SFTP (e.g. a Hetzner Storage Box), FTP or rclone'
  if (!copy) {
    const turnOn = s.media === false
      ? 'Turn on Include media with S3 media "Automatic" or "A full copy of the files" (settings media: true, s3Media: "auto" or "copy")'
      : 'Set S3 media to "Automatic" or "A full copy of the files" (setting s3Media: "auto" or "copy")'
    return {
      code: 'media_no_copy',
      message: `Media are in an S3 bucket on this server (${hostOf(endpoint)}) and the server backups ${s.media === false ? 'leave them out' : 'list them only, without the files'}: losing the server loses every file`,
      hint: offServer ? turnOn : `${turnOn}, and ${addTarget}`,
    }
  }
  if (!offServer) {
    return {
      code: 'media_copy_same_disk',
      message: 'The only second copy of the media files is in archives on the server disk, next to their S3 bucket: a lost server loses both',
      hint: addTarget[0].toUpperCase() + addTarget.slice(1),
    }
  }
  return null
}

function hostOf(endpoint: string | undefined): string {
  try { return new URL(endpoint!).host } catch { return 'local' }
}
