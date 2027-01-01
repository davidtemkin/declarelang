// The TEACH module — the one place the platform keeps what it says to a reader
// who reached for a name that is not there. Two front ends share it (the
// design: docs/system-design/doc-cli.md §4): the checker (check.ts), whose
// scope comes from the parse, and the doc CLI (tools/doc.mjs), whose scope is
// inferred from the query. One corpus, one scoring discipline — a hint string
// exists HERE and nowhere else, so the compiler and the lookup tool cannot
// drift apart. (Acceptance: zero duplicated hint strings in the tree.)
//
// `nearestName` itself stays in diagnostics.ts (it serves codes and classes
// too); this module re-exports it so a front end needs only one import.
import { nearestName } from "./diagnostics.js";
export { nearestName };
/** Attribute names from CSS and other frameworks, each answered with what to write
 *  in Declare. A hint says what to use, first, and then the general rule if there is
 *  one; it says nothing of where the name came from. An entry earns its place by
 *  appearing in eval failures or having one true equivalent; vague concepts stay out. */
const FONT_FEATURES_HINT = "use 'numeralWidth = tabular' (tnum: digits of one width, for columns and counters), 'numeralStyle = oldstyle' or 'lining' (onum, lnum), 'slashedZero = true' (zero), or 'smallCaps = true' (smcp)";
const READONLY_HINT = "for a value to read and select but not change, use a Text with 'selectable = true'. To switch a field off, use 'disabled = true'. To keep it live but refuse every change, declare an 'admit(t)' that returns null";
export const CSS_ATTRIBUTE_HINTS = {
    border: "use 'stroke = { Stroke(1, 0xE2E5E9) }'. It is drawn inside the box, all the way around",
    borderWidth: "use 'stroke = { Stroke(1, 0xE2E5E9) }'. A stroke is one value, its width and color together",
    borderColor: "use 'stroke = { Stroke(1, 0xE2E5E9) }'. A stroke is one value, its width and color together",
    borderStyle: "use 'stroke = { Stroke(width, color) }'. A stroke is always solid",
    boxShadow: "use 'shadow = { Shadow(dx, dy, blur, 0x00000040) }'",
    background: "use 'fill': a color, or a Gradient.linear(…)",
    backgroundColor: "use 'fill'",
    borderRadius: "use 'cornerRadius'",
    color: "use 'textColor'. Set on a container, it applies to all the text inside",
    zIndex: "order the views instead: a later sibling draws above an earlier one",
    style: "set the look on the view itself: 'fill', 'stroke', 'cornerRadius', 'textColor'. A look many views share is a class; a look that comes and goes is a State. A named 'style' is for runs of text in HTMLText and Markdown",
    className: "set the look on the view itself. For a look many views share, declare a class ('class Card [ … ]') and use it by name ('Card [ … ]'); for a look that comes and goes, use a State",
    overflow: "use 'clip = true' to cut off what sticks out, or 'scrolls = y' to scroll it",
    display: "use the 'layout' attribute to arrange children: 'layout: SimpleLayout [ axis = y, spacing = 8 ]'. To show or hide a view, use 'visible'",
    flexDirection: "use the layout's 'axis': 'layout: SimpleLayout [ axis = x ]' for a row, 'axis = y' for a column",
    justifyContent: "use the 'layout' attribute to arrange children. To push them apart, put a 'Spacer' between them; to place one yourself, set its x and y",
    align: "to place this view in its parent, set 'x = center' or 'y = center'. To line up the text inside a Text, use 'textAlign'. To line up children, set 'align' on the layout",
    translateX: "set 'x', which moves the view",
    translateY: "set 'y', which moves the view",
    href: "use 'link', which any view takes: link = \"https://example.com\"",
    right: "to put the view at its parent's right edge, set 'x = end'; for a gap there, 'x = { parent.width - this.width - 10 }'",
    bottom: "to put the view at its parent's bottom edge, set 'y = end'; for a gap there, 'y = { parent.height - this.height - 10 }'",
    alignItems: "use the layout's 'align': start, center, end, baseline, or stretch (every child its content sizes is made as large as the largest)",
    gap: "use the layout's 'spacing': 'layout: SimpleLayout [ axis = y, spacing = 8 ]'",
    margin: "use the parent's 'padding' for space around its children, or its layout's 'spacing' for space between them",
    padding: "set 'padding' on the view, not on its layout: 'View [ padding = 16, layout: SimpleLayout [ axis = y, spacing = 8 ] ]'. Every child is placed inside it, and '100%' means the room it leaves. A Card has padding already",
    // (`onChange` left this table 2026-09-15: it IS a Declare event now — the
    // values a node names in `trackChanges`. The DOM's meaning, an input's edits,
    // is answered by the event's own prose, which names
    // `commit`, rather than by a table that would deny the name exists.)
    // CSS names for capabilities Declare HAS, reached through the wrong door:
    // These earn their place by the table's own rule — one true equivalent each
    // — and they matter because "no such attribute" ends the search at exactly
    // the wrong moment. (`rotation` graduated from this table 2026-08-06: it IS
    // a View attribute now — compositing.md Part II.)
    rotate: "use 'rotation = 45': degrees, clockwise, about pivotX and pivotY. 'rotateX' and 'rotateY' turn a view in depth, under its parent's 'perspective'. In a drawing, use d.rotate(rad)",
    transform: "set each part on its own: 'x' and 'y', 'scale', 'scaleX', 'scaleY', 'skewX', 'skewY', 'rotation', 'rotateX', 'rotateY', 'translateZ', all about pivotX and pivotY. For any other shape, draw it in 'draw(d: DrawContext)'",
    skew: "use 'skewX = 20' or 'skewY = 20': degrees, about pivotX and pivotY",
    backfaceVisibility: "use 'backface = hidden', which hides a view turned past 90° about X or Y",
    scaleX: "'scaleX' and 'scaleY' scale one axis each, and multiply with 'scale'",
    perspective: "set 'perspective = 700' on the parent: its children's 'rotateX', 'rotateY' and 'translateZ' are seen from that distance, in pixels (0 = none)",
    blur: "use 'visualFilter = VisualFilter.blur(4)' to blur the view and what is in it, or 'backdrop = VisualFilter.blur(20)' to blur what is behind it. Either takes a list of filters. In a drawing, use d.filter",
    dropShadow: "use 'visualFilter = Shadow(dx, dy, blur, color)' for a shadow of what the view paints, 'shadow' for the shadow of its box, or 'textShadow' for its letters",
    // `filter` is free for a member
    // of a program's own — a list's filter, a filter() method — and this
    // answers only where nothing declares it.
    filter: "use 'visualFilter': 'visualFilter = VisualFilter.blur(4)', or a list, 'visualFilter = [VisualFilter.grayscale(1), VisualFilter.brightness(0.8)]'. It applies to the view and everything in it. To filter what is behind the view, use 'backdrop'",
    mixBlendMode: "use 'blendMode = multiply'. In a drawing, use d.globalCompositeOperation",
    backdropFilter: "use 'backdrop = VisualFilter.frost(radius, saturation)', or a list of filters: 'backdrop = [VisualFilter.blur(20), VisualFilter.saturate(1.4)]'",
    maskImage: "use 'mask = Gradient.linear(…)' for a soft edge, or 'mask = { stencil }' for the shape of another view. For a hard edge, use 'clip': true, or a path",
    objectPosition: "use 'alignX' and 'alignY' on the Image: start, center or end",
    // The 2026-08-08 foreign-reach audit (HTML/CSS · React · native-mobile, read against the
    // whole reference): the attribute names a newcomer actually
    // types, each with its one true equivalent. Question-shaped foreign names
    // (useState, VStack, ScrollView) live in the concept table instead —
    // they are asked, never written in an attribute position.
    flex: "set 'flexes = true' on a child to give it the leftover space, or 'flexes = 2' for twice the share. 'shrinks = true' lets it give up room, and 'minWidth' and 'maxWidth' limit it. The parent's 'layout' does the arranging",
    float: "use 'layout: WrappingLayout [ ]' on the parent to flow and wrap its children, or place the view with x and y",
    position: "place a view in its parent with x and y. In a scrolling pane, 'scrollBehavior = ignores' keeps it still and '{ Scroll.stays(\"top\") }' makes a sticky heading. 'ignoreLayout = true' takes it out of the parent's layout",
    sticky: "use 'scrollBehavior = { Scroll.stays(\"top\") }' to hold a view at the top of its section, or 'scrollBehavior = ignores' to keep it still in its pane",
    visibility: "use 'visible'. A view with 'visible = false' stays in the tree, paints nothing, and takes no room in a layout",
    whiteSpace: "use 'wrap = false' to keep text on one line, or 'maxLines = 1' to keep it on one line that ends in an ellipsis where it doesn't fit",
    textOverflow: "use 'maxLines': 'maxLines = 1' keeps one line, ending in an ellipsis where it doesn't fit; 'maxLines = 2' keeps two",
    transition: "declare the motion inside the view: a 'Spring' follows a value as it changes, an 'Animator' runs for a set time, and a 'State' changes several attributes together",
    animation: "declare the motion inside the view: an 'Animator' runs from one value to another in a set time, a 'Spring' follows a value as it changes, and an 'AnimatorGroup' runs several in order",
    keyframes: "use one 'Animator' for each step, in an 'AnimatorGroup' that runs them in order",
    fontStyle: "use 'italic = true'",
    textDecoration: "use 'underline = true' or 'strike = true'",
    fontVariantNumeric: "use 'numeralWidth = tabular' (digits of one width, for columns and counters) or 'proportional', 'numeralStyle = oldstyle' or 'lining', and 'slashedZero = true'",
    fontFeatureSettings: FONT_FEATURES_HINT,
    fontFeatures: FONT_FEATURES_HINT,
    objectFit: "use 'fit' on the Image or Video: 'cover' fills the box and crops, 'contain' shows the whole picture",
    outline: "use 'textStroke = Stroke(1, #C0392B)' to outline a Text's letters, or 'stroke' to outline a box",
    webkitTextStroke: "use 'textStroke = Stroke(1, #C0392B)'",
    // the DOM's double-click event (`ondblclick`, in any case)
    onDblClick: "use 'onDoubleClick(e: PointerEvent) { … }'. The first click still reaches onClick at once",
    // React's reconciliation prop, written where a replicated row is used. Free
    // for a member of a program's own — this answers only where nothing declares
    // it (and check.ts names the field on a replicated node).
    key: "a replicated record is told from the others by its 'id' field, with nothing declared. If it has another name, set 'identityKey = :field' beside the datapath",
    // a field to read, not edit (HTML's, AppKit's and UIKit's readOnly)
    readOnly: READONLY_HINT,
    // the ring set per view, as if each control drew its own
    focusRing: "set the theme's 'focusRingStyle' to choose how the focus ring shows: \"both\", \"travel\", \"rest\", or false for none. The app draws one ring, around whichever control has the focus; a control overrides focusShape() to change what it surrounds",
};
/** MEMBER names a newcomer reads or calls on a node, from the
 *  frameworks they arrive from, each with its one true equivalent. Kept to the
 *  cases where TypeScript's own nearest name would mislead (`scrolling` is
 *  nearest to `scrolls`, a word list that is always truthy) or where there is
 *  no near name at all (the DOM's tree verbs). Like the attribute table, it
 *  keys on what a newcomer brings from another platform, never on a name
 *  Declare itself once used. The hint says what to use. */
