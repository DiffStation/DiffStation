// DiffStation: KiCanvas's Project (a whole project loaded from files) isn't used here: one file is
// drawn at a time. Only what the documents ask of it is kept.
import type { KicadSch } from "../kicad/schematic";

export interface Project {
    root_schematic_page?: { document?: KicadSch | unknown } | null;
}
