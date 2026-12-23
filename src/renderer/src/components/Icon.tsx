/**
 * DiffStation's own line icons: 16×16 outlines drawn with the current text colour, so they follow
 * every theme (forced colours included). Purely decorative: give the button a label.
 */
const PATHS = {
  undo: 'M5.5 3.5 2.5 6.5l3 3M2.5 6.5h7a4 4 0 0 1 0 8h-3',
  redo: 'M10.5 3.5l3 3-3 3M13.5 6.5h-7a4 4 0 0 0 0 8h3',
  fetch: 'M3.5 9.5a3 3 0 0 1 .6-5.9A4 4 0 0 1 11.9 4a2.8 2.8 0 0 1 .6 5.5M8 7v7M5.5 11.5 8 14l2.5-2.5',
  pull: 'M8 2v8.5M4.5 7 8 10.5 11.5 7M3 13.5h10',
  push: 'M8 13V4.5M4.5 8 8 4.5 11.5 8M3 2.5h10',
  branch: 'M5 2.5v11M5 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11 6.5c0 3-6 2.5-6 5',
  stash: 'M2.5 5.5h11v8h-11zM1.5 2.5h13v3h-13zM6 8.5h4',
  pop: 'M2.5 7.5v6h11v-6M8 10.5V2M5.5 4.5 8 2l2.5 2.5',
  terminal: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8 10.5h3.5',
  settings:
    'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4ZM6.9 1.5h2.2l.4 1.8 1.2.7 1.8-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.8-.6-1.2.7-.4 1.8H6.9l-.4-1.8-1.2-.7-1.8.6-1.1-1.9L3.8 8.7V7.3L2.4 6.1l1.1-1.9 1.8.6 1.2-.7z',
  command: 'M6.5 6.5h3v3h-3zM6.5 6.5V4.5a2 2 0 1 0-2 2h2M9.5 6.5V4.5a2 2 0 1 1 2 2h-2M6.5 9.5v2a2 2 0 1 1-2-2h2M9.5 9.5v2a2 2 0 1 0 2-2h-2',
  plus: 'M8 3v10M3 8h10',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  chevron: 'M6 4l4 4-4 4',
  folder: 'M1.5 4V13h13V5.5H7.5L6 4z',
  repo: 'M3.5 2h9v11h-9zM3.5 11h9M6 2v6.5l1.25-1 1.25 1V2',
  tag: 'M2 2.5h5.5L14 9l-5 5-6.5-6.5zM5 5.5h.01',
  key: 'M5.5 12.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM7.6 7.4 13.5 1.5M11 4l2 2M9.5 5.5l1.5 1.5',
  server: 'M2.5 2.5h11v4.5h-11zM2.5 9h11v4.5h-11zM5 4.75h.01M5 11.25h.01M8 4.75h3M8 11.25h3',
  cloud: 'M4.5 12.5a3 3 0 0 1-.4-6A4 4 0 0 1 11.9 6a3 3 0 0 1 .1 6.5z',
  graph: 'M4 2v12M4 5.5c0 2.5 8 1.5 8 4.5v4M4 5.5a1.5 1.5 0 1 0 0-.01M12 10a1.5 1.5 0 1 0 0 .01',
  changes: 'M3 2h7l3 3v9H3zM8 6.5v4M6 8.5h4M6 12h4',
  files: 'M2.5 2h6l2 2h3v10h-11zM5 7.5h6M5 10h4',
  compare: 'M4 2v9M4 11a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM12 14V5M12 5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM7 4.5h3.5M9 3l1.5 1.5L9 6M9 11.5H5.5M7 10l-1.5 1.5L7 13',
  pull_request: 'M4.5 2.5v11M4.5 4a1.5 1.5 0 1 0 0-3M11.5 13.5v-7a2 2 0 0 0-2-2H7M8.5 3 7 4.5 8.5 6M11.5 15a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  issue: 'M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM8 5v3.5M8 11h.01',
  back: 'M10 3.5 5.5 8l4.5 4.5',
  close: 'M4 4l8 8M12 4l-8 8',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
  cherry: 'M5 13.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM11.5 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM5 8.5C6 5 8 3 11 2.5M11.5 7c-.5-2-.5-3.5-.5-4.5',
  revert: 'M3 8a5 5 0 1 0 1.5-3.5M3 2.5v3h3',
  reset: 'M8 2v6M4 8a4 4 0 1 0 8 0M2.5 13.5h11',
  'plus-box': 'M3.5 3.5h9v9h-9zM5.5 8h5M8 5.5v5',
  'minus-box': 'M3.5 3.5h9v9h-9zM5.5 8h5',
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  tree: 'M2.5 2.5h4M4 2.5v10h3M4 7.5h3M9 7.5h4.5M9 12.5h4.5M8.5 2.5h5',
  patch: 'M4 1.5h5.5L12.5 4.5v10h-8.5zM9.5 1.5v3h3M6.5 8.5h3M8 7v3M6.5 12h3'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`icon-svg ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