const RM_HINT = "use @accessibilitySettings.reduceMotion, the person's reduced-motion setting, kept current";
const LEAVE_HINT = "use 'hovered', which is true while the pointer is over the view or anything in it: 'fill = { hovered ? … : … }'. For the moment it leaves, use 'onPointerOut'; it goes to the topmost view under the pointer, so moving onto a child counts as leaving";
const ENTER_HINT = "use 'hovered', which is true while the pointer is over the view or anything in it: 'fill = { hovered ? … : … }'. For the moment it enters, use 'onPointerOver'; it goes to the topmost view under the pointer";
export const MEMBER_HINTS = {
    scrolling: "use 'userScrolling', which is true while the person scrolls this view, by any means, until it comes to rest. Your own scrollTo() leaves it false",
    isScrolling: "use 'userScrolling', which is true while the person scrolls this view, by any means, until it comes to rest. Your own scrollTo() leaves it false",
    isHovered: "use 'hovered' on the view, or app.pointerHovering for a pointer anywhere over the app",
    // the DOM's enter/leave pair: Declare's moments are over/out, and a region's hover is a fact
    onPointerLeave: LEAVE_HINT,
    onMouseLeave: LEAVE_HINT,
    onPointerEnter: ENTER_HINT,
    onMouseEnter: ENTER_HINT,
    // the web's media-query name for the preference, and the slip one letter off it
    reducedMotion: RM_HINT,
    prefersReducedMotion: RM_HINT,
    isTouchDevice: "use app.touchFirst for a phone or tablet, app.hasTouch for any touchscreen, or app.hasMouse for a mouse or trackpad",
    appendChild: "make a view with createView(tag, props) on its parent, order it with raise(below), and remove it with discard(). For a list, declare one child and let the data replicate it",
    insertBefore: "make a view with createView(tag, props) on its parent and order it with raise(below). For a list, declare one child and let the data replicate it",
    removeChild: "remove a view with discard(). A replicated view goes when its record does",
    root: "use 'app' for the top of the tree, or 'classroot' for the top of the class",
    // the DOM event's fields and calls
    clientX: "use 'x', in the view's own coordinates, or 'rootX', in the App's",
    clientY: "use 'y', in the view's own coordinates, or 'rootY', in the App's",
    pageX: "use 'x', in the view's own coordinates, or 'rootX', in the App's",
    pageY: "use 'y', in the view's own coordinates, or 'rootY', in the App's",
    stopPropagation: "leave it out: events do not bubble, and a handler fires only on the view that declares it",
    preventDefault: "leave it out: a view that handles a press or a drag has it to itself",
    // form names (React Hook Form, Formik, HTML)
    onLoad: "use 'onInit', which runs once, when the view and what it holds are built",
    onMount: "use 'onInit', which runs once, when the view and what it holds are built",
    onTap: "use 'onClick', which a mouse, a finger and the keyboard's press all reach",
    onPress: "use 'onClick'; in a control of your own (a class that extends Control), override press()",
    onHover: "use 'hovered', which is true while the pointer is over the view: 'fill = { hovered ? … : … }'",
    onKeyPress: "use 'onKeyDown(e: KeyEvent) { … }' on the view that has focus, or a 'keyBindings' record for a key with one job",
    onScroll: "read 'scrollY' in a { } value, which follows the scroll by itself",
    onValueChange: "override 'commit(v)', which receives each change the person makes",
    onInput: "override 'commit(v)', which receives each change the person makes. To write it straight back to where the value came from, use 'value <-> place' ('checked <-> place' on a Checkbox or Switch)",
    onSubmit: "override the Form's send(). submit() calls it when nothing is wrong; by default it sends the form's source",
    handleSubmit: "call the Form's submit(). It checks every field, shows what is wrong, and calls send() when nothing is",
    setError: "call the field's refuse(message), or a Form's refuse(problems) to put each problem on its field",
    touched: "use 'judged', which is true once a field has been left, judge()d or submitted",
    isValid: "use 'valid'. What is wrong now is 'problem' on a field, 'problems' on a Form",
    // CSS's outline, read in a body (the attribute table answers it where it is written)
    outline: "use 'textStroke' for a Text's outlined letters: a Stroke(width, color), or null",
    // the DOM's double-click event, and React Router's navigate(), met in a body
    onDblClick: "use 'onDoubleClick'",
    navigate: "to move within the app, write app.location.address. To leave it for another address, call app.openURL(to), or app.openWindow(to) for a new window",
};
/** One answer for the other platforms' line caps on a field (below). */
const FIELD_CAP = "set a height: 'height = { Math.min(contentHeight, 120) }'. A 'multiline' field is as tall as its text up to that, and then scrolls";
/** Members another platform names on a class of this kind (CSS's `filter` and
 *  `src`, a field's line caps), and the one name every other text class takes —
 *  answered on that class and every class built on it, never elsewhere, where the
 *  name is an ordinary one an app may declare (`filter` a list's or a method).
 *  The checker walks the class chain to find it. The hint says what IS. */
