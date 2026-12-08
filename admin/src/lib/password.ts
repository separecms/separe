// WS-O: password strength for the setup wizard. Same rules as src/setup/secrets.ts passwordScore() on the server
// (`separe init`); the server's hard rule stays 10+ characters.
export interface PasswordScore { score: 0 | 1 | 2 | 3 | 4; label: 'Very weak' | 'Weak' | 'Fair' | 'Good' | 'Strong'; tips: string[] }

const COMMON = ['password', 'passwort', 'heslo', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess', 'separe', 'changeme', '123456', '12345678', '1234567890', 'abc123', 'trustno1']

function bitsOf(v: string): number {
  if (!v) return 0
  let pool = 0
  if (/[a-z]/.test(v)) pool += 26
  if (/[A-Z]/.test(v)) pool += 26
  if (/[0-9]/.test(v)) pool += 10
  if (/[^a-zA-Z0-9]/.test(v)) pool += 33
  const effective = Math.min(v.length, new Set(v).size * 4)
  return Math.round(effective * Math.log2(Math.max(pool, 2)))
}

export function passwordScore(pw: string, context: string[] = []): PasswordScore {
  const tips: string[] = []
  const lower = pw.toLowerCase()
  let bits = bitsOf(pw)
  if (pw.length < 10) tips.push('Use at least 10 characters')
  const common = COMMON.find((w) => lower.includes(w))
  if (common) { bits -= 30; tips.push(`Avoid common words like “${common}”`) }
  const ctx = context.flatMap((s) => s.toLowerCase().split(/[^a-z0-9]+/)).filter((s) => s.length >= 3)
  if (ctx.some((w) => lower.includes(w))) { bits -= 20; tips.push('Do not use your name or email') }
  if (/(.)\1{3,}/.test(pw) || /(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|asdf)/i.test(pw)) { bits -= 15; tips.push('Avoid repeats and sequences') }
  if (pw.length < 16 && !/[^a-zA-Z]/.test(pw)) tips.push('Add digits or symbols, or use a passphrase of four words')
  const score = (pw.length < 10 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4) as PasswordScore['score']
  return { score, label: (['Very weak', 'Weak', 'Fair', 'Good', 'Strong'] as const)[score], tips }
}
