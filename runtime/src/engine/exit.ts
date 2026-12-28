// engine/exit — a view's coming and going, carried by its own animations: the view's
// `enterAnimation` and `exitAnimation` name them, and its fact `exiting` says it is leaving.
//
// Going: whatever takes a view away (its `visible` condition turning false, an `exists` or a State
// lifting, its record leaving the data) asks here first. A view that names an exit animation, in a
// running app, is HELD: it stays built, placed and drawn while that animation runs, then goes. While
// held:
//   - `exiting` is true, so its motions' targets can read it;
//   - it is inert: presses pass through (interaction.ts reads `exiting`), focus leaves it at once;
//   - it shows what it showed: the rules of what it shows are held (engine/holds.ts), except those
//     that read a motion's value or `exiting`, however far back, which keep running so the exit
//     can move;
//   - shown again (the condition turning back), it turns round as the same view.
// A hold ends when every exit animation it names is at rest, or after HOLD_CAP_MS at most.
//
// Coming: an enter animation of a view that arrives in a running app (the top of what one build
// made) starts from its attribute's declared value instead of taking its target at once; a view
// hidden at boot rests at the start until shown. Nothing enters at boot, nor rows a list fills as
// its source's data first lands, nor rows a windowed list builds as it scrolls (quietArrival).
// Either name may be chosen in a { } as it goes, null for none: with no entrance the view is simply
// there (cameAtOnce); with no exit it simply goes.
//
//   HOLDS     every view whose going is held, with what it froze
//   START     where each motion that carries its view started: where it goes back to

import { sharedClock } from "../animate.js";
import { afterSettle, beforeSettle, untracked, isSettling } from "../reactive.js";
import { tmplOf, parentOf, kids, alive, rootOf, onForget, forgetIn, BOOTED, HIDDEN, EXIT_SEAMS, going, type Handle } from "./store.js";
import { value, write, readCellsOf } from "./values.js";
import { objectOf, handleOf, callBody } from "./objects.js";
import { membersOf, arrivingTop, waitingToBuild } from "./build.js";
import { ownLayer, goesWith, allRulesOf, ruleSpecOf, ruleWhat, ruleComputing, followsDriven, behind } from "./rules.js";
import { holdRule, releaseRule } from "./holds.js";
import { RD, shown } from "./host.js";
import type { ClassDesc } from "./describe.js";
import { kernel } from "../reactive.js";

/** The longest a view is held, in ms. */
export const HOLD_CAP_MS = 2000;

const START = new Map<Handle, number>();
/** Where a motion that carries its view started (its attribute's declared value). */
export function noteStart(m: Handle, v: number): void { if (!START.has(m)) START.set(m, v); }
export function startOf(m: Handle): number | undefined { return START.get(m); }

/** The view's own animations its `enterAnimation` or `exitAnimation` names: its members, by name
 *  (bare) or as themselves (from a { }). */
function namedMotions(h: Handle, attr: "enterAnimation" | "exitAnimation"): Handle[] {
  const t = tmplOf[h];
  if (t === undefined) return [];
  // chosen in a { } whose inputs moved this step (a going begun as the settle opens): what it will
  // choose, not what it last chose
  const said = peekOf(h, attr);
  const items = Array.isArray(said) ? said : said === null || said === undefined ? [] : [said];
  if (items.length === 0) return [];
  const out: Handle[] = [];
  for (const n of items) {
    let m = -1;
    if (typeof n === "string") {
      const spec = t.members.find((s) => s.name === n);
      if (spec !== undefined) m = membersOf(h).find((k) => tmplOf[k] === spec.t) ?? -1;
    } else m = handleOf(n);
    // only the view's own: a motion elsewhere carries its own view
    // (an Animator, a Spring, or a group of them — a choreography that carries the view)
    if (m >= 0 && alive(m) && parentOf[m] === h && tmplOf[m]!.cls.family === "animator") out.push(m);
  }
  return out;
}
/** What the view exits with: the animations that hold it until they rest. */
export function exitMotionsOf(h: Handle): Handle[] { return namedMotions(h, "exitAnimation"); }
/** What the view enters with: the animations that play from their start when it arrives. */
export function enterMotionsOf(h: Handle): Handle[] { return namedMotions(h, "enterAnimation"); }
/** Is this animation one its view enters with? */
export function isEnterMotion(m: Handle): boolean { const p = parentOf[m]; return p >= 0 && enterMotionsOf(p).includes(m); }
/** Is this animation one its view enters or exits with? */
export function carriesView(m: Handle): boolean { const p = parentOf[m]; return p >= 0 && (enterMotionsOf(p).includes(m) || exitMotionsOf(p).includes(m)); }

