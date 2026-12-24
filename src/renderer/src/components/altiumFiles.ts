// Altium schematic sheets and boards, drawn by DiffStation (src/main/altium) with altiumts.
export const isAltium = (path: string) => /\.(schdoc|pcbdoc)$/i.test(path)
export const isAltiumBoard = (path: string) => /\.pcbdoc$/i.test(path)
