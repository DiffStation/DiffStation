/** A file's kind from its name: a short badge label, a readable name and a colour (hue). */
export interface FileType {
  label: string
  name: string
  hue: number
}

type Entry = [label: string, name: string, hue: number]

const BY_EXT: Record<string, Entry> = {
  ts: ['TS', 'TypeScript', 211],
  tsx: ['TSX', 'TypeScript React', 199],
  mts: ['TS', 'TypeScript module', 211],
  cts: ['TS', 'TypeScript (CommonJS)', 211],
  js: ['JS', 'JavaScript', 50],
  jsx: ['JSX', 'JavaScript React', 190],
  mjs: ['JS', 'JavaScript module', 50],
  cjs: ['JS', 'JavaScript (CommonJS)', 50],
  json: ['{ }', 'JSON', 40],
  jsonc: ['{ }', 'JSON with comments', 40],
  json5: ['{ }', 'JSON5', 40],
  md: ['MD', 'Markdown', 205],
  mdx: ['MDX', 'MDX', 205],
  txt: ['TXT', 'Plain text', 0],
  css: ['CSS', 'CSS', 265],
  scss: ['SCSS', 'Sass', 330],
  sass: ['SASS', 'Sass', 330],
  less: ['LESS', 'Less', 230],
  html: ['HTML', 'HTML', 15],
  htm: ['HTML', 'HTML', 15],
  xml: ['XML', 'XML', 25],
  svg: ['SVG', 'SVG image', 35],
  yml: ['YML', 'YAML', 0],
  yaml: ['YML', 'YAML', 0],
  toml: ['TOML', 'TOML', 20],
  ini: ['INI', 'INI settings', 0],
  env: ['ENV', 'Environment settings', 55],
  py: ['PY', 'Python', 210],
  rb: ['RB', 'Ruby', 355],
  go: ['GO', 'Go', 190],
  rs: ['RS', 'Rust', 20],
  java: ['JAVA', 'Java', 15],
  kt: ['KT', 'Kotlin', 270],
  kts: ['KTS', 'Kotlin script', 270],
  swift: ['SWIFT', 'Swift', 15],
  c: ['C', 'C', 210],
  h: ['H', 'C header', 210],
  cpp: ['C++', 'C++', 220],
  cc: ['C++', 'C++', 220],
  hpp: ['H++', 'C++ header', 220],
  cs: ['C#', 'C#', 280],
  fs: ['F#', 'F#', 200],
  php: ['PHP', 'PHP', 240],
  lua: ['LUA', 'Lua', 235],
  dart: ['DART', 'Dart', 195],
  scala: ['SC', 'Scala', 0],
  sh: ['SH', 'Shell script', 110],
  bash: ['SH', 'Bash script', 110],
  zsh: ['SH', 'Zsh script', 110],
  fish: ['FISH', 'Fish script', 110],
  ps1: ['PS', 'PowerShell', 205],
  bat: ['BAT', 'Batch file', 110],
  cmd: ['CMD', 'Batch file', 110],
  sql: ['SQL', 'SQL', 30],
  graphql: ['GQL', 'GraphQL', 320],
  gql: ['GQL', 'GraphQL', 320],
  proto: ['PROTO', 'Protocol Buffers', 160],
  vue: ['VUE', 'Vue', 150],
  svelte: ['SV', 'Svelte', 15],
  astro: ['ASTRO', 'Astro', 280],
  r: ['R', 'R', 210],
  ipynb: ['NB', 'Jupyter notebook', 25],
  csv: ['CSV', 'CSV table', 140],
  tsv: ['TSV', 'TSV table', 140],
  lock: ['LOCK', 'Lock file', 0],
  log: ['LOG', 'Log', 0],
  diff: ['DIFF', 'Diff', 120],
  patch: ['DIFF', 'Patch', 120],
  png: ['IMG', 'PNG image', 290],
  jpg: ['IMG', 'JPEG image', 290],
  jpeg: ['IMG', 'JPEG image', 290],
  gif: ['IMG', 'GIF image', 290],
  webp: ['IMG', 'WebP image', 290],
  ico: ['ICO', 'Icon', 290],
  bmp: ['IMG', 'Bitmap image', 290],
  pdf: ['PDF', 'PDF document', 0],
  zip: ['ZIP', 'Zip archive', 30],
  gz: ['GZ', 'Gzip archive', 30],
  tar: ['TAR', 'Tar archive', 30],
  woff: ['FONT', 'Web font', 300],
  woff2: ['FONT', 'Web font', 300],
  ttf: ['FONT', 'TrueType font', 300],
  otf: ['FONT', 'OpenType font', 300],
  mp3: ['AUD', 'Audio', 170],
  wav: ['AUD', 'Audio', 170],
  mp4: ['VID', 'Video', 170],
  mov: ['VID', 'Video', 170],
  exe: ['EXE', 'Windows program', 0],
  dll: ['DLL', 'Windows library', 0],
  wasm: ['WASM', 'WebAssembly', 255],
  epro: ['EDA', 'EasyEDA Pro project', 205],
  esch: ['SCH', 'EasyEDA Pro schematic', 205],
  epcb: ['PCB', 'EasyEDA Pro board', 145],
  esym: ['SYM', 'EasyEDA Pro symbol', 205],
  efoo: ['FOOT', 'EasyEDA Pro footprint', 145],
  schdoc: ['SCH', 'Altium schematic', 205],
  pcbdoc: ['PCB', 'Altium board', 145],
  cspcbdoc: ['PCB', 'Circuit Studio board', 145],
  stp: ['3D', 'STEP model', 25],
  step: ['3D', 'STEP model', 25],
  igs: ['3D', 'IGES model', 25],
  iges: ['3D', 'IGES model', 25],
  brep: ['3D', 'BREP model', 25],
  nsh: ['NSIS', 'NSIS script', 0],
  nsi: ['NSIS', 'NSIS script', 0]
}