/** The running App's first settle has closed: from here a view's coming and going moves. */
export function booted(h: Handle): boolean { return BOOTED.has(rootOf(h)); }

// ── arrivals that do not move ───────────────────────────────────────────────────────────────────
const QUIET = new Set<Handle>();
forgetIn(START, QUIET);
/** This view arrives without entering (a list's first rows, a row a windowed list builds as it
 *  scrolls): its motions start where they are going. */
export function quietArrival(h: Handle): void { QUIET.add(h); }
export function isQuietArrival(h: Handle): boolean { return QUIET.has(h); }

// ── holding ─────────────────────────────────────────────────────────────────────────────────────
interface Hold {
  began: number;
  motions: Handle[];
  /** the rules it holds, let go when it ends or turns round */
  frozen: number[];
  /** its motions are on their way (the settle that began it has closed): turned round before that,
   *  as in a handler that hides a view and shows it again, nothing has moved and nothing is to */
  begun: boolean;
  /** what to do when the hold ends (hide, or discard) */
  finish: () => void;
}
const HOLDS = new Map<Handle, Hold>();
onForget((h) => { const H = HOLDS.get(h); if (H !== undefined) { HOLDS.delete(h); for (const id of H.frozen) releaseRule(id); } });

/** Is this view's going held right now? */
export function isExiting(h: Handle): boolean { return HOLDS.has(h); }
/** The going view this one is, or goes with, or -1. */
export function exitingHolder(h: Handle): Handle {
  if (HOLDS.size === 0) return -1;
  for (let x = h; x >= 0; x = goesWith(x)) if (HOLDS.has(x)) return x;
  return -1;
}
/** Is this view, or one it is inside, going? */
export function insideExiting(h: Handle): boolean { return exitingHolder(h) >= 0; }

/** Should this view's going be held? It names an exit animation, the app is running, it is not
 *  being taken down already, and nothing it is painted inside is going (the outermost going view
 *  holds; what is inside it goes with it). Painted, not declared: a popover declared in a dialog
 *  paints in the app's layer, beside the dialog, and carries itself out; one in a window's own
 *  layer goes with the window. */
export function shouldHold(h: Handle): boolean {
  if (!alive(h) || going(h) || !booted(h)) return false;
  if (exitMotionsOf(h).length === 0) return false;
  for (let x = goesWith(h); x >= 0; x = goesWith(x)) if (HOLDS.has(x)) return false;
  return true;
}

// the seams of what is aboard only where a program uses it: a matched view's flight (match),
// focus leaving a going view (focus.ts), a hand on a motion (spring, momentum)
// (held in store.ts's EXIT_SEAMS: a module that loads before this one in an import cycle registers)
export function provideFlight(f: (h: Handle, how: "enter" | "exit") => void): void { EXIT_SEAMS.flight = f; }
export function provideLandWithin(f: (h: Handle) => void): void { EXIT_SEAMS.landWithin = f; }
export function provideFocusLeave(f: (h: Handle) => void): void { EXIT_SEAMS.leaveFocus = f; }
/** A motion class says when a hand holds one of its instances (it is not at rest then). */
export function provideHandHeld(f: (m: Handle) => boolean): void { EXIT_SEAMS.hands.push(f); }

/** `h` began to come in through its enter animation. */
export function entered(h: Handle): void { EXIT_SEAMS.flight?.(h, "enter"); }

