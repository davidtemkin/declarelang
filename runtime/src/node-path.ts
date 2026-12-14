// node-path — a node's dotted address under a root (`app.col.opts`, `app.col.3`)
// and the node an address names. Core: scroll places key each pane by it, so a
// page restores where the user was in every build, not only one carrying the
// Inspector's bridge, whose `find` also matches a step by what a view says.

import type { Node } from "./view-types.js";
import { setAddressOf } from "./reactive.js";
import { isNode, isView, authoredNameOf as authoredName } from "./view-facts.js";

/** An unnamed child's step: its place among the views beside it, or, for a
 *  member that is no view, `$` and its place among all the children. */
export function indexStep(parent: Node, n: Node): string {
  return isView(n) ? String(parent.children.filter((c) => isView(c)).indexOf(n)) : "$" + parent.children.indexOf(n);
}

/** The dotted address of a live node under `root` — the inverse of find(). */
export function pathOf(root: Node, n: Node): string {
  const parts: string[] = [];
  let cur: Node | null = n;
  while (cur !== null && cur.parent !== null && cur !== root) {
    const m = authoredName(cur);
    parts.unshift(m ?? indexStep(cur.parent, cur));
    cur = cur.parent;
  }
  // a library's private container (`_body`) is left out where the address
  // still finds the view without it — what the program wrote, not the plumbing
  for (let i = parts.length - 2; i >= 0; i--) {
    if (!parts[i].startsWith("_")) continue;
    const shorter = [...parts.slice(0, i), ...parts.slice(i + 1)];
    if (findPath(root, ["app", ...shorter].join(".")) === n) parts.splice(i, 1);
  }
  return ["app", ...parts].join(".");
}

/** Resolve a dotted inspect path (`app.col.opts`, `app.col.3`) to the node.
 *  Returns null (never throws) on a miss — the caller owns the message. */
export function findPath(root: Node, path: string, said?: (from: Node, words: string) => Node | undefined): Node | null {
  // a step is a member's name, a child's index, or what a view says — its
  // label, its accessible name or its text (`app.seg.Two`), quoted when it
  // holds a dot or a space (`app.menu."Save As…"`)
  const segs = (path.match(/"[^"]*"|[^.]+/g) ?? []).filter((s) => s !== "");
  let cur: Node = root;
  for (let i = segs[0] === "app" ? 1 : 0; i < segs.length; i++) {
    const raw = segs[i];
    const quoted = raw.startsWith('"');
    const seg = quoted ? raw.slice(1, -1) : raw;
    // a number counts the views a person sees, in order — a list's rows, not the
    // Shortcuts or Spring it also holds; `$N` is any child by its place (a member
    // that is no view, unnamed)
    const asIndex = quoted ? undefined
      : /^\d+$/.test(seg) ? cur.children.filter((c) => isView(c))[Number(seg)]
      : /^\$\d+$/.test(seg) ? cur.children[Number(seg.slice(1))] : undefined;
    const asName = quoted ? undefined : (cur as unknown as Record<string, unknown>)[seg];
    const next = asIndex ?? (isNode(asName) ? asName as Node : undefined) ?? said?.(cur, seg);
    if (next === undefined) return null;
    cur = next;
  }
  return cur;
}

// a rule's owner by its address, for the messages that say where a rule is
setAddressOf((o) => {
  if (!isNode(o)) return null;
  let root: Node = o as Node;
  while (root.parent !== null) root = root.parent;
  return pathOf(root, o as Node);
});
