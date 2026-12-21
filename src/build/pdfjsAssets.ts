// pdf.js's data files (character maps, standard fonts, colour profiles, image decoders), served at
// /pdfjs/<folder>/<file>: from node_modules while developing, copied into the renderer build.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import type { Plugin } from 'vite'

const FOLDERS = ['cmaps', 'standard_fonts', 'iccs', 'wasm']
const TYPES: Record<string, string> = { wasm: 'application/wasm', js: 'text/javascript', icc: 'application/vnd.iccprofile' }

export function pdfjsAssets(root: string): Plugin {
  const base = join(root, 'node_modules', 'pdfjs-dist')
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/pdfjs\/([a-z_]+)\/([^/?#]+)/.exec(req.url ?? '')
        if (!m || !FOLDERS.includes(m[1]) || m[2].startsWith('quickjs')) return next()
        const file = normalize(join(base, m[1], decodeURIComponent(m[2])))
        if (!file.startsWith(join(base, m[1]) + sep)) return next()
        try {
          const body = readFileSync(file)
          res.setHeader('Content-Type', TYPES[file.split('.').pop() ?? ''] ?? 'application/octet-stream')
          res.end(body)
        } catch {
          next()
        }
      })
    },
    generateBundle() {
      for (const folder of FOLDERS) {
        for (const name of readdirSync(join(base, folder))) {
          const path = join(base, folder, name)
          if (!statSync(path).isFile()) continue
          // JavaScript inside PDFs is never run: leave its engine out.
          if (name.startsWith('quickjs')) continue
          this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${name}`, source: readFileSync(path) })
        }
      }
    }
  }
}