/** A Spring or a Momentum moves by itself toward where it is going; a timed Animator is started. */
const isSpringLike = (m: Handle): boolean => typeof (tmplOf[m]!.cls.methods as Record<string, unknown>).hold === "function";
const startMotion = (m: Handle): void => {
  if (!alive(m)) return;
  // (one on its way turns round from where it is: classes/animator.ts)
  const turn = (tmplOf[m]!.cls.methods as Record<string, unknown>).$turn as ((m: Handle) => void) | undefined;
  if (turn !== undefined && value(m, "running") === true) turn(m); else (objectOf(m) as unknown as { start(): void }).start();
};
/** An entrance starts: a timed Animator at once (it stands at its `from` before a frame is drawn); a
 *  group once the settle that showed its view has closed, so what it reads as it starts (where its
 *  views are: a MatchedFlight's frames) is where they were laid out. */
export function startEntrance(m: Handle): void {
  // (queued behind the rest of the settle's close: a list's rows built this settle land their values
  // there, and a run must read the rows as placed)
  if (descendsGroup(m)) afterSettle(() => afterSettle(() => startMotion(m))); else startMotion(m);
}
const descendsGroup = (m: Handle): boolean => { for (let c = tmplOf[m]?.cls ?? null; c !== null; c = c.base) if (c.name === "AnimatorGroup") return true; return false; };

/** Hold `h`'s going: it stays while its motions run, then `finish` runs. Whoever began it turns it
 *  round (cancelExit) if the view is wanted again. */
export function beginExit(h: Handle, finish: () => void): void {
  const was = HOLDS.get(h);
  if (was !== undefined) { was.finish = finish; return; }
  const motions = exitMotionsOf(h);
  const hold: Hold = { began: sharedClock.now(), motions, frozen: [], begun: false, finish };
  HOLDS.set(h, hold);
  // inert: presses pass through at once, and focus leaves as it begins
  if (shown(h)) RD.setPointerEvents(h, "none");
  // it shows what it showed: hold what reads neither a motion nor `exiting`
  hold.frozen = freeze(h);
  write(h, "exiting", true);
  // a timed Animator runs its way out as the going begins (a Spring follows its `to`), once what
  // it reads of `exiting` (its from, its to) has settled
  afterSettle(() => {
    if (HOLDS.get(h) !== hold) return;
    hold.begun = true;
    EXIT_SEAMS.leaveFocus?.(h);
    for (const m of motions) if (!isSpringLike(m)) startMotion(m);
    // (carried only by springs that had no time to take: they have landed, and it is gone at once)
    if (motions.every((m) => isSpringLike(m) && alive(m) && Number(value(m, "duration")) < 1000 / 60 && value(m, "running") !== true)) endExit(h, hold);
  });
  sharedClock.add(CHECKER as never);
  EXIT_SEAMS.flight?.(h, "exit");
}

/** It came with no entrance (none named, or none chosen this time): it is simply there, so a
 *  motion that carried it out last time stands at its end at once. */
export function cameAtOnce(h: Handle): void {
  for (const m of exitMotionsOf(h)) {
    const attr = String(value(m, "attribute") ?? ""), to = value(m, "to");
    if (attr === "" || typeof to !== "number") continue;
    (objectOf(m) as unknown as { stop(): void }).stop();
    write(h, attr, to);
  }
}

/** It is wanted again while going: it turns round, as the same view. */
export function cancelExit(h: Handle): boolean {
  const hold = HOLDS.get(h);
  if (hold === undefined) return false;
  HOLDS.delete(h);
  for (const id of hold.frozen) releaseRule(id, true);
  if (shown(h)) RD.setPointerEvents(h, String(value(h, "pointerEvents") ?? ""));
  write(h, "exiting", false);
  // (once what each reads of `exiting`, its to and from, has settled; gone again by then, it is the
  // exit's to start)
  if (hold.begun && hold.motions.some((m) => !isSpringLike(m))) afterSettle(() => { if (alive(h) && !HOLDS.has(h)) for (const m of hold.motions) if (!isSpringLike(m)) startMotion(m); });
  return true;
}

/** End the hold now (its motions are at rest, or the cap passed). */
function endExit(h: Handle, hold: Hold): void {
  if (HOLDS.get(h) !== hold) return;
  HOLDS.delete(h);
  // its flights land while it still shows
  EXIT_SEAMS.landWithin(h);
  // gone first, then no longer going: a motion that reads `exiting` must not see its view shown
  // with its target back at present
  hold.finish();
  if (!alive(h)) return;
  if (tmplOf[h]!.goes === true && value(h, "$wantVisible") === false) write(h, "visible", false);
  write(h, "exiting", false);
  for (const id of hold.frozen) releaseRule(id, true);
  if (shown(h)) RD.setPointerEvents(h, String(value(h, "pointerEvents") ?? ""));
}

