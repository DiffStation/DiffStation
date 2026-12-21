// The loading screen in index.html: fade it out and remove it once the app has loaded.
// Safe to call more than once (StrictMode runs the start-up effect twice).
export function hideSplash(): void {
  const el = document.getElementById('splash')
  if (!el || el.classList.contains('gone')) return
  el.classList.add('gone')
  const remove = () => el.remove()
  el.addEventListener('transitionend', remove, { once: true })
  // No transition (reduced motion) means no transitionend.
  setTimeout(remove, 400)
}
