// editable-dom — a text field's native element on the DOM: the <input> or <textarea> a field view
// holds (NativeText's), kept to its spec (backend.ts EditableSpec).
//
// One EditBox per field: its element, made on the first spec and remade when the field turns
// multi-line (an <input> becomes a <textarea>, focus carried across), and the spec it was last
// given — each property written only when it differs from that one. The person's typing is checked
// and reported through the spec's callbacks (editable-input.ts), as are focus, Return and the
// selection.
import { wireEditableInput, setEditableValue, applyEditableText, applyCaret } from "./editable-input.js";
import { watchSelection } from "./edit-selection.js";
import { applyPurpose } from "./purpose.js";
import { insetCss, colorToCss } from "./value.js";
import { effectiveFamily, fontMetrics, fontString, cssWeight } from "./measure.js";
import { onFontsLoaded } from "./face-table.js";
/** True while a field's element is replaced in place, its focus carried across: neither the old
 *  element's blur nor the new one's focus is the person's. */
let SWAPPING = false;
/** The placeholder's color: a style only a sheet can say, so one rule reads it from the field. */
export function applyPlaceholderColor(el, color) {
    if (color === null || color === undefined) {
        delete el.dataset.declarePlaceholder;
        el.style.removeProperty("--declare-placeholder");
        return;
    }
    const doc = el.ownerDocument;
    if (!PLACEHOLDER_RULED.has(doc)) {
        PLACEHOLDER_RULED.add(doc);
        const s = doc.createElement("style");
        s.textContent = "[data-declare-placeholder]::placeholder{color:var(--declare-placeholder);opacity:1}";
        doc.head.appendChild(s);
    }
    el.dataset.declarePlaceholder = "";
    el.style.setProperty("--declare-placeholder", colorToCss(color));
}
const PLACEHOLDER_RULED = new WeakSet();
export class EditBox {
    holder;
    moving;
    pointerOff;
    el = null;
    spec = null;
    /** `holder`: the view's element the field fills. `moving`: a move of the view in progress (a
     *  blur it causes is not the person leaving). `pointerOff`: the view takes no pointer. */
    constructor(holder, moving, pointerOff) {
        this.holder = holder;
        this.moving = moving;
        this.pointerOff = pointerOff;
    }
    /** The field as `spec` says (null: no field). `fill`: the view's fill (the platform's own chrome
     *  in the field follows its lightness). */
    set(spec, fill) {
        if (spec === null) {
            this.el?.remove();
            this.el = null;
            this.spec = null;
            return;
        }
        const tag = spec.multiline ? "textarea" : "input";
        let el = this.el;
        const fresh = el === null || el.tagName.toLowerCase() !== tag;
        // an input swapped for a textarea while it holds focus: not the person leaving the field
        const hadFocus = fresh && el !== null && document.activeElement === el;
        if (fresh) {
            if (hadFocus)
                SWAPPING = true;
            try {
                el?.remove();
            }
            finally {
                SWAPPING = false;
            }
            el = this.make(tag);
            this.holder.appendChild(el);
            this.el = el;
            if (hadFocus) {
                SWAPPING = true;
                try {
                    el.focus({ preventScroll: true });
                }
                finally {
                    SWAPPING = false;
                }
            }
        }
        // a new element has none of the previous spec's properties: everything is applied to it
        const prev = fresh ? null : this.spec;
        this.spec = spec;
        setEditableValue(el, spec.value); // only when it differs, never mid-composition, the caret kept
        if (prev === null || prev.spellcheck !== spec.spellcheck || prev.purpose !== spec.purpose || prev.concealed !== spec.concealed || prev.enterHint !== spec.enterHint)
            applyPurpose(el, spec.purpose, spec.concealed, spec.spellcheck, spec.enterHint ?? "");
        if (prev === null || insetCss(prev.padding) !== insetCss(spec.padding))
            el.style.padding = insetCss(spec.padding);
        if (prev === null || prev.caret !== spec.caret)
            applyCaret(el, spec.caret !== false);
        // no wrap: one line per line, scrolled sideways (a textarea's own `wrap = off`)
        if (el instanceof HTMLTextAreaElement && (prev === null || prev.wrap !== spec.wrap)) {
            el.wrap = spec.wrap ? "soft" : "off";
            el.style.whiteSpace = spec.wrap ? "pre-wrap" : "pre";
            el.style.overflow = "auto";
        }
        if (prev === null || prev.placeholder !== spec.placeholder)
            el.placeholder = spec.placeholder;
        if (prev === null || prev.placeholderColor !== spec.placeholderColor)
            applyPlaceholderColor(el, spec.placeholderColor);
        if (prev === null || (prev.disabled === true) !== (spec.disabled === true))
            el.disabled = spec.disabled === true;
        if (prev === null || !editStyleEq(prev.style, spec.style))
            applyEditStyle(el, spec.style);
        applyEditScheme(el, fill);
    }
    make(tag) {
        const el = document.createElement(tag);
        const s = el.style;
        // filling the view's box, transparent so its own paint shows through; no native chrome
        s.position = "absolute";
        s.left = "0";
        s.top = "0";
        s.width = "100%";
        s.height = "100%";
        s.margin = "0";
        s.padding = "0";
        s.border = "0";
        s.boxSizing = "border-box";
        s.background = "transparent";
        s.outline = "none";
        // a field opts back into selection (the page turned it off)
        s.userSelect = "text";
        s.webkitUserSelect = "text";
        s.touchAction = "auto";
        s.resize = "none";
        s.pointerEvents = this.pointerOff() ? "none" : "auto";
        // what the person does to the text: checked before it lands where the platform says
        // beforehand, reported after it lands either way (editable-input.ts)
        wireEditableInput(el, () => this.spec);
        el.addEventListener("focus", () => { if (!SWAPPING)
            this.spec?.onFocus(); });
        el.addEventListener("blur", () => { if (!this.moving() && !SWAPPING)
            this.spec?.onBlur(); });
        watchSelection(el, (a, b) => this.spec?.onSelect?.(a, b));
        el.addEventListener("keydown", (e) => {
            const k = e;
            if (k.key !== "Enter" || k.isComposing)
                return;
            if (this.spec?.multiline !== true) {
                this.spec?.onEnter?.();
                return;
            }
            // a multi-line field that submits on Return: Shift-Return is the line break
            if (this.spec.enterSubmits === true && !k.shiftKey) {
                k.preventDefault();
                this.spec.onEnter?.();
            }
        });
        return el;
    }
    /** Text applied as one undoable edit (a change `admit` refused after it landed goes back). */
    text(t) { if (this.el !== null)
        applyEditableText(this.el, t); }
    /** The caret or a selection. A collapsed one at either end brings that end into view. */
    select(start, end) {
        const el = this.el;
        if (el === null)
            return;
        const len = el.value.length;
        const s = Math.max(0, Math.min(len, start)), e = Math.max(0, Math.min(len, end));
        try {
            el.setSelectionRange(s, e, "forward");
        }
        catch {
            return;
        } // input types without selection
        if (s === e) {
            if (e <= 0) {
                el.scrollTop = 0;
                el.scrollLeft = 0;
            }
            else if (e >= len)
                el.scrollTop = el.scrollHeight;
        }
    }
    /** The character offset where a press at (x, y) in the holder's frame would put the caret: the
     *  platform's own answer, which knows the field's text layout, wrapping and scroll. -1: none. */
    offsetAt(x, y) { return textOffsetAtPoint(this.el, this.holder, x, y); }
    /** The field takes the platform's focus (the caret), or gives it up. */
    activate(on) {
        if (this.el === null)
            return;
        if (on)
            this.el.focus({ preventScroll: true });
        else
            this.el.blur();
    }
    /** The view's fill changed: the platform's own chrome in the field follows. */
    fill(f) { if (this.el !== null)
        applyEditScheme(this.el, f); }
    /** The view's pointer setting changed. */
    pointer(off) { if (this.el !== null)
        this.el.style.pointerEvents = off ? "none" : "auto"; }
}
/** Equal on exactly what applyEditStyle writes (the spec is rebuilt on every push). */
function editStyleEq(a, b) {
    return a.fontFamily === b.fontFamily && a.fontSize === b.fontSize && a.fontWeight === b.fontWeight && a.letterSpacing === b.letterSpacing &&
        a.color === b.color && a.align === b.align && a.italic === b.italic;
}
/** The field's text in the view's face, at the metrics the measurer uses (the caret and glyphs sit
 *  where a painted run of the same text would). */