/** Attributes that say what a view does rather than how it looks: their rules keep running while the
 *  view goes (an overlay reads `restoresFocusTo` when its closing finishes, and stops taking the
 *  presses and scrolls outside it as it begins). */
const DOES = new Set(["restoresFocusTo", "focusScope", "focusable", "keyBindings", "outsidePress", "scrollBelow"]);
/** What keeps running so the view stays placed and can turn round. */
const KEEPS = new Set(["visible", "$wantVisible", "exiting", "matchKey", "identityKey"]);

/** The attributes a program's classes declare on this view (its state, which keeps running): what
 *  its class has that the nearest built-in class does not. */
function declaredBy(cls: ClassDesc): ReadonlySet<string> {
  let c = DECLARED.get(cls);
  if (c !== undefined) return c;
  let b: ClassDesc | null = cls;
  while (b !== null && b.declared) b = b.base;
  const builtIn = b?.attrs ?? {};
  c = new Set(Object.keys(cls.attrs).filter((n) => !(n in builtIn)));
  DECLARED.set(cls, c);
  return c;
}
const DECLARED = new WeakMap<ClassDesc, ReadonlySet<string>>();

/** Every rule of what `h`'s subtree shows that reads no motion's value and not `exiting`, held
 *  (returned, to let go), and its States' conditions with them. A layout's claim, a measured size,
 *  the view's own condition, any other member's rules (a motion's `to`, a watcher, a data source) and
 *  what its classes declare keep running; but what a part inside it is handed where it is used
 *  (`Roll [ n = { app.count } ]`) is what it showed, and is held. */
function freeze(h: Handle): number[] {
  const views: Handle[] = [];
  const live = new Set<number>();
  const walk = (x: Handle): void => {
    const t = tmplOf[x];
    if (t === undefined) return;
    if (t.cls.family === "view") {
      views.push(x);
      for (const c of readCellsOf(x, "exiting")) live.add(c);
    }
    // what its motions move, a group's members' included (each moves its own target, or the view)
    const motions = (owner: Handle, of: Handle): void => {
      for (const m of membersOf(of)) {
        if (!alive(m) || tmplOf[m]!.cls.family !== "animator") continue;
        if (membersOf(m).length > 0) motions(owner, m);
        const attr = String(value(m, "attribute") ?? "");
        const tv = value(m, "target"), t = tv == null ? owner : handleOf(tv);
        if (attr !== "" && t >= 0 && alive(t)) for (const c of readCellsOf(t, attr)) live.add(c);
      }
    };
    motions(x, x);
    // (a view painting elsewhere, an open popover in the app's layer, is not part of what goes)
    for (const k of kids[x]) if (k >= 0 && !ownLayer(k)) walk(k);
  };
  walk(h);
  const K = kernel();
  const out: number[] = [];
  for (const v of views) {
    const declared = declaredBy(tmplOf[v]!.cls);
    for (const id of allRulesOf(v)) {
      const spec = ruleSpecOf(id);
      if (spec === null) {
        // an internal rule: only the record a view shows freezes (its datapath)
        if (ruleWhat(id) !== "datapath" || followsDriven(K.deps(id), live)) continue;
      } else {
        if (spec.kind === "percent" || spec.kind === "align") continue;
        if (KEEPS.has(spec.attr) || DOES.has(spec.attr) || spec.attr.startsWith("$")) continue;
        // (its own state goes on; what a part inside is handed, where it is used, is what it showed)
        if (declared.has(spec.attr) && (v === h || !("outer" in spec) || spec.outer !== true)) continue;
        // reading a motion's value at any distance is the motion's: it goes on moving
        if (followsDriven(K.deps(id), live)) continue;
      }
      holdRule(id);
      out.push(id);
    }
  }
  // (and its States: one whose condition would apply or lift it now changes what it shows; one that
  // follows `exiting`, to dress the going, goes on, and one a handler applies, applies)
  for (const v of views) for (const m of membersOf(v)) {
    // (one that shows or hides the view is its own condition)
    if (!alive(m) || tmplOf[m]!.cls.family !== "state" || tmplOf[m]!.overrides.some((o) => KEEPS.has(o.attr))) continue;
    const id = ruleComputing(m, "applied");
    if (id >= 0 && !followsDriven(K.deps(id), live)) { holdRule(id); out.push(id); }
  }
  return out;
}