export const RENAMED_CLASS_MEMBERS = {
    View: {
        data: "a row reads its record by path: ':title', or in a body 'const title = :title'",
        filter: "use 'visualFilter': one filter, or a list, 'visualFilter = [VisualFilter.blur(4), VisualFilter.brightness(0.8)]'. It applies to the view and everything in it",
    },
    HTMLText: {
        text: "use 'html', the markup it shows: 'html = { \"<b>\" + escapeHtml(name) + \"</b>\" }'. For plain text, use a Text",
    },
    SimpleLayout: {
        columns: "a grid is 'WrappingLayout [ columns = 3 ]'",
    },
    State: {
        when: "use 'applied', true while the State is on: 'State [ applied = { open }, … ]'",
    },
    Time: {
        interval: "use 'tick', a period in milliseconds: 'Time [ tick = 5000, onTick() { … } ]'",
    },
    App: {
        appearance: "light and dark are the theme's: 'theme: SanFrancisco [ appearance = \"dark\" ]'",
    },
    Combobox: { options: "use 'items'" },
    Segmented: { options: "use 'items'" },
    DataSource: {
        auto: "use 'autoFetch', which asks for the url as the program starts: 'autoFetch = true'",
        data: "use 'value', what arrived",
        load: "call 'fetch()'",
        send: "call 'fetch()'",
    },
    Image: {
        src: "use 'source': 'Image [ source = \"photo.jpg\" ]'",
    },
    Media: {
        src: "use 'source': 'Video [ source = \"clip.mp4\" ]'",
    },
    Button: {
        text: "use 'label', the words the button shows: 'label = \"Save\"'",
    },
    FontFace: {
        src: "use 'source': 'FontFace [ source = \"brand.woff2\" ]'",
    },
    TextInput: {
        maxLines: FIELD_CAP,
        maxRows: FIELD_CAP,
        rows: FIELD_CAP,
    },
};
/** The renamed-member hint for `name` on a class whose chain (the class first,
 *  then each base) is `chain`, or "". */
