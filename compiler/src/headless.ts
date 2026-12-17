// headless — execute a compiled program to its t=0 snapshot WITHOUT a page
// (docs/system-design/capabilities.md §4). Real execution on the real runtime: buildProgram()
// (instantiate the compiled program), attach to the HeadlessBackend, write the
// ENVIRONMENT VECTOR explicitly (a browser fills it implicitly; headless makes
// it a parameter), settle(). Initialization only — constraints, replication,
// layout, state application all run; handlers, timers, and live network do
// not. The same execution tier as the unit suite, prebuild, and verify rung 4.
//
// Browser-safe by construction (the runtime graph is zero-dep), so the browser
// compiler can do everything the Node one can — the parity principle.

import * as Runtime from "../../runtime/dist/engine/instantiate.js";
import type { ProgramObject } from "../../runtime/dist/engine/instantiate.js";
// (a program's objects, as the engine answers them; `x instanceof View` asks its class chain)
const { buildProgram, settle, takeContained, App, HeadlessBackend, provideMeasurer, provideTransport, provideStreams } = Runtime;
type App = ProgramObject;
import type { Program } from "../../runtime/dist/parser.js";

/** The explicit environment vector (capabilities.md §3). The defaults are ONE
 *  canonical constant on every host — a nominal desktop viewport, light scheme
 *  — so a headless artifact never varies by who extracted it. Explicit because
 *  geometry leaks into CONTENT through responsive constraints (a compact tab
 *  renders "D" for "Day" at narrow widths): the viewport selects what the
 *  snapshot contains, so it is a visible parameter, not an accident. */
export interface Environment {
  hostWidth?: number;
  hostHeight?: number;
  dark?: boolean;
  /** Text metrics for a DOM-less host: a real 2D context for exact typography
   *  (verify §2.8 — a tools-only canvas dependency), else the deterministic
   *  approximation below is injected. In a browser, omit — the real measurer
   *  measures. */
  measurer?: CanvasRenderingContext2D;
}

export const DEFAULT_ENV = { hostWidth: 1200, hostHeight: 800, dark: false } as const;

/** A deterministic stand-in for canvas text metrics on hosts with no DOM —
 *  per-character class widths, one constant table. Enough to SETTLE any tree
 *  (auto-extents, wraps, flows all compute); geometry is approximate, and only
 *  geometry-derived content could shift vs a browser. Same inputs, same
 *  numbers, every host — determinism is the contract here, fidelity is the
 *  injectable upgrade (Environment.measurer). */
export function approximateMeasurer(): CanvasRenderingContext2D {
  let size = 16;
  let mono = false;
  let spacing = 0;
  const charWidth = (ch: string): number => {
    if (mono) return 0.6;
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x2e80) return 1.0; // CJK and wide blocks
    if ("mwMW@%".includes(ch)) return 0.85;
    if (" fijlrt.,:;!'\"`|()[]{}".includes(ch)) return 0.31;
    if (ch >= "A" && ch <= "Z") return 0.68;
    if (ch >= "0" && ch <= "9") return 0.56;
    return 0.52;
  };
  const stub = {
    set font(f: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(f);
      size = m ? parseFloat(m[1]) : 16;
      mono = /mono|courier|consolas|menlo/i.test(f);
    },
    set letterSpacing(v: string) {
      spacing = parseFloat(v) || 0;
    },
    measureText(text: string) {
      let w = 0;
      for (const ch of text) w += charWidth(ch);
      return {
        width: w * size + spacing * [...text].length,
        fontBoundingBoxAscent: 0.8 * size,
        fontBoundingBoxDescent: 0.25 * size,
        actualBoundingBoxAscent: 0.7 * size,   // the cap-height probe (optical centering)
      };
    },
  };
  return stub as unknown as CanvasRenderingContext2D;
}

export interface HeadlessOptions {
  env?: Environment;
  /** The values a host provides the app from its first evaluation. */
  provides?: Readonly<Record<string, unknown>>;
}

/** Build and settle a compiled program headlessly; returns the settled App.
 *  Instantiating leaves the program untouched, so one program settles any
 *  number of times. Callers walk the tree, then `app.discard()`. */
export function settleHeadless(program: Program, opts: HeadlessOptions = {}): App {
  return settleWith(() => buildProgram(program, { provides: opts.provides }), opts.env);
}

function settleWith(make: () => App, envOpt: Environment | undefined): App {
  const env = { ...DEFAULT_ENV, ...envOpt };
  if (envOpt?.measurer !== undefined) provideMeasurer(envOpt.measurer);
  else if (typeof document === "undefined") provideMeasurer(approximateMeasurer());
  // Network is "fixtures, or honestly absent" (capabilities.md §3) — ENFORCED,
  // not hoped: a refusing transport is installed for the settle window, so an
  // `onInit { data.fetch() }` can never INITIATE a live request during headless
  // execution (the snapshot shows `loading`; the refusal lands as `failed`
  // after it). Scoped swap-restore: the caller's process (the server extracts
  // in-process) keeps its own transport.
  const prev = provideTransport((url) =>
    Promise.reject(new Error(`network unavailable headless — ${url} (capabilities.md §3: supply fixtures)`))
  );
  // Streams refuse the same way (streams.md §4): a synchronous factory throw
  // is structural, so the source lands in status="failed" with the reason in
  // `error` / onError — by construction, never a connection, never a retry.
  const refuse = (url: string): never => {
    throw new Error(`network unavailable headless — ${url} (capabilities.md §3: supply fixtures)`);
  };
  const prevStreams = provideStreams({ eventSource: refuse, socket: refuse, request: refuse });
  try {
    takeContained();
    const app = make();
    // (a formula that threw as the program started: the page goes on past it, reporting it; a
    // headless check fails on it, as the browser's boot check does)
    const failed = takeContained();
    if (failed !== null) { app.discard(); throw failed; }
    app.$attach(new HeadlessBackend(), null);
    app.hostWidth = env.hostWidth;
    app.hostHeight = env.hostHeight;
    app.systemDark = env.dark;
    settle();
    return app;
  } finally {
    provideTransport(prev);
    provideStreams(prevStreams);
  }
}
