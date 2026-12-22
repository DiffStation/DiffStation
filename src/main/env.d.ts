/// <reference types="electron-vite/node" />

interface ImportMetaEnv {
  /** The GitHub OAuth App's client ID, put in at build time (see src/main/github/config.ts). */
  readonly MAIN_VITE_GITHUB_CLIENT_ID?: string
}
