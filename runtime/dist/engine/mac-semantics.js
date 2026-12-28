// engine/mac-semantics — a program as assistive technology is given it on the Mac: the runtime's
// semantic tree (semantics.ts, the same one the web's annotations and `declare-look --semantics`
// read), sent to the host, which keeps an NSAccessibility element per node (Accessibility.swift),
// and the host's requests — a press, a step, a focus — carried out as the keyboard's are.
//
// NOTHING RUNS until something asks: the host says so at its first accessibility query
// (`startSemantics`). From then the tree is built after what may have changed it, at most every
// 100 ms, and sent when it differs from the last one sent. The host matches nodes by id, so an
// element lives as long as its view.
//
// A DOCUMENT'S NODES are its source's blocks, which no view stands for: they carry the document's id
// (`of`) and its surface (`flow`), whose laid-out lines say where each is; a link carries its address.
// A PROGRAM IN AN ISLAND is a program of its own: its tree goes in as a group of its name, where the
// island is, in the language it says it is in.
import { semanticTreeOf } from "../semantics.js";
import { provideAnnouncer } from "../accessibility-service.js";
import { surfaceOrigin, onMacFlush } from "../mac-backend.js";
import { Focus } from "../focus.js";
import { settle, untracked } from "../reactive.js";
import { handleOf } from "./objects.js";
import { RD } from "./host.js";
import { alive, tmplOf } from "./store.js";
import { value } from "./values.js";
import { programSet } from "./setter.js";
import { ruleComputing } from "./rules.js";
let to = null;
let app = () => null;
let last = "", timer = null;
/** The view behind each id of the last tree, and each document's own handler of its links. */
let views = new Map();
const surfaceId = (v) => RD.objectOf?.(handleOf(v))?.id ?? -1;
function shifted(n, dx, dy, seen) {
    const f = n.frame, own = n.of !== undefined ? seen.get(n.of) : n.role === "textField" || n.role === "searchBox" ? seen.get(n.id) : undefined;
    return { ...n, ...(f !== undefined ? { frame: { ...f, x: f.x + dx, y: f.y + dy } } : {}),
        // (a field's own element is the native one, where it has it)
        ...(own !== undefined ? { flow: surfaceId(own) } : {}),
        children: n.children.map((c) => shifted(c, dx, dy, seen)) };
}
/** The language a program says it is in, for the voice that reads it; undefined where it says none, and
 *  the person's own voice reads it. Said: written, computed, assigned, or given by a State (App's own
 *  default, "en", is no one's word). */
function languageOf(a) {
    const h = handleOf(a), lang = String(value(h, "language") ?? "");
    const said = tmplOf[h].written.has("language") || ruleComputing(h, "language") >= 0 || programSet(h, "language") || lang !== "en";
    return said && lang !== "" ? lang : undefined;
}
function build() {
    const now = app();
    if (now === null)
        return null;
    views = new Map();
    const of = (a, dx, dy) => {
        const t = semanticTreeOf(a);
        for (const [id, v] of t.views)
            views.set(id, v);
        const language = languageOf(a);
        return { ...shifted(t.tree, dx, dy, t.views), ...(language !== undefined ? { language } : {}) };
    };
    const top = of(now.app, 0, 0);
    for (const t of now.tenants) {
        const [x, y] = surfaceOrigin(t.surface), tree = of(t.app, x, y), size = t.app;
        top.children.push({ ...tree, role: "group", program: true, name: tree.name !== "" ? tree.name : String(size.appName ?? ""), frame: { x, y, width: size.width, height: size.height } });
    }
    return top;
}
function send() {
    timer = null;
    if (to === null)
        return;
    const t = untracked(build);
    const json = t === null ? "" : JSON.stringify(t);
    if (json === last)
        return;
    last = json;
    to.semantics(json);
}
/** Something asked: the tree goes to `host` from now on. `programs`: the window's, and those in its
 *  islands with the surfaces they are shown in. */
export function startSemantics(host, programs) {
    if (to !== null) {
        last = "";
        send();
        return;
    }
    to = host;
    app = programs;
    provideAnnouncer((text, politeness) => host.announce(text, politeness === "assertive"));
    onMacFlush(() => { if (timer === null)
        timer = setTimeout(send, 100); });
    send();
}
/** The view a request is for, if it is still there. */
function viewOf(id) {
    const v = views.get(id);
    return v !== undefined && alive(handleOf(v)) ? v : null;
}
/** A request of the platform's: what was asked is done as the keyboard does it, and settled. True: done. */
export function semanticRequest(id, action, arg = "") {
    const v = viewOf(id);
    if (v === null)
        return false;
    const m = v;
    const call = (name) => { if (typeof m[name] !== "function")
        return false; m[name](); return true; };
    let did = false;
    untracked(() => {
        const off = v.disabled === true;
        switch (action) {
            case "press":
                did = off ? false : call("press") || (v.link !== "" && follow(v, v.link));
                break;
            case "follow":
                did = follow(v, arg);
                break;
            case "increment":
                did = off ? false : call("accessibilityIncrement");
                break;
            case "decrement":
                did = off ? false : call("accessibilityDecrement");
                break;
            case "escape":
                did = call("escape");
                break;
            case "showMenu":
                did = call("accessibilityShowMenu");
                break;
            case "focus":
                Focus.focus(v);
                did = Focus.getFocus() === v;
                break;
            case "scroll":
                did = call("scrollIntoView");
                break;
        }
    });
    settle();
    return did;
}
/** A link followed: a document's own `onLink` hears its links, a view's goes to its App. */
function follow(v, href) {
    const own = v, root = v.$root;
    if (typeof own.$followLink === "function")
        own.$followLink(href);
    else if (typeof root?.followLink === "function")
        root.followLink(href, v.replace);
    else
        return false;
    return true;
}
//# sourceMappingURL=mac-semantics.js.map