export declare const SLOW: ReadonlySet<string>;
/** DECLARE_HEADLESS=page (or `globalThis.__declareHeadless = "page"`): a headless renderer behaves as
 *  a page's — a view marked buildWhenShown waits until it is shown, its formulas with it — so a test
 *  runs the paths the page runs, without a browser. (Headless by default builds everything at once:
 *  static extraction wants the whole tree.) A development switch, as SLOW is. */
export declare const HEADLESS_AS_PAGE: boolean;
