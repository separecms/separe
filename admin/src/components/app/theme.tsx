import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

type Theme = 'system' | 'light' | 'dark'
/**
 * TES-779: the Studio's look, per person (this browser): Classic (default) or Calm (html[data-calm] in index.css).
 * TES-822: a look is a visual style only (surfaces, borders, icons, pills, density), all of it in CSS; the Studio
 * behaves the same in both, so no component reads the look to decide what to show.
 */
export type Look = 'classic' | 'calm'
/** High contrast: the calm look's contrast value (html[data-calm="high"]). */
export type Contrast = 'standard' | 'high'
interface ThemeCtx {
  theme: Theme; resolved: 'light' | 'dark'; setTheme: (t: Theme) => void
  look: Look; setLook: (l: Look) => void
  contrast: Contrast; setContrast: (c: Contrast) => void
}
const Ctx = createContext<ThemeCtx>({ theme: 'system', resolved: 'light', setTheme: () => {}, look: 'classic', setLook: () => {}, contrast: 'standard', setContrast: () => {} })
export const useTheme = () => useContext(Ctx)

/** The keys in local storage (index.html reads them before the first paint, so nothing flashes). */
export const THEME_KEY = 'separe.theme'
export const LOOK_KEY = 'separe.look'
export const CONTRAST_KEY = 'separe.contrast'
const get = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const put = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* private mode */ } }
function read(): Theme { return (get(THEME_KEY) as Theme) || 'system' }

/** html[data-calm]: "" for the calm look, "high" with high contrast; absent for Classic. */
export function applyLook(look: Look, contrast: Contrast) {
  const el = document.documentElement
  if (look === 'calm') el.setAttribute('data-calm', contrast === 'high' ? 'high' : '')
  else el.removeAttribute('data-calm')
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(read)
  const [look, setLookState] = useState<Look>(() => (get(LOOK_KEY) === 'calm' ? 'calm' : 'classic'))
  const [contrast, setContrastState] = useState<Contrast>(() => (get(CONTRAST_KEY) === 'high' ? 'high' : 'standard'))
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)')
    const on = () => setSystemDark(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  const resolved = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  useEffect(() => { document.documentElement.classList.toggle('dark', resolved === 'dark'); document.documentElement.style.colorScheme = resolved }, [resolved])
  useEffect(() => applyLook(look, contrast), [look, contrast])
  const setTheme = (t: Theme) => { setThemeState(t); put(THEME_KEY, t === 'system' ? null : t) }
  const setLook = (l: Look) => { setLookState(l); put(LOOK_KEY, l === 'calm' ? 'calm' : null) }
  const setContrast = (c: Contrast) => { setContrastState(c); put(CONTRAST_KEY, c === 'high' ? 'high' : null) }
  return <Ctx.Provider value={{ theme, resolved, setTheme, look, setLook, contrast, setContrast }}>{children}</Ctx.Provider>
}

export function ThemeToggle() {
  const { theme, resolved, setTheme } = useTheme()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Theme">{resolved === 'dark' ? <Moon /> : <Sun />}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
          <DropdownMenuRadioItem value="light"><Sun /> Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark"><Moon /> Dark</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system"><Monitor /> System</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
