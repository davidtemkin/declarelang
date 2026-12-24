import type { Element, Program } from "../parser.js";
import type { Template } from "./template.js";
import type { TagClasses } from "../inline-tags.js";
import { type Handle } from "./store.js";
import "../services.js";
import "../classes/node.js";
import "../classes/view.js";
import "../classes/app.js";
/** The roots of the programs running now (tooling: RuntimeMetrics walks them). */
export declare function programRoots(): Handle[];
/** May the program `root` runs mount the program `name` in an island (Program.permittedIslands)? One it names
 *  as a literal, or in `ship [ islands ]`; any, where it ships the compiler. A live-edit channel (`__raw__`)
 *  is the host's, not the program's. */
export declare function islandPermitted(root: Handle, name: string): boolean;
/** The template of a `tag` made at run time in `root`'s program (View.createView): one per class,
 *  lowered on first use as an element with nothing written at its site. */
export declare function templateFor(tag: string, root: Handle, named?: boolean): Template;
/** The template an element parsed at run time builds (the evaluator's `Tag [ … ]`), in `root`'s
 *  program: lowered as its own source's would be. */
export declare function templateOfElement(el: Element, root: Handle): Template;
/** What a rich text in `root`'s program asks to turn a tag into a view (inline-tags.ts): the
 *  program's own view classes, their declared types, a class written as a value. */
export declare function tagClassesOf(root: Handle): TagClasses | null;
/** Build and settle `program`. `host`: the size it starts in — written before any rule runs, so
 *  its first values are its final ones (a spring snaps to where the page puts it, rather than
 *  moving there from a size of 0). Its templates are lowered here, as the page starts. */
export declare function bootProgram(program: Program, host?: {
    width: number;
    height: number;
}, prepare?: (root: Handle) => void): Promise<Handle>;
/** The same, with the kernel already loaded (or loadable at once: kernelReadySync) — main's
 *  synchronous `instantiate`, on the engine. */
export declare function bootProgramNow(program: Program, host?: {
    width: number;
    height: number;
}, prepare?: (root: Handle) => void): Handle;
