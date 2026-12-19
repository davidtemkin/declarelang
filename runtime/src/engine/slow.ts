// engine/slow — the engine's shortcuts, off by name (a switch for developing the runtime).
//
// The engine skips work the plain path does every time: a view marked buildWhenShown is built, and
// its rules first run, when it is first shown ("wait"), a child's template is lowered when it is
// first built ("lazy"), a renderer clones a row's elements from a kept recipe ("recipe"), and where an
// attribute is read from is worked out once per template ("plan"). Each must answer exactly as the
// plain path would. DECLARE_SLOW (Node) or `globalThis.__declareSlow` (a page, set before the runtime
// loads) names the shortcuts to leave off — "wait,lazy,recipe,plan", or "all" — so a program run
// both ways can be compared state for state
// (test/shortcuts-differential.test.mjs). Present in a plain `tsc` build (the tests') and a
// development build; every shipping bundle defines the flag false, and the switch reads as empty.

const NAMES = ["wait", "lazy", "recipe", "plan"];
export const SLOW: ReadonlySet<string> = (typeof __DECLARE_DEV_SWITCHES__ === "undefined" || __DECLARE_DEV_SWITCHES__)
  ? (() => {
    const raw = (globalThis as { __declareSlow?: string }).__declareSlow
      ?? (typeof process !== "undefined" ? (process as { env?: Record<string, string | undefined> }).env?.DECLARE_SLOW : undefined) ?? "";
    const names = raw.split(",").map((s) => s.trim()).filter((s) => s !== "");
    return new Set(names.includes("all") ? NAMES : names);
  })()
  : new Set<string>();

/** DECLARE_HEADLESS=page (or `globalThis.__declareHeadless = "page"`): a headless renderer behaves as
 *  a page's — a view marked buildWhenShown waits until it is shown, its formulas with it — so a test
 *  runs the paths the page runs, without a browser. (Headless by default builds everything at once:
 *  static extraction wants the whole tree.) A development switch, as SLOW is. */
export const HEADLESS_AS_PAGE: boolean = (typeof __DECLARE_DEV_SWITCHES__ === "undefined" || __DECLARE_DEV_SWITCHES__)
  && ((globalThis as { __declareHeadless?: string }).__declareHeadless
    ?? (typeof process !== "undefined" ? (process as { env?: Record<string, string | undefined> }).env?.DECLARE_HEADLESS : undefined)) === "page";
