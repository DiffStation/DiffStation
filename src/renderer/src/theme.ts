// Applies the theme setting to the page: <html data-theme="dark|light|hc-dark|hc-light">, which
// styles.css keys off. "System" also follows the OS high-contrast mode (Windows contrast themes
// turn on forced colors; other systems may report prefers-contrast: more).
import { THEME_SETTINGS, type ThemeSetting } from '../../shared/api'

export type ResolvedTheme = 'dark' | 'light' | 'hc-dark' | 'hc-light'

const THEME_KEY = 'diffstation.theme'
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
const forcedQuery = window.matchMedia('(forced-colors: active)')
const contrastQuery = window.matchMedia('(prefers-contrast: more)')
let current: ThemeSetting = 'system'

export function resolveTheme(theme: ThemeSetting): ResolvedTheme {
  if (theme !== 'system') return theme
  const dark = darkQuery.matches
  if (forcedQuery.matches || contrastQuery.matches) return dark ? 'hc-dark' : 'hc-light'
  return dark ? 'dark' : 'light'
}

/** The theme painted now, for code that draws its own colours (Monaco). */
export function paintedTheme(): ResolvedTheme {
  const t = document.documentElement.dataset.theme
  return t === 'light' || t === 'hc-dark' || t === 'hc-light' ? t : 'dark'
}

export const isLightTheme = (t: ResolvedTheme = paintedTheme()) => t === 'light' || t === 'hc-light'
export const isHighContrast = (t: ResolvedTheme = paintedTheme()) => t === 'hc-dark' || t === 'hc-light'

function paint(): void {
  document.documentElement.dataset.theme = resolveTheme(current)
}

export function applyTheme(theme: ThemeSetting): void {
  current = theme
  // Remembered locally too, so the next launch paints the right theme before settings load.
  localStorage.setItem(THEME_KEY, theme)
  paint()
}

/** Call once before the first render. */
export function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY) as ThemeSetting | null
  current = saved && THEME_SETTINGS.includes(saved) ? saved : 'system'
  paint()
  // "System" follows the OS (in Electron, also after nativeTheme.themeSource changes).
  for (const q of [darkQuery, forcedQuery, contrastQuery]) q.addEventListener('change', paint)
}