export function renamedClassMember(chain, name) {
    for (const c of chain) {
        const t = Object.hasOwn(RENAMED_CLASS_MEMBERS, c) ? RENAMED_CLASS_MEMBERS[c] : undefined;
        if (t !== undefined && Object.hasOwn(t, name))
            return t[name];
    }
    return "";
}
/** The hint for a name read on a node, or "". */
export function memberHint(name) {
    return Object.hasOwn(MEMBER_HINTS, name) ? MEMBER_HINTS[name] : "";
}
/** Views other platforms name (HTML, SwiftUI, component kits), and Declare's for each. */
const FOREIGN_VIEWS = {
    div: "a box is 'View'",
    section: "a box is 'View'",
    span: "a run of text is 'Text'",
    p: "a paragraph is 'Text'",
    h1: "a heading is 'Text [ textRole = heading, text = \"…\" ]'",
    Label: "words on screen are 'Text'",
    a: "a link is 'Text [ link = \"…\", text = \"…\" ]': any view takes 'link'",
    img: "a picture is 'Image [ source = \"…\" ]'",
    input: "a field to type in is 'TextInput'",
    Input: "a field to type in is 'TextInput'",
    TextField: "a field to type in is 'TextInput'",
    VStack: "a column is 'View [ layout: SimpleLayout [ axis = y, spacing = 8 ], … ]'",
    Column: "a column is 'View [ layout: SimpleLayout [ axis = y, spacing = 8 ], … ]'",
    HStack: "a row is 'View [ layout: SimpleLayout [ axis = x, spacing = 8 ], … ]'",
    Row: "a row is 'View [ layout: SimpleLayout [ axis = x, spacing = 8 ], … ]'",
    ZStack: "children of a 'View' with no layout lie over each other, a later one above",
    TrashIcon: "the icon is 'DeleteIcon'",
    GridLayout: "a grid is 'layout: WrappingLayout [ columns = 3, spacing = 8 ]'",
    Grid: "a grid is 'View [ layout: WrappingLayout [ columns = 3, spacing = 8 ], … ]'",
    Dropdown: "a choice from a list is 'Combobox [ items = [ … ] ]', or a Button with a 'menu'",
    Select: "a choice from a list is 'Combobox [ items = [ … ] ]', or a Button with a 'menu'",
    Picker: "a choice from a list is 'Combobox [ items = [ … ] ]', or a Button with a 'menu'",
    TextArea: "a field of several lines is 'TextInput [ multiline = true ]'",
    Textarea: "a field of several lines is 'TextInput [ multiline = true ]'",
    Tab: "tabs are one 'TabBar', whose 'items' are the tabs",
    Tabs: "tabs are one 'TabBar', whose 'items' are the tabs",
    Link: "any view is a link once it has one: 'Text [ link = \"…\", text = \"…\" ]'",
    ScrollView: "any view scrolls: 'View [ scrolls = y, height = 300, … ]'",
};
/** What Declare calls a view another platform names `tag`, or "". */
export function foreignViewHint(tag) { return Object.hasOwn(FOREIGN_VIEWS, tag) ? FOREIGN_VIEWS[tag] : ""; }
/** What to write for one of HTML's handler attributes used as a method name in
 *  HTML's own lower case (`ondblclick`, `onmousedown`), or "". */
