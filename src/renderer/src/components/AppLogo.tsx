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
      <g transform="translate(-5 0)">
        <g fill="none" strokeLinecap="round" strokeWidth="14">
          <path d="M54 74 V182" stroke="#a9b4ff" />
          <path d="M54 74 H72 A54 54 0 0 1 126 128" stroke="#5fd39a" />
          <path d="M126 128 A54 54 0 0 1 72 182 H54" stroke="#f2a65a" />
          <path d="M208 74 H170 L154 90 V112 L170 128 H192 L208 144 V166 L192 182 H154" stroke="#5fd39a" strokeLinejoin="round" />
        </g>
        <circle cx="54" cy="74" r="10" fill="#a9b4ff" />
        <circle cx="54" cy="182" r="10" fill="#a9b4ff" />
        <circle cx="126" cy="128" r="9" fill="#232838" stroke="#5fd39a" strokeWidth="6" />
        <circle cx="208" cy="74" r="10" fill="#232838" stroke="#5fd39a" strokeWidth="7" />
        <circle cx="154" cy="182" r="10" fill="#232838" stroke="#f2a65a" strokeWidth="7" />
      </g>
    </svg>
  )
}