/** Every hold whose motions are at rest ends (back where they started, or wherever their way out
 *  took them), and one held past the cap. */
function checkHolds(now: number): void {
  for (const [h, hold] of [...HOLDS]) {
    if (!alive(h)) { HOLDS.delete(h); continue; }
    const landed = now - hold.began > 32 && hold.motions.every((m) => !alive(m) || (value(m, "running") !== true && !EXIT_SEAMS.hands.some((f) => f(m))));
    if (landed || now - hold.began >= HOLD_CAP_MS) endExit(h, hold);
  }
}
// one ticker checks every hold, once every ticker of the frame has run: a view goes in the frame
// its last motion comes to rest, whatever order the clock ticks them in
const CHECKER = {
  $tick(): boolean { return HOLDS.size > 0; },
  $afterTicks(now: number): void { checkHolds(now); },
  $rebase(delta: number): void { for (const h of HOLDS.values()) h.began += delta; },
};

// ── arriving and being shown ────────────────────────────────────────────────────────────────────

/** Is view `h` arriving in a running app as the top of what arrived? (A view built with its parent
 *  comes along with it, not on its own; a quiet arrival does not move.) */
export function arriving(h: Handle): boolean { return booted(h) && !QUIET.has(h) && (arrivingTop(h) || FIRST_SHOWN.has(h)); }
/** The views waiting to be built (buildWhenShown) whose own `visible` turned true in this settle: each
 *  is built as it arrives. (One built because the page around it was shown came with the page.) */
const FIRST_SHOWN = new Set<Handle>();
/** `h` arrived on its own, waiting to be built: what it holds, its entrance too, arrives with it. (Until
 *  the step after its own close's: what a list, an `exists` or a State made is shown, and built, in it.) */
function arrivedWaiting(h: Handle): void { FIRST_SHOWN.add(h); afterSettle(() => afterSettle(() => FIRST_SHOWN.delete(h))); }
EXIT_SEAMS.arrivedWaiting = arrivedWaiting;
forgetIn(FIRST_SHOWN);

// a Spring that carries its view in, asked to play from its start (classes/spring.ts): `again`, its
// view was hidden and is shown; else only one waiting at its start since it was built hidden plays
export function provideSpringShown(f: (m: Handle, again: boolean) => void): void { EXIT_SEAMS.springShown = f; }

/** View `h`'s `visible` was put (classes/view.ts): hidden, it is noted; shown again in a running
 *  app, it enters through its enter animations from their start, or — with none — is simply there. */
export function visibleTurned(h: Handle, on: boolean): void {
  // (one that was not hidden itself comes with the page around it)
  if (on && HIDDEN.has(h) && waitingToBuild(h)) arrivedWaiting(h);
  if (!on) { HIDDEN.add(h); return; }
  const again = HIDDEN.delete(h);
  if (HOLDS.has(h)) return;
  const ms = enterMotionsOf(h);
  if (!booted(h)) { for (const m of ms) if (isSpringLike(m)) EXIT_SEAMS.springShown?.(m, false); return; }
  if (!again) { for (const m of ms) if (isSpringLike(m)) EXIT_SEAMS.springShown?.(m, false); return; }
  for (const m of ms) { if (isSpringLike(m)) EXIT_SEAMS.springShown?.(m, true); else startEntrance(m); }
  if (ms.length > 0) entered(h); else cameAtOnce(h);
}

/** `$wantVisible` turned: false on a view that should be held begins its going; true while it goes,
 *  it turns round. */
