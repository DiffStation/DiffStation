// DiffStation's logo, the same drawing as the app icon (build/icon.svg).
export function AppLogo({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 256 256" width={size} height={size} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="app-logo-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#262b3d" />
          <stop offset="1" stopColor="#14161d" />
        </linearGradient>
      </defs>
      <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#app-logo-bg)" stroke="#3a4160" strokeWidth="4" />
      <path d="M96 96 A38 38 0 1 0 108 128" fill="none" stroke="#fff" strokeWidth="16" />
      <circle cx="96" cy="96" r="8" fill="#fff" />
      <path d="M168 84 H178 A44 44 0 0 1 178 172 H168" fill="none" stroke="#fff" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" />
      <g fill="none" strokeWidth="12" strokeLinecap="round">
        <path d="M76 128 H124" stroke="#a9b4ff" />
        <path d="M122 128 C146 128 142 84 162 84" stroke="#5fd39a" />
        <path d="M122 128 C146 128 142 172 162 172" stroke="#f2a65a" />
      </g>
      <circle cx="74" cy="128" r="11" fill="#232838" stroke="#a9b4ff" strokeWidth="8" />
      <circle cx="164" cy="84" r="11" fill="#5fd39a" />
      <circle cx="164" cy="172" r="11" fill="#f2a65a" />
    </svg>
  )
}
