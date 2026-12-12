// The rich text's VIEW PATH — a document built from views, for a renderer whose
// text engine lays out no whole document (canvas, the Mac): prose runs become
// TextFlows (flowed by the renderer where it can, else laid out here, one Text
// per styled piece — `flowRichCanvas`), and lists, tables, quotes, code boxes and
// rules become views around them. It is also the path that spends a line budget
// (`maxLines`), block by block, as the document is built. Its own module so a DOM
// build that never names `maxLines` carries none of it (declarec's
// slim-rich-views): the DOM lays the whole document out natively (rich-doc.ts).
import { View, onDiscard } from "./view.js";
import { Constraint } from "./reactive.js";
import { BODY, C, CODEBG, CODEFAM, CODERULE, CODESIZE, PROSE, HEADINGC, HEADINGW, REWIDTH, TextFlow, base, codeBlock, codeChrome, contentWidth, enterQuote, flowView, geoEqual, geoFor, listMarker, placeX, proseBlock, tagged, relayoutEntries, richRunsOf, setRewidth, sz, tableCells, yStack, } from "./rich-text.js";
import { flowRichCanvas } from "./rich-flow.js";
export { flowRichCanvas } from "./rich-flow.js";
// THE LINE BUDGET for one build (`RichText.maxLines`). Lines are counted across
// the WHOLE document, in order, and spent while it is BUILT (layoutBlocks and
// the structural builders) — never while a flow renders, because a flow renders
// again later (a width change, an image or a face landing) when this global no
// longer describes anything. Infinity = no clamp.
let BUDGET = Infinity;
let TRUNCATED = false;
/** Open a build's budget: `maxLines` lines (0 = no clamp), nothing dropped yet. */
export function startBudget(maxLines) { BUDGET = maxLines > 0 ? maxLines : Infinity; TRUNCATED = false; }
/** Whether the build that just ran dropped anything (`RichText.truncated`). */
export function budgetTruncated() { return TRUNCATED; }
// ── views ────────────────────────────────────────────────────────────────
function rectView(width, height, fill, radius = 0) {
    const v = new View();
    v.width = width;
    v.height = height;
    v.fill = fill;
    if (radius)
        v.cornerRadius = radius;
    return v;
}
/** Render a block sequence to a list of stacked child views: consecutive
 *  paragraphs/headings coalesce into ONE native TextFlow (contiguous selection and
 *  baselines), and each list/table/quote/code/rule becomes its own reactive
 *  sub-view. The caller stacks the result with a `yStack`. */