export function htmlHandlerHint(name) {
    if (!/^on[a-z]+$/.test(name))
        return "";
    const pointer = /^onmouse(down|up|move|over|out)$/.exec(name);
    if (pointer !== null)
        return `use 'onPointer${pointer[1][0].toUpperCase()}${pointer[1].slice(1)}', which hears a mouse and a finger alike`;
    const known = Object.keys(MEMBER_HINTS).find((k) => k.startsWith("on") && k.toLowerCase() === name);
    return known === undefined ? "" : MEMBER_HINTS[known];
}
/** The hint for an unknown attribute name, or "" when the table has none. */
export function cssAttributeHint(name) {
    return Object.hasOwn(CSS_ATTRIBUTE_HINTS, name) ? ` — ${CSS_ATTRIBUTE_HINTS[name]}` : "";
}
/** The hint-table key a near-missed foreign name routes to, or null.
 *
 *  A near-miss on a HINTED name answers with the hint, not the spelling:
 *  `colour` is one edit from `color`, and what that reader needs is
 *  "text color is 'textColor'", not "did you mean 'color'?" — which names an
 *  attribute that does not exist either. The tables know intent; reaching them
 *  through a typo is worth more than reaching a nearby letter-string.
 *  …but only for a name long enough for the miss to mean something. Routing to
 *  a hint asserts what the author was THINKING, which is a longer reach than
 *  naming a spelling, so it wants more evidence than a short string can carry:
 *  `zap` is one edit from `gap` and is a typo for nothing at all. Five is the
 *  same floor nearestName already uses to widen its own budget. */
