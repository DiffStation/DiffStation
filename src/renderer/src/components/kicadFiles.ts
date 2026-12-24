// Which files the KiCad viewer shows (kept apart so the diff can ask without loading the viewer).
// KiCad 4–5 schematics (.sch) are told apart from other tools' by their lines (DiffView).
export const isKicad = (path: string) => /\.kicad_(sch|pcb)$/i.test(path)
export const isKicadBoard = (path: string) => /\.kicad_pcb$/i.test(path)