export function layoutBlocks(blocks, width, bodyColor, ctx) {
    const out = [];
    let group = [];
    let prevProse = null; // previous prose block in this group
    let groupGeo = null; // the coalesced group's geometry
    // THE LINE BUDGET is spent here, while the document is built. Each prose block
    // is COUNTED at its content width (the measure-only pass canvas lays out by) and
    // its group allotted what is left; a group that must stop early carries that
    // count as `clampLines`. A block that begins with nothing left is not built.
    let groupTotal = 0, groupKeep = 0;
    // Flush the coalesced prose group: one TextFlow, built at its measure-capped
    // content width and offset by its alignment. An empty map ⇒ contentWidth = width
    // and placeX = 0, so this is byte-identical to the old `flowView(group, width)`.
    const flush = () => {
        if (group.length && groupGeo) {
            const cw = contentWidth(width, groupGeo);
            const v = flowView(group, cw, ctx);
            if (groupKeep < groupTotal)
                v.clampLines = groupKeep;
            v.x = placeX(width, cw, groupGeo);
            out.push({ view: v, geo: groupGeo });
        }
        group = [];
        prevProse = null;
        groupGeo = null;
        groupTotal = 0;
        groupKeep = 0;
    };
    for (const b of blocks) {
        if (BUDGET <= 0) {
            TRUNCATED = true;
            break;
        }
        if (b.t === "paragraph" || b.t === "heading") {
            const g = geoFor(b.t);
            // A geometry change within a prose run (e.g. centered headings over a
            // left-aligned column) can't share one native flow — flush and start fresh.
            if (group.length && groupGeo && !geoEqual(groupGeo, g))
                flush();
            // headings get generous space above and tight space below, so a section
            // groups with its own content instead of floating in an even column
            const gap = group.length === 0 ? 0
                : b.t === "heading" ? PROSE.headingGap[b.level - 1]
                    : prevProse === "heading" ? PROSE.headingBelow
                        : PROSE.blockGap;
            const rb = proseBlock(b, gap, bodyColor, ctx);
            if (BUDGET < Infinity) {
                const n = linesOf([rb], contentWidth(width, g));
                const k = Math.min(n, BUDGET);
                groupTotal += n;
                groupKeep += k;
                BUDGET -= n;
                if (k < n)
                    TRUNCATED = true;
            }
            group.push(rb);
            prevProse = b.t;
            groupGeo = g;
            continue;
        }
        flush();
        const g = geoFor(b.t);
        const cw = contentWidth(width, g);
        let v = null;
        switch (b.t) {
            case "list":
                v = buildList(b, cw, bodyColor, ctx);
                break;
            case "table":
                v = buildTable(b, cw, bodyColor, ctx);
                break;
            case "blockquote":
                v = buildQuote(b, cw, ctx);
                break;
            case "code":
                v = buildCode(b, cw, ctx);
                break;
            case "pre":
                v = buildPre(b, cw, bodyColor, ctx);
                break;
            case "rule":
                v = setRewidth(rectView(cw, 1, C.rule), (w) => { v.width = w; });
                break;
        }
        if (v !== null) {
            v.x = placeX(width, cw, g);
            out.push({ view: v, geo: g });
        }
    }
    flush();
    return out;
}
/** How many lines `blocks` flow to at `width` — the measure-only pass. */
function linesOf(blocks, width) {
    return flowRichCanvas(blocks, width, undefined, undefined, { measure: true }).lines;
}
/** A stacked container of `blocks` at `width` — the recursion point for a list
 *  item's body and a blockquote's content, so nested prose flows natively too. */
function buildBlocks(blocks, width, bodyColor, ctx) {
    const c = new View();
    c.width = width;
    const laid = layoutBlocks(blocks, width, bodyColor, ctx);
    for (const e of laid)
        c.$appendChild(e.view);
    c.layout = yStack(PROSE.blockGap);
    // Nested blocks (a list item's body, a quote's body) re-width by recursing.
    setRewidth(c, (w) => { c.width = w; relayoutEntries(laid, w); });
    return c;
}
/** A `<pre>` (HTMLText) — syntax-highlighted code that keeps its accent-colored
 *  runs. The mono family rides in as the flow family (a non-`mono` base style,
 *  so no inline-code chip behind each run); `<span class>` accents compose
 *  their fill on top. BARE until code chrome is set; then boxed like a fenced
 *  block, so the two render coherently. */
function buildPre(b, width, bodyColor, ctx) {
    const block = codeBlock(richRunsOf(b.inline, tagged("code", base(CODESIZE, BODY.weight, bodyColor, BODY.tracking)), CODEFAM));
    if (CODEBG === null && CODERULE === null)
        return spendLines(flowView([block], width, ctx), width);
    return buildCodeBox(block, width, ctx, true);
}
/** A fenced code block — its text in the code face and color, in a code box. */
function buildCode(b, width, ctx) {
    let codeText = b.text;
    if (BUDGET < Infinity) { // a fenced block spends one line per line of code
        const all = codeText === "" ? [""] : codeText.split("\n");
        const k = Math.min(all.length, BUDGET);
        if (k < all.length) {
            codeText = all.slice(0, k).join("\n");
            TRUNCATED = true;
        }
        BUDGET -= all.length;
    }
    return buildCodeBox(codeBlock(richRunsOf([{ t: "text", value: codeText }], tagged("code", base(CODESIZE, "normal", C.codeFg)), CODEFAM)), width, ctx, false);
}
/** A code flow spends its lines of the budget, and stops at its share. */
function spendLines(flow, width) {
    if (BUDGET < Infinity) {
        const n = linesOf(flow.content, width);
        const k = Math.min(n, BUDGET);
        if (k < n) {
            flow.clampLines = Math.max(1, k);
            TRUNCATED = true;
        }
        BUDGET -= n;
    }
    return flow;
}
/** A code box: the rounded tint (clipped, so the full-height bar is trimmed
 *  to the corner) holding a horizontal scroller that holds the code flow. The
 *  box itself does not scroll — long lines scroll while the tint and the bar
 *  stay put. The scroller carries the bottom padding as well as the lines, so
 *  an overlay scrollbar sits on the padding and never on the last line. */
