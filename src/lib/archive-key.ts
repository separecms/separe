// The key of a passphrase-encrypted archive (TES-678): scrypt with the parameters every archive header records. Shared by
// the two archive encryptions, which keep their own layouts because they encrypt different things:
//   src/backups/codec.ts   a server backup: one stream, AES-256-GCM in 64 KiB chunks whose order and end are authenticated
//                          ("SEPAREBK"; a key per archive)
//   src/dataops/crypto.ts  a project snapshot or an activity archive: thousands of objects, each read on its own
//                          ("TSENC2" with a passphrase; "TSENC1" with SEPARE_SECRET_KEY through HKDF, src/lib/secrets.ts)
import { scryptSync } from 'node:crypto'
import { SepareError } from './errors.ts'

/** The parameters new archives are written with (N 2^15, r 8, p 1: 32 MiB of memory per key). */
export const SCRYPT = { log2N: 15, r: 8, p: 1 }

/** The AES-256 key of `passphrase` (NFKC) with `salt` and the parameters read from an archive header (bounded). */
export function deriveArchiveKey(passphrase: string, salt: Buffer, log2N: number, r: number, p: number): Buffer {
  if (log2N < 10 || log2N > 20 || r < 1 || r > 32 || p < 1 || p > 16) throw new SepareError(422, 'invalid_backup', 'The archive header has unsupported key parameters')
  return scryptSync(passphrase.normalize('NFKC'), salt, 32, { N: 2 ** log2N, r, p, maxmem: 256 * 1024 * 1024 })
}
