// TES-767: paths that scanners try on every server to find secrets and admin tools left lying around. Separe never
// serves any of them, so a request for one is a probe: the security log records it (with the firewall module on)
// and Live traffic shows it as a warning. Matching is by prefix, case-insensitive, on the path alone.
export const SECRET_PATHS = [
  '/.env', '/.git/', '/.git', '/.svn/', '/.hg/', '/.aws/', '/.ssh/', '/.docker/', '/.kube/', '/.npmrc', '/.htpasswd', '/.htaccess', '/.DS_Store',
  '/.vscode/', '/.idea/', '/config.json', '/config.php', '/config.yml', '/configuration.php', '/settings.py', '/web.config', '/appsettings.json',
  '/phpinfo.php', '/info.php', '/server-status', '/server-info', '/actuator', '/debug/', '/console', '/_profiler', '/telescope',
  '/backup', '/backup.sql', '/dump.sql', '/database.sql', '/db.sql', '/id_rsa', '/id_ed25519', '/credentials', '/secrets',
  '/cgi-bin/', '/vendor/phpunit/', '/phpmyadmin', '/pma/', '/adminer', '/shell',
] as const

const LOWER = SECRET_PATHS.map((p) => p.toLowerCase())

/** Is this request path one of the secret paths scanners probe? */
export function isProbe(path: string): boolean {
  const p = path.toLowerCase()
  for (const s of LOWER) {
    if (p === s || (p.startsWith(s) && (s.endsWith('/') || /^[./_-]/.test(p.slice(s.length))))) return true
  }
  return false
}