function applyEditStyle(el, st) {
    const s = el.style;
    // the EFFECTIVE family (OpenType figures ride the family name: font-features.ts)
    s.fontFamily = effectiveFamily(st);
    s.fontSize = st.fontSize + "px";
    s.fontWeight = cssWeight(st.fontWeight);
    s.letterSpacing = st.letterSpacing === 0 ? "normal" : st.letterSpacing + "px";
    s.color = colorToCss(st.color);
    s.textAlign = st.align ?? "left";
    s.direction = st.direction ?? "";
    s.fontStyle = st.italic === true ? "italic" : "normal";
    const m = fontMetrics(fontString(st));
    s.lineHeight = m.ascent + m.descent + "px";
    EDIT_STYLE.set(el, st);
}
/** Each field's style: its line height is its font's own, so a face that lands later restyles it. */
const EDIT_STYLE = new WeakMap();
onFontsLoaded(() => {
    // (after the measurer has heard the face: its listeners run before its generation moves)
    queueMicrotask(() => {
        if (typeof document === "undefined")
            return;
        const els = document.querySelectorAll("textarea, input, [contenteditable]");
        for (let i = 0; i < els.length; i++) {
            const st = EDIT_STYLE.get(els[i]);
            if (st === undefined)
                continue;
            const m = fontMetrics(fontString(st)), lh = m.ascent + m.descent + "px";
            if (els[i].style.lineHeight !== lh)
                els[i].style.lineHeight = lh;
        }
    });
});
/** Perceived lightness of a solid color, 0 (black) → 1 (white): sRGB relative luminance. */
export function luminanceOf(c) {
    const ch = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * ch((c >> 16) & 0xFF) + 0.7152 * ch((c >> 8) & 0xFF) + 0.0722 * ch(c & 0xFF);
}
/** The platform's own chrome in the field (its scrollbar, selection, placeholder, autofill) follows
 *  the lightness of the box it sits on: the view's fill. A gradient or no fill keeps its default. */
