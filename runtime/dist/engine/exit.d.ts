import { type Handle } from "./store.js";
/** The longest a view is held, in ms. */
export declare const HOLD_CAP_MS = 2000;
/** Where a motion that carries its view started (its attribute's declared value). */
export declare function noteStart(m: Handle, v: number): void;
export declare function startOf(m: Handle): number | undefined;
/** What the view exits with: the animations that hold it until they rest. */
export declare function exitMotionsOf(h: Handle): Handle[];
/** What the view enters with: the animations that play from their start when it arrives. */
export declare function enterMotionsOf(h: Handle): Handle[];
/** Is this animation one its view enters with? */
export declare function isEnterMotion(m: Handle): boolean;
/** Is this animation one its view enters or exits with? */
export declare function carriesView(m: Handle): boolean;
/** The running App's first settle has closed: from here a view's coming and going moves. */
export declare function booted(h: Handle): boolean;
/** This view arrives without entering (a list's first rows, a row a windowed list builds as it
 *  scrolls): its motions start where they are going. */
export declare function quietArrival(h: Handle): void;
export declare function isQuietArrival(h: Handle): boolean;
/** Is this view's going held right now? */
export declare function isExiting(h: Handle): boolean;
/** The going view this one is, or goes with, or -1. */
export declare function exitingHolder(h: Handle): Handle;
/** Is this view, or one it is inside, going? */
export declare function insideExiting(h: Handle): boolean;
/** Should this view's going be held? It names an exit animation, the app is running, it is not
 *  being taken down already, and nothing it is painted inside is going (the outermost going view
 *  holds; what is inside it goes with it). Painted, not declared: a popover declared in a dialog
 *  paints in the app's layer, beside the dialog, and carries itself out; one in a window's own
 *  layer goes with the window. */
export declare function shouldHold(h: Handle): boolean;
export declare function provideFlight(f: (h: Handle, how: "enter" | "exit") => void): void;
export declare function provideLandWithin(f: (h: Handle) => void): void;
export declare function provideFocusLeave(f: (h: Handle) => void): void;
/** A motion class says when a hand holds one of its instances (it is not at rest then). */
export declare function provideHandHeld(f: (m: Handle) => boolean): void;
/** `h` began to come in through its enter animation. */
export declare function entered(h: Handle): void;
/** An entrance starts: a timed Animator at once (it stands at its `from` before a frame is drawn); a
 *  group once the settle that showed its view has closed, so what it reads as it starts (where its
 *  views are: a MatchedFlight's frames) is where they were laid out. */
export declare function startEntrance(m: Handle): void;
/** Hold `h`'s going: it stays while its motions run, then `finish` runs. Whoever began it turns it
 *  round (cancelExit) if the view is wanted again. */
export declare function beginExit(h: Handle, finish: () => void): void;
/** It came with no entrance (none named, or none chosen this time): it is simply there, so a
 *  motion that carried it out last time stands at its end at once. */
export declare function cameAtOnce(h: Handle): void;
/** It is wanted again while going: it turns round, as the same view. */
export declare function cancelExit(h: Handle): boolean;
/** Is view `h` arriving in a running app as the top of what arrived? (A view built with its parent
 *  comes along with it, not on its own; a quiet arrival does not move.) */
export declare function arriving(h: Handle): boolean;
export declare function provideSpringShown(f: (m: Handle, again: boolean) => void): void;
/** View `h`'s `visible` was put (classes/view.ts): hidden, it is noted; shown again in a running
 *  app, it enters through its enter animations from their start, or — with none — is simply there. */
export declare function visibleTurned(h: Handle, on: boolean): void;
/** `$wantVisible` turned: false on a view that should be held begins its going; true while it goes,
 *  it turns round. */
export declare function wantVisible(h: Handle): void;
/** Watch `h`'s condition `attr` (a rule of its own) as each settle opens: about to turn false, each
 *  of `views()` that should be held begins its going. */
export declare function watchGoing(h: Handle, attr: string, views: () => readonly Handle[]): void;
/** Watch `h`'s identity (`identityKey`, a rule of its own) as each settle opens: about to change, `h`
 *  (which a new view will take the place of) begins its going. */
export declare function watchIdentity(h: Handle): void;
/** Does template `t` name an exit animation (only such a view's going is ever held)? */
export declare function namesExit(t: {
    values: Record<string, unknown>;
    rules: readonly {
        attr: string;
    }[];
}): boolean;