function buildCodeBox(block, width, ctx, spend) {
    const ch = codeChrome();
    const flowW = width - ch.padLeft - ch.pad;
    const flow = flowView([block], flowW, ctx);
    if (spend)
        spendLines(flow, flowW);
    const box = rectView(width, 1, ch.fill, ch.radius);
    box.clip = true;
    const rule = ch.bar !== null ? rectView(ch.bar.width, 1, ch.bar.color) : null;
    if (rule !== null) {
        rule.x = 0;
        rule.y = 0;
        box.$appendChild(rule);
    }
    const scroller = new View();
    scroller.x = ch.padLeft;
    scroller.y = ch.pad;
    scroller.width = flowW;
    scroller.scrolls = "x";
    flow.x = 0;
    flow.y = 0;
    scroller.$appendChild(flow);
    box.$appendChild(scroller);
    const size = () => {
        const h = Math.max(1, flow.height + 2 * ch.pad);
        box.height = h;
        scroller.height = flow.height + ch.pad;
        if (rule !== null)
            rule.height = h;
    };
    const c = new Constraint("RichText.codeBox", () => `${flow.height}`, size, 0);
    c.run();
    onDiscard(box, () => c.dispose());
    // The box's height follows `flow.height` through the constraint above, and a
    // `pre` never re-wraps, so a width change is purely these widths.
    setRewidth(box, (w) => {
        box.width = w;
        const fw = w - ch.padLeft - ch.pad;
        scroller.width = fw;
        flow.reflow(fw);
    });
    return box;
}
/** A list — one reactive row per item: the marker in the gutter, the item's body
 *  (its own TextFlow(s), hanging-indented) beside it. The row auto-sizes to the
 *  body; the list stacks the rows. */
function buildList(b, width, bodyColor, ctx) {
    const list = new View();
    list.width = width;
    const rows = [];
    const bodyW = width - PROSE.indent;
    for (let i = 0; i < b.items.length; i++) {
        // The marker is a flow too, but it spends none of the budget: only the item's
        // BODY does (through buildBlocks). An item reached with nothing left is not
        // built at all, so a clamp never strands a bullet beside no text.
        if (BUDGET <= 0) {
            TRUNCATED = true;
            break;
        }
        const it = b.items[i];
        const marker = listMarker(b, it, i);
        const row = new View();
        row.width = width;
        // The marker is a one-run TextFlow too, so it shares the body's exact line box
        // — its baseline lines up with the item's first line with no metric fudge. It's
        // RIGHT-aligned in the gutter so it hugs the text (a small `markerGap` before
        // it), the way a browser renders a list marker — bullets and numbers sit just
        // left of the item, not stranded out at the paragraph margin.
        const mk = flowView([{ tag: "p", runs: richRunsOf([{ t: "text", value: marker }], base(BODY.size, BODY.weight, bodyColor, BODY.tracking), ctx.family), gapBefore: 0, lineHeight: ctx.lead, fontSize: sz(BODY.size), align: "right" }], PROSE.indent - PROSE.markerGap, ctx);
        mk.x = 0;
        mk.y = 0;
        const body = buildBlocks(it.blocks, bodyW, bodyColor, ctx);
        body.x = PROSE.indent;
        body.y = 0;
        row.$appendChild(mk);
        row.$appendChild(body);
        list.$appendChild(row);
        rows.push({ row, body });
    }
    // Tight vs loose (CommonMark): a tight list packs its items at `itemGap`; a
    // loose one — items separated by a blank line — gets paragraph spacing between
    // them (`blockGap`), the same air the reference gives a loose item's `<p>`.
    list.layout = yStack(b.loose ? PROSE.blockGap : PROSE.itemGap);
    setRewidth(list, (w) => {
        list.width = w;
        for (const r of rows) {
            r.row.width = w;
            REWIDTH.get(r.body)?.(w - PROSE.indent);
        }
    });
    return list;
}
/** A GFM table — even columns with per-column alignment, each cell its own
 *  TextFlow, each row auto-sizing to its tallest cell, a rule under the header. */
