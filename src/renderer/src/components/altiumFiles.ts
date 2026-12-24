// Altium schematic sheets and boards, and Circuit Studio boards, drawn by DiffStation
// (src/main/altium) with altiumts.
export const isAltium = (path: string) => /\.(schdoc|pcbdoc|cspcbdoc)$/i.test(path)
export const isAltiumBoard = (path: string) => /\.(cs)?pcbdoc$/i.test(path)