export function hintedForeignName(name) {
    // React's `key` is written whole or not at all: `keyed` and `keyId` are names
    // of the program's own, not a reach for record identity. A hinted name spelled
    // in another case (the DOM's `ondblclick`) is that name.
    if (name.length < 5)
        return null;
    const lower = name.toLowerCase();
    for (const k of Object.keys(CSS_ATTRIBUTE_HINTS))
        if (k.toLowerCase() === lower)
            return k;
    // (one edit at most: a hint says what the author meant, so it takes a closer miss than a spelling
    // suggestion does — `online` is two from `outline`, and nobody typing it means a text stroke)
    return nearestName(name, Object.keys(CSS_ATTRIBUTE_HINTS).filter((k) => k !== "key"), 1);
}
/** The HOST-GLOBAL table: the browser's (and Node's) names a body may reach
 *  for, each answered with the Declare way. A Declare program runs on three
 *  renderers, so a bare `document` or `process` is refused by NAME — with the
 *  fact the author actually wanted named beside it — rather than admitted by
 *  the resolver and then refused by the checker with TypeScript's own advice
 *  ("change lib to dom", "npm i @types/node"), which is what happened until
 *  2026-08-23. What a body MAY name is the prelude (scaffold.ts) plus the ES
 *  built-ins: docs Vocabulary → Types and functions. A host capability the
 *  language lacks arrives through an `external` attribute the host supplies,
 *  never through a bare global. */
