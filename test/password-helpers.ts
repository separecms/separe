// Password hashes for the accounts a test makes. A real hash costs 40-50 ms of CPU by design, and so does each sign-in
// and each password confirmation against it; the shared harness did that four times per file. This one has the format of
// src/auth/password.ts with the smallest parameters scrypt takes: verifyPassword reads the parameters from the stored
// hash, so sign-in runs its real code against it. Tests about password hashing itself use the real hashPassword.
import { randomBytes, scryptSync } from 'node:crypto'

export function quickPasswordHash(password: string): string {
  const salt = randomBytes(16)
  return `scrypt$2$1$1$${salt.toString('base64url')}$${scryptSync(password, salt, 64, { N: 2, r: 1, p: 1 }).toString('base64url')}`
}
