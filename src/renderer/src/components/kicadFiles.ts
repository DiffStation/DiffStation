// Which files the KiCad viewer shows (kept apart so the diff can ask without loading the viewer).
export const isKicad = (path: string) => /\.kicad_(sch|pcb)$/i.test(path)
export const isKicadBoard = (path: string) => /\.kicad_pcb$/i.test(path)