const BY_NAME: Record<string, Entry> = {
  dockerfile: ['DOCK', 'Dockerfile', 200],
  makefile: ['MAKE', 'Makefile', 25],
  license: ['LIC', 'License', 45],
  'license.md': ['LIC', 'License', 45],
  'license.txt': ['LIC', 'License', 45],
  '.gitignore': ['GIT', 'Git ignore rules', 10],
  '.gitattributes': ['GIT', 'Git attributes', 10],
  '.gitmodules': ['GIT', 'Git submodules', 10],
  '.editorconfig': ['CFG', 'EditorConfig', 0],
  '.npmrc': ['NPM', 'npm settings', 0],
  'package.json': ['NPM', 'npm package', 0],
  'package-lock.json': ['LOCK', 'npm lock file', 0],
  'yarn.lock': ['LOCK', 'Yarn lock file', 0],
  'pnpm-lock.yaml': ['LOCK', 'pnpm lock file', 0],
  'cargo.toml': ['RS', 'Cargo manifest', 20],
  'go.mod': ['GO', 'Go module', 190],
  'tsconfig.json': ['TS', 'TypeScript settings', 211]
}

const FALLBACK: FileType = { label: '', name: 'File', hue: 0 }
const cache = new Map<string, FileType>()

export function fileType(path: string): FileType {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const hit = cache.get(name)
  if (hit) return hit
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1) : ''
  const e = BY_NAME[name] ?? (name.startsWith('.env') ? BY_EXT.env : BY_EXT[ext]) ?? (name.startsWith('dockerfile') ? BY_NAME.dockerfile : undefined)
  const type = e ? { label: e[0], name: e[1], hue: e[2] } : ext ? { label: ext.slice(0, 4).toUpperCase(), name: `${ext.toUpperCase()} file`, hue: 0 } : FALLBACK
  if (cache.size < 5000) cache.set(name, type)
  return type
}

/** "12.3 KB" */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`
  const units = ['KB', 'MB', 'GB']
  let n = bytes / 1024
  let u = 0
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024
    u++
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[u]}`
}