function buildTable(b, width, bodyColor, ctx) {
    const cols = b.header.length;
    const colW = (width - (cols - 1) * PROSE.cellGap) / cols;
    const colX = (c) => c * (colW + PROSE.cellGap);
    const table = new View();
    table.width = width;
    const laidRows = [];
    const makeRow = (cells, weight, color) => {
        const rowCells = [];
        const row = new View();
        row.width = width;
        const contents = tableCells(b, cells, weight, color, ctx).map((cell) => [cell]);
        // A row spends the lines of its TALLEST cell, once — not a share per cell.
        const cellLines = BUDGET < Infinity ? contents.map((cc) => linesOf(cc, colW)) : [];
        const rowLines = cellLines.reduce((m, n) => Math.max(m, n), 0);
        const rowKeep = BUDGET < Infinity ? Math.min(rowLines, BUDGET) : Infinity;
        if (BUDGET < Infinity) {
            BUDGET -= rowLines;
            if (rowKeep < rowLines)
                TRUNCATED = true;
        }
        for (let c = 0; c < cols; c++) {
            const cell = flowView(contents[c], colW, ctx);
            if (rowKeep < (cellLines[c] ?? 0))
                cell.clampLines = rowKeep;
            cell.x = colX(c);
            cell.y = 0;
            rowCells.push(cell);
            row.$appendChild(cell);
        }
        laidRows.push({ row, cells: rowCells });
        return row;
    };
    table.$appendChild(makeRow(b.header, HEADINGW, HEADINGC));
    const headRule = rectView(width, 1, C.rule);
    table.$appendChild(headRule);
    for (const r of b.rows) {
        if (BUDGET <= 0) {
            TRUNCATED = true;
            break;
        } // a row reached with nothing left is not built
        table.$appendChild(makeRow(r, "normal", bodyColor));
    }
    table.layout = yStack(PROSE.itemGap);
    // Column widths are arithmetic — no content measurement — so a width change is
    // a re-x and a reflow per cell. The runs are untouched.
    setRewidth(table, (w) => {
        const cw2 = (w - (cols - 1) * PROSE.cellGap) / cols;
        table.width = w;
        headRule.width = w;
        for (const lr of laidRows) {
            lr.row.width = w;
            lr.cells.forEach((cell, c) => { cell.x = c * (cw2 + PROSE.cellGap); cell.reflow(cw2); });
        }
    });
    return table;
}
/** A blockquote — its content (recursed, in the quote color) indented past a left
 *  rule that spans the content height reactively (a late re-flow lengthens it). */
function buildQuote(b, width, ctx) {
    const outer = new View();
    outer.width = width;
    enterQuote(1);
    const body = buildBlocks(b.blocks, width - PROSE.quoteIndent, C.quoteColor, ctx);
    enterQuote(-1);
    body.x = PROSE.quoteIndent;
    body.y = 0;
    const rule = rectView(3, 1, C.quoteRule);
    rule.x = 0;
    rule.y = 0;
    outer.$appendChild(rule);
    outer.$appendChild(body);
    const c = new Constraint("RichText.quoteRule", () => `${body.height}`, () => { rule.height = Math.max(1, body.height); }, 0);
    c.run();
    onDiscard(outer, () => c.dispose());
    setRewidth(outer, (w) => { outer.width = w; REWIDTH.get(body)?.(w - PROSE.quoteIndent); });
    return outer;
}
//# sourceMappingURL=rich-views.js.map