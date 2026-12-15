// Applies the theme setting to the page: <html data-theme="dark|light">, which styles.css keys off.
import type { ThemeSetting } from '../../shared/api'

const THEME_KEY = 'gitdesk.theme'
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
let current: ThemeSetting = 'system'

function resolved(theme: ThemeSetting): 'dark' | 'light' {
  return theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : theme
}

function paint(): void {
  document.documentElement.dataset.theme = resolved(current)
}

export function applyTheme(theme: ThemeSetting): void {
  current = theme
  // Remembered locally too, so the next launch paints the right theme before settings load.
  localStorage.setItem(THEME_KEY, theme)
  paint()
}

/** Call once before the first render. */
export function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY)
  current = saved === 'dark' || saved === 'light' || saved === 'system' ? saved : 'system'
  paint()
  // "System" follows the OS (in Electron, also after nativeTheme.themeSource changes).
  darkQuery.addEventListener('change', paint)
}
