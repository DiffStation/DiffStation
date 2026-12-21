import { isPreview } from './webApi'

// The loading screen in index.html: fade it out and remove it once the app has loaded. In the
// desktop app it stays up for at least a second from start-up, so it shows as a loading screen
// rather than a flash; the browser preview hides it as soon as it can.
const MIN_SHOWN_MS = 1000

// Safe to call more than once (StrictMode runs the start-up effect twice).
export function hideSplash(): void {
  const el = document.getElementById('splash')
  if (!el || el.dataset.hiding) return
  el.dataset.hiding = '1'
  const wait = isPreview ? 0 : Math.max(0, MIN_SHOWN_MS - performance.now())
  setTimeout(() => {
    el.classList.add('gone')
    const remove = () => el.remove()
    el.addEventListener('transitionend', remove, { once: true })
    // No transition (reduced motion) means no transitionend.
    setTimeout(remove, 400)
  }, wait)
}