export function wantVisible(h: Handle): void {
  // (assigned by a handler: judged as the settle it opens begins, by where its writes left it, so what
  // it shows is held before any of it changes, and hidden and shown again in one handler is no turn)
  if (!isSettling() && WANT.has(h)) { ASSIGNED.add(h); watchOpening(); return; }
  turnWish(h);
}
function turnWish(h: Handle): void {
  const want = value(h, "$wantVisible") !== false;
  // (a put again of the same wish is no turn: a view realized, a rule let go; nor is the first,
  // as the view is built: one built hidden in a running app — a page of a screen that has just
  // come — has not gone, and must not play its exit)
  const prev = WANT.get(h);
  if (prev === want) return;
  WANT.set(h, want);
  // (nor is anything before the settle that builds it has closed: createView's props, the handler that made it)
  if (prev === undefined) { NEW.add(h); afterSettle(() => { NEW.delete(h); }); return; }
  if (NEW.has(h)) return;
  if (want) { if (HOLDS.has(h)) cancelExit(h); return; }
  if (!HOLDS.has(h) && shouldHold(h)) beginExit(h, () => { /* `exiting` turning false hides it */ });
}
const WANT = new Map<Handle, boolean>();
/** The views whose wish a handler assigned since the last settle. */
const ASSIGNED = new Set<Handle>();
/** The views built since the last settle closed. */
const NEW = new Set<Handle>();
forgetIn(WANT, ASSIGNED, NEW);

/** What `h`'s `attr` is, or will be: a rule of its own that is behind answers what it computes now
 *  (behind at any distance: its condition may be a formula over a formula). */
function peekOf(h: Handle, attr: string): unknown {
  const id = ruleComputing(h, attr), spec = id >= 0 ? ruleSpecOf(id) : null;
  if (spec === null || spec.kind !== "body" || !behind(id)) return value(h, attr, false);
  try { return untracked(() => callBody(spec.fn, h, spec.outer)); } catch { return value(h, attr, false); }
}

// ── going in the step that changes what it shows ────────────────────────────────────────────────
// A condition that turns false in the same step as what its view shows (`visible = { app.sel != "" }`
// beside `text = { app.sel }`) is seen as the settle opens, before any rule runs: the view's going
// begins first, so the rules of what it shows are held with what they showed.

/** The conditions watched: a view's `$wantVisible`, or a State's `applied` (with `views`, the
 *  children it would take away). */
const WATCHED = new Map<Handle, { goes: () => boolean; views: () => readonly Handle[] }>();
forgetIn(WATCHED);
let opened = false;

/** Watch `h`'s condition `attr` (a rule of its own) as each settle opens: about to turn false, each
 *  of `views()` that should be held begins its going. */
export function watchGoing(h: Handle, attr: string, views: () => readonly Handle[]): void {
  watchWhen(h, () => value(h, attr, false) !== false && peekOf(h, attr) === false, views);
}
/** Watch `h`'s identity (`identityKey`, a rule of its own) as each settle opens: about to change, `h`
 *  (which a new view will take the place of) begins its going. */
export function watchIdentity(h: Handle): void {
  watchWhen(h, () => !Object.is(peekOf(h, "identityKey"), value(h, "identityKey", false)), () => [h]);
}
function watchWhen(h: Handle, goes: () => boolean, views: () => readonly Handle[]): void {
  WATCHED.set(h, { goes, views });
  watchOpening();
}
function watchOpening(): void { if (!opened) { opened = true; beforeSettle(openingCheck); } }
let checking = false;
function openingCheck(): void {
  // (a peek reads as a handler does, and a read may settle first: that settle opens here again)
  if (checking) return;
  checking = true;
  try {
    for (const h of ASSIGNED) { ASSIGNED.delete(h); if (alive(h)) turnWish(h); }
    for (const [h, w] of WATCHED) {
      if (!alive(h) || HOLDS.has(h) || !w.goes()) continue;
      for (const v of w.views()) if (!HOLDS.has(v) && !NEW.has(v) && shouldHold(v)) beginExit(v, () => {});
    }
  } finally { checking = false; }
}

/** Does template `t` name an exit animation (only such a view's going is ever held)? */
export function namesExit(t: { values: Record<string, unknown>; rules: readonly { attr: string }[] }): boolean {
  return t.values.exitAnimation != null || t.rules.some((r) => r.attr === "exitAnimation");
}

