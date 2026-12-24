// occt-import-js: OpenCASCADE's STEP, IGES and BREP readers compiled to WebAssembly (no types of its own).
declare module 'occt-import-js' {
  export interface OcctNode {
    name: string
    meshes: number[]
    children: OcctNode[]
  }
  export interface OcctMesh {
    name: string
    color?: [number, number, number]
    attributes: { position: { array: number[] }; normal?: { array: number[] } }
    index: { array: number[] }
  }
  export interface OcctResult {
    success: boolean
    root: OcctNode
    meshes: OcctMesh[]
  }
  interface OcctImport {
    ReadFile(format: 'step' | 'iges' | 'brep', content: Uint8Array, params: Record<string, unknown> | null): OcctResult
  }
  export default function occtimportjs(options?: { locateFile?: (path: string) => string }): Promise<OcctImport>
}
