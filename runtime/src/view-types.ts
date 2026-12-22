// view-types — how the modules shared by every renderer (focus, semantics, the bridge, …) name a
// program's objects. A view is its handle's object (engine/objects.ts): each attribute a property,
// each method a function, read and written by name — so the types say that much and no more.
import type { InteractionView } from "./interaction.js";

/** A program's object: its handle, its parent, and its attributes and methods by name. */
export interface Node { readonly $h: number; parent: Node | null; children: Node[]; [name: string]: any }
/** A program's view: a Node whose parent is a view, and which a press or a focus walk can reach
 *  (interaction.ts InteractionView). */
export interface View extends InteractionView { readonly $h: number; parent: View | null; children: Node[]; readonly childViews: View[]; [name: string]: any }
/** One class layer's `keyBindings` (key-bindings.md): its formula, and the `classroot` it was
 *  written against. */
export interface KeyLayer { fn: (this: unknown, parent: unknown, classroot: unknown) => unknown; croot: View | null }
