// TES-377: a short device description from a user agent (browser, operating system, desktop / mobile / tablet), for
// sign-in history and sessions. A few regular expressions, no dependency; the Studio's deviceOf formats the same fields.

export interface DeviceInfo {
  browser: string
  os: string | null
  type: 'desktop' | 'mobile' | 'tablet' | 'script' | 'unknown'
}

export function deviceOf(ua: string | null | undefined): DeviceInfo {
  if (!ua) return { browser: 'Unknown', os: null, type: 'unknown' }
  const script = /curl|node|undici|python|go-http|wget|okhttp|axios|postman/i.test(ua) && !/Mozilla\//.test(ua)
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : script ? 'Script' : 'Browser'
  const os = /iPhone|iPod/.test(ua) ? 'iOS' : /iPad/.test(ua) ? 'iPadOS' : /Android/.test(ua) ? 'Android' : /CrOS/.test(ua) ? 'ChromeOS' : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : null
  const type = script ? 'script' : /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'tablet' : /Mobi|iPhone|iPod/.test(ua) ? 'mobile' : 'desktop'
  return { browser, os, type }
}