const EDIT_SCHEME_FILL = new WeakMap();
function applyEditScheme(el, fill) {
    if (EDIT_SCHEME_FILL.get(el) === fill)
        return;
    EDIT_SCHEME_FILL.set(el, fill);
    if (fill === null || typeof fill !== "number") {
        el.style.colorScheme = "";
        return;
    }
    el.style.colorScheme = luminanceOf(fill) < 0.4 ? "dark" : "light";
}
/** The character offset in `el` at (x, y) in `holder`'s frame, by the platform's caret-at-point
 *  (caretPositionFromPoint, or WebKit's caretRangeFromPoint): -1 when it lands elsewhere or the
 *  platform has neither. */
export function textOffsetAtPoint(el, holder, x, y) {
    if (el === null || typeof document === "undefined")
        return -1;
    const r = holder.getBoundingClientRect();
    const cx = r.left + x, cy = r.top + y;
    const d = document;
    // (the field takes no pointer while it is not being edited: hit-testing must find it)
    const pe = el.style.pointerEvents;
    el.style.pointerEvents = "auto";
    try {
        if (typeof d.caretPositionFromPoint === "function") {
            const p = d.caretPositionFromPoint(cx, cy);
            return p !== null && p.offsetNode === el ? Math.max(0, Math.min(el.value.length, p.offset)) : -1;
        }
        if (typeof document.caretRangeFromPoint === "function") {
            const p = document.caretRangeFromPoint(cx, cy);
            return p !== null && p.startContainer === el ? Math.max(0, Math.min(el.value.length, p.startOffset)) : -1;
        }
        return -1;
    }
    finally {
        el.style.pointerEvents = pe;
    }
}
//# sourceMappingURL=editable-dom.js.map