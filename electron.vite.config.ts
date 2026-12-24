import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { pdfjsAssets } from './src/build/pdfjsAssets'

// The CSP is injected only into production builds: in dev, Vite's React
// refresh preamble is an inline script that a strict CSP would block.
const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://avatars.githubusercontent.com https://gravatar.com https://*.gravatar.com; font-src 'self' data:"

const injectCsp: Plugin = {
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
}

export default defineConfig({
  main: {
    // altiumts is ESM-only: bundled into the main process (loaded when an Altium file is first drawn).
    plugins: [externalizeDepsPlugin({ exclude: ['altiumts'] })],
    // Class fields as TypeScript always compiled them: KiCanvas (src/main/kicanvas) fills its objects
    // in base-class constructors, which "define" semantics would undo. As in tsconfig.node.json.
    esbuild: { tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } } }
  },
  preload: { plugins: [externalizeDepsPlugin()] },
  renderer: {
    plugins: [react(), injectCsp, pdfjsAssets(__dirname)],
    // Dev only: prepared when the dev server starts, not the first time a 3D model is opened (which
    // would reload the window).
    optimizeDeps: { include: ['three', 'three/examples/jsm/controls/OrbitControls.js', 'occt-import-js'] }
  }
})