export const HOST_GLOBAL_HINTS = {
    window: "use app.width and app.height for the page's size, and attributes such as app.pageVisible and app.systemDark for the rest",
    innerWidth: "use app.width",
    innerHeight: "use app.height",
    screen: "use app.width and app.height for the page's size. Sizes are in points, at any pixel density",
    devicePixelRatio: "draw in points; the renderer takes care of pixel density",
    document: "to reach a view, use its name (app.sidebar.list)",
    navigator: "use the App's attributes (app.pageVisible, app.systemDark, app.width). For anything else, declare an `external` attribute, which the host sets",
    location: "where the user is is app.location: its address is the URL's fragment — write app.location.address to move within the app; a view with `link = …` is a link, and app.openURL(to) leaves the app for another address",
    history: "app.history is where the user has been: back(), forward(), canGoBack, canGoForward; each entry is app.location's address and waypoint, app.location.reachedBy says how the user got to this one, and app.location.animatedByBrowser whether the browser animated that move itself (Safari's swipe back): a program's own Back motion then jumps",
    requestAnimationFrame: "motion is declared: a Spring (target → value) or an Animator (time → value); per-frame integration is Time [ tick = frame, onTick(dt) ], and a value that is a function of the current time derives from a Time's facts (now, minute, …); one call on the next frame is afterDelay(0, fn)",
    cancelAnimationFrame: "a Spring or Animator is interruptible by writing its target; a Time stops with `running = false`",
    setImmediate: "one call on the next frame is afterDelay(0, fn)",
    setTimeout: "one call later is afterDelay(ms, fn) — the wait belongs to this node, goes when the node goes, and afterDelay(0, fn) is the next frame; a repeating one is a Time member, Time [ tick = 5000, onTick() { … } ]. Most waiting is neither: a value that should change when something happens is a constraint on that something",
    clearTimeout: "afterDelay(ms, fn) returns a handle — call its cancel(); a node's waits are cancelled when it is discarded",
    setInterval: "a repeating call is a Time member — Time [ tick = 5000, onTick() { … } ], where a number is a period in milliseconds and frame / second / minute / hour / day are aligned to the clock",
    clearInterval: "a Time stops with running = false, and goes with its node",
    queueMicrotask: "work that reads what this handler's writes produced is afterSettle(fn); work on the next frame is afterDelay(0, fn)",
    fetch: "a request is a DataSource member — url, method, body, headers — whose fetch() a handler calls; the screen derives from its loaded / loading / failed, and its onLoad() runs as the reply lands. A script [ \"file.ts\" ] module may call the host's fetch when a DataSource cannot say what you need",
    globalThis: "keep state on a view, a node or the App. For something the host has, declare an `external` attribute, or use a script [ \"file.ts\" ] module",
    getComputedStyle: "read the view's own attributes: x, y, width, height, bounds(), visibleRect",
    matchMedia: "use app.width (or a ResponsiveLayout), and app.systemDark",
    localStorage: "to keep data between visits, give a Dataset a storage: `storage: LocalStorage [ storageKey = \"budget\" ]`",
    sessionStorage: "to keep data between visits, give a Dataset a storage: `storage: LocalStorage [ storageKey = \"draft\" ]`, which every window of the program shares; a step that Back undoes is app.location.waypoint",
    indexedDB: "to keep data between visits, give a Dataset a storage: `storage: LocalStorage [ storageKey = \"budget\" ]`",
    alert: "use a Dialog",
    confirm: "use a Dialog; its buttons' handlers receive the answer",
    prompt: "use a Dialog with a TextInput in it",
    XMLHttpRequest: "use a DataSource: its fetch() sends the request, and the view reads what it holds",
    WebSocket: "use a Socket: messages arrive in its onMessage",
    EventSource: "use an EventStream: messages arrive in its onMessage",
    performance: "use a Time's `now` for the time in a { }, its dt for the time between frames, and Date.now() in a handler",
    process: "for configuration, use a DataSource, or an `external` attribute, which the host sets",
    require: "for helper functions, use a script { } block, or a script [ \"file.ts\" ] module, which can import others",
    module: "for code in a file of its own, use a script [ \"file.ts\" ] module",
    Buffer: "for binary data, use an ArrayBuffer or a Uint8Array",
    global: "keep state on a view, a node or the App",
    __dirname: "write a relative url; it is resolved from the program's own folder",
    __filename: "write a relative url; it is resolved from the program's own folder",
};
/** The Declare answer for a host global, or null when the name is not one. */
export function hostGlobalHint(name) {
    return Object.hasOwn(HOST_GLOBAL_HINTS, name) ? HOST_GLOBAL_HINTS[name] : null;
}
//# sourceMappingURL=teach.js.map