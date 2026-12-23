// test/kernel-conformance.test.mjs — THE TWO KERNELS, ONE CONTRACT.
//
// The C kernel (compiled to WebAssembly) and the JavaScript one (kernel-js.ts)
// are driven through identical scenarios in one process, and everything
// OBSERVABLE is compared: what each call returned, what the table holds, which
// cells came back dirty, which rules ran and in what order, and the exact
// sequence of callbacks the kernel made into the host.
//
// WHY THE SCENARIOS ARE HAND-WRITTEN AND NOT RECORDED (DT, 2026-09-17): a
// recording says what one implementation did, not what an implementation should
// do. The C kernel is the only implementation of these mechanisms and has had
// far less use than the constraint core it replaced, so a recorded trace would
// enshrine its bugs as the specification. Each case below is written from the
// stated contract — docs/system-design/kernel.md and the semantics the suite
// already pins — so when the two disagree, the question "which is right?" has an
// answer that does not depend on which one ran first.
//
// A disagreement here is a real finding either way: the C is the fast path and
// the JavaScript one is the reference, the fallback for a host without
// WebAssembly, and the version you can step through in a debugger.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { instantiateKernelSync, latin1Bytes, emptyImage } from "../runtime/dist/kernel-loader.js";
import { instantiateKernelJS } from "../runtime/dist/kernel-js.js";
import { KERNEL_WASM_LATIN1 } from "../runtime/dist/kernel-wasm.js";
import { VIEW_LAYOUT_FIELDS } from "../runtime/dist/kernel-loader.js";

// opcodes, as declare_kernel.h numbers them
const OP = { END: 0, LOAD: 1, CONST: 2, ADD: 3, SUB: 4, MUL: 5, DIV: 6, MOD: 7, NEG: 8, MIN: 9, MAX: 10,
  ABS: 11, FLOOR: 12, CEIL: 13, ROUND: 14, SQRT: 15, LT: 16, LE: 17, GT: 18, GE: 19, EQ: 20, NE: 21,
  AND: 22, OR: 23, NOT: 24, SELECT: 25, CLAMP: 26, NULL: 27, COALESCE: 28 };
const KIND = { EXPR: 0, BODY: 1, DYNAMIC: 2 };
const FLAG = { YIELDING: 1, PHASE1: 2 };
const ERR = { OK: 0, OWNED: -3, CYCLE: -4, AFTER: -5, BOUND: -6 };

/** A host that records what it was asked, and lets a scenario supply bodies. */
function makeHost() {
  const log = [];
  const bodies = new Map();          // rule → () => number
  let afterQueue = [], changeQueue = [];
  const host = {
    body: (rule, elem, target) => {
      log.push(`body ${rule}`);
      const fn = bodies.get(rule);
      return fn ? fn() : 0;
    },
    afterSteps: () => { const f = afterQueue.shift(); if (!f) return false; log.push("after"); f(); return true; },
    fireChanges: () => { const f = changeQueue.shift(); if (!f) return false; log.push("changes"); f(); return true; },
    endChain: () => { log.push("end"); },
    error: (code, rule) => { log.push(`error ${code} rule ${rule}`); },
    schedule: () => { log.push("schedule"); },
    decline: (rule) => { log.push(`decline ${rule}`); },
  };
  return { host, log, bodies, onAfter: (f) => afterQueue.push(f), onChange: (f) => changeQueue.push(f) };
}

/** Everything observable about a kernel after a scenario ran. */
function observe(K, cells) {
  const table = [];
  for (let i = 0; i < cells; i++) {
    const v = K.table[i];
    table.push(Number.isFinite(v) ? Math.round(v * 1e9) / 1e9 : String(v));   // ±1 ulp is not a difference worth failing on
  }
  return { table, cells: K.cells(), rules: K.rules(), pending: K.pending() };
}

/** Run one scenario on both kernels and compare everything observable. */
async function bothAgree(name, scenario, capsOverride = null) {
  await test(name, () => {
    const results = [];
    for (const which of ["wasm", "js"]) {
      const h = makeHost();
      const caps = capsOverride ?? { extra_elems: 256, extra_cells: 4096, extra_rules: 1024, dyn_edges: 8192, ring: 1024, track_ring: 1024, code_words: 4096, consts: 256 };
      const K = which === "wasm"
        ? instantiateKernelSync(latin1Bytes(KERNEL_WASM_LATIN1), emptyImage(), h.host, caps)
        : instantiateKernelJS(h.host, caps);
      const returns = [];
      const record = (label, v) => { returns.push(`${label}=${v}`); return v; };
      scenario(K, h, record);
      results.push({ which, state: observe(K, K.cells()), log: h.log.slice(), returns });
    }
    const [a, b] = results;
    assert.deepEqual(b.returns, a.returns, `the two kernels returned different values\n    wasm: ${a.returns.join(" ")}\n    js:   ${b.returns.join(" ")}`);
    assert.deepEqual(b.state, a.state, `the two kernels ended in different states\n    wasm: ${JSON.stringify(a.state)}\n    js:   ${JSON.stringify(b.state)}`);
    assert.deepEqual(b.log, a.log, `the two kernels called the host differently\n    wasm: ${a.log.join(" | ")}\n    js:   ${b.log.join(" | ")}`);
  });
}

// ── the contract, case by case ──────────────────────────────────────────────

await bothAgree("an expression rule computes, and re-computes when an input moves", (K, h, r) => {
  const a = K.addCell(0, false), b = K.addCell(0, false), out = K.addCell(0, false);
  K.set(a, 3); K.set(b, 4);
  const at = K.addCode([OP.LOAD, a, OP.LOAD, b, OP.ADD, OP.END]);
  const rule = K.addExprRule(out, 0, [a, b], at, 6);
  r("own", K.own(out, rule));
  r("run", K.run(rule));
  r("out", K.table[out]);
  K.set(a, 10);
  r("settle", K.settle());
  r("out2", K.table[out]);
});

await bothAgree("every arithmetic opcode agrees, including the awkward ones", (K, h, r) => {
  const x = K.addCell(0, false), y = K.addCell(0, false), out = K.addCell(0, false);
  const cases = [
    ["add", [OP.LOAD, 0, OP.LOAD, 1, OP.ADD, OP.END], 6, 0.1, 0.2],
    ["div by zero", [OP.LOAD, 0, OP.LOAD, 1, OP.DIV, OP.END], 6, 1, 0],
    ["mod negative", [OP.LOAD, 0, OP.LOAD, 1, OP.MOD, OP.END], 6, -7, 3],
    ["round half", [OP.LOAD, 0, OP.ROUND, OP.END], 4, -0.5, 0],
    ["round half up", [OP.LOAD, 0, OP.ROUND, OP.END], 4, 2.5, 0],
    ["min with NaN", [OP.LOAD, 0, OP.LOAD, 1, OP.MIN, OP.END], 6, NaN, 1],
    ["max with NaN", [OP.LOAD, 0, OP.LOAD, 1, OP.MAX, OP.END], 6, NaN, 1],
    ["and of NaN", [OP.LOAD, 0, OP.LOAD, 1, OP.AND, OP.END], 6, NaN, 1],
    ["not of -0", [OP.LOAD, 0, OP.NOT, OP.END], 4, -0, 0],
    ["select false", [OP.LOAD, 0, OP.LOAD, 1, OP.LOAD, 1, OP.SELECT, OP.END], 8, 0, 5],
    ["clamp above", [OP.LOAD, 0, OP.LOAD, 1, OP.LOAD, 1, OP.CLAMP, OP.END], 8, 9, 2],
    ["sqrt of negative", [OP.LOAD, 0, OP.SQRT, OP.END], 4, -4, 0],
    ["floor of negative", [OP.LOAD, 0, OP.FLOOR, OP.END], 4, -2.5, 0],
    ["equality of NaN", [OP.LOAD, 0, OP.LOAD, 0, OP.EQ, OP.END], 6, NaN, 0],
  ];
  for (const [label, words, n, xv, yv] of cases) {
    K.set(x, xv); K.set(y, yv);
    // the word after a LOAD opcode is its cell (0: x, 1: y) — found by walking
    // the code, since an operand may itself equal an opcode's number
    const cellsAt = new Set();
    for (let i = 0; i < words.length; i++) if (words[i] === OP.LOAD) cellsAt.add(++i);
    const at = K.addCode(words.map((w, i) => (cellsAt.has(i) ? (w === 0 ? x : y) : w)));
    const rule = K.addExprRule(out, 0, [x, y], at, n);
    K.run(rule);
    r(label, String(K.table[out]));
    K.dispose(rule);
  }
});

// NULL IN A NUMBER CELL (a declared `number | null`): the cell holds 0 and its
// flag; arithmetic and ordering read the 0 — JavaScript's null there — and ==,
// ?? and a choice that yields the value read the flag, as JavaScript does.
await bothAgree("null in a number cell: written, compared, coalesced, carried through, and cleared by a number", (K, h, r) => {
  const x = K.addCell(0, false), y = K.addCell(0, false), out = K.addCell(0, false);
  const setNull = (c) => { K.table[c] = 0; K.nulls[c] = 1; K.touch(c); };
  const read = (c) => (K.nulls[c] === 1 ? "null" : String(K.table[c]));
  const cases = [
    // label, code (X and Y name the cells), x (null = "null"), y, what JavaScript gives
    ["x ?? y with x null", [OP.LOAD, "X", OP.LOAD, "Y", OP.COALESCE, OP.END], "null", 7, "7"],
    ["x ?? y with x 0", [OP.LOAD, "X", OP.LOAD, "Y", OP.COALESCE, OP.END], 0, 7, "0"],
    ["null == null", [OP.LOAD, "X", OP.NULL, OP.EQ, OP.END], "null", 0, "1"],
    ["null == 0 is false", [OP.LOAD, "X", OP.LOAD, "Y", OP.EQ, OP.END], "null", 0, "0"],
    ["null != 0", [OP.LOAD, "X", OP.LOAD, "Y", OP.NE, OP.END], "null", 0, "1"],
    ["0 == null is false", [OP.LOAD, "X", OP.NULL, OP.EQ, OP.END], 0, 0, "0"],
    ["null + 1", [OP.LOAD, "X", OP.LOAD, "Y", OP.ADD, OP.END], "null", 1, "1"],
    ["null < 1", [OP.LOAD, "X", OP.LOAD, "Y", OP.LT, OP.END], "null", 1, "1"],
    ["min(null, 5) is 0, not null", [OP.LOAD, "X", OP.LOAD, "Y", OP.MIN, OP.END], "null", 5, "0"],
    ["!null", [OP.LOAD, "X", OP.NOT, OP.END], "null", 0, "1"],
    ["a choice carries null", [OP.LOAD, "Y", OP.LOAD, "X", OP.LOAD, "Y", OP.SELECT, OP.END], "null", 1, "null"],
    ["the null constant", [OP.NULL, OP.END], 3, 0, "null"],
  ];
  for (const [label, words, xv, yv, want] of cases) {
    if (xv === "null") setNull(x); else K.set(x, xv);
    K.set(y, yv);
    const at = K.addCode(words.map((w) => (w === "X" ? x : w === "Y" ? y : w)));
    const rule = K.addExprRule(out, 0, [x, y], at, words.length);
    K.run(rule);
    r(label, read(out));
    assert.equal(read(out), want, `${label}: JavaScript gives ${want}`);
    K.dispose(rule);
  }
  // a number written over null clears it, even when the number is the 0 it held
  setNull(out);
  K.set(out, 0);
  r("0 over null", read(out));
  // a host body returns null through the body-null byte
  const body = K.addRule(out, KIND.BODY, 0, [x], 0);
  h.bodies.set(body, () => { K.bodyNull[0] = 1; return 0; });
  K.own(out, body);
  K.run(body);
  r("a body's null lands", read(out));
  h.bodies.set(body, () => 4);
  K.invalidate(body); K.settle();
  r("a body's number replaces it", read(out));
});

await bothAgree("a write to an owned cell is refused, and a YIELDING owner steps aside", (K, h, r) => {
  const src = K.addCell(0, false), out = K.addCell(0, false);
  K.set(src, 2);
  const at = K.addCode([OP.LOAD, src, OP.END]);
  const strict = K.addExprRule(out, 0, [src], at, 3);
  r("own", K.own(out, strict));
  K.run(strict);
  r("write refused", K.write(out, 99));
  r("value kept", K.table[out]);
  K.dispose(strict);

  const yielding = K.addExprRule(out, FLAG.YIELDING, [src], at, 3);
  r("own2", K.own(out, yielding));
  K.run(yielding);
  r("write accepted", K.write(out, 42));
  r("value taken", K.table[out]);
  K.set(src, 7);
  r("settle", K.settle());
  r("owner gone, value stands", K.table[out]);
});

// RUNS: how many times a rule ran in the settle, what a cycle's report reads to
// find the loop among the rules that kept running. Both kernels count alike, and
// a rule that did not run in the latest settle counts 0.
await bothAgree("runs counts a rule's runs in the latest settle", (K, h, r) => {
  const src = K.addCell(0, false), mid = K.addCell(0, false), out = K.addCell(0, false), other = K.addCell(0, false);
  const m = K.addRule(mid, KIND.DYNAMIC, 0, [src], 0);
  h.bodies.set(m, () => { K.track(src); return K.table[src] + 1; });
  K.own(mid, m);
  const o = K.addRule(out, KIND.DYNAMIC, 0, [mid], 0);
  h.bodies.set(o, () => { K.track(mid); return K.table[mid] * 2; });
  K.own(out, o);
  const q = K.addRule(other, KIND.DYNAMIC, 0, [], 0);
  h.bodies.set(q, () => 5);
  K.own(other, q);
  K.run(m); K.run(o); K.run(q);
  K.set(src, 3);
  r("settle", K.settle());
  r("mid ran", K.runs(m));
  r("out ran", K.runs(o));
  r("unwoken", K.runs(q));
});

await bothAgree("a dynamic rule re-discovers its reads every run", (K, h, r) => {
  const pick = K.addCell(0, false), a = K.addCell(0, false), b = K.addCell(0, false), out = K.addCell(0, false);
  K.set(pick, 0); K.set(a, 10); K.set(b, 20);
  const rule = K.addRule(out, KIND.DYNAMIC, 0, [pick], 0);
  h.bodies.set(rule, () => {
    K.track(pick);
    const from = K.table[pick] === 0 ? a : b;
    K.track(from);
    return K.table[from];
  });
  K.own(out, rule);
  r("run", K.run(rule));
  r("out", K.table[out]);
  // ⚠ ORDER IS NOT PART OF THE CONTRACT, and the two differ: the C prepends each
  // discovered edge to a list (so it reports them newest-first) while the
  // JavaScript one appends (oldest-first). Nothing documented promises an order,
  // and `deps` is a diagnostic — but it does mean the PULL visits a rule's
  // queued owners in a different order on the two kernels, which deserves a
  // ruling rather than a shrug. Compared as a set until there is one.
  r("deps", K.deps(rule).join(","));
  K.set(b, 21);                  // not read yet: nothing should wake
  r("settle quiet", K.settle());
  K.set(pick, 1);
  r("settle switch", K.settle());
  r("out2", K.table[out]);
  r("deps2", K.deps(rule).join(","));
  K.set(a, 11);                  // no longer read: still quiet
  r("settle after switch", K.settle());
  r("out3", K.table[out]);
});

// THE TRACK RING'S OWNER MARKS (declare_kernel.h DK_TRACK_OWNER): reads appended
// with no call, closed under the rule a mark names — the runtime marks where a
// body hands the active rule to its outer (its apply) or to nobody (untracked).
// Written as the contract, not as agreement: each read lands where it says.
await bothAgree("the track ring: owner marks close reads under the rule they name", (K, h, r) => {
  const OWNER = 0x80000000, NOBODY = 0x7fffffff;
  const [a, b, c, d, e] = [0, 0, 0, 0, 0].map(() => K.addCell(0, false));
  const push = (v) => { K.trackRing[K.trackCount[0]++] = v; };
  const outer = K.addRule(-1, KIND.DYNAMIC, 0, [], 0);
  const inner = K.addRule(-1, KIND.DYNAMIC, 0, [], 0);
  h.bodies.set(outer, () => { K.run(inner); return 0; });
  h.bodies.set(inner, () => {
    push(a); push(b); push(OWNER | inner);       // the body's reads: inner's
    K.active[0] = outer;
    push(c); push(OWNER | outer);                // its apply's, under the outer tracker
    K.active[0] = -1;
    push(d); push(OWNER | NOBODY);               // made untracked: nobody's
    K.active[0] = inner;
    push(e);                                     // after the last mark: the rule active at the drain
    return 0;
  });
  r("run", K.run(outer));
  const deps = (rule) => K.deps(rule).slice().sort((x, y) => x - y).join(",");
  assert.equal(deps(inner), [a, b, e].join(","), "inner's reads: before its mark, and after the last");
  assert.equal(deps(outer), String(c), "outer's: the apply's read");
  r("inner deps", deps(inner)); r("outer deps", deps(outer));
  K.set(d, 1);                                   // nobody reads d
  r("settle d", K.settle());
  K.set(c, 1);                                   // wakes outer, which runs inner
  r("settle c", K.settle());
  K.set(e, 1);                                   // inner re-linked e on that run
  r("settle e", K.settle());
});

// A GROWTH IN THE MIDDLE OF A DRAIN: a rule's reads wait in the track ring
// while the edge table is nearly full, so linking them asks the host for room
// and the kernel's tables move. Every read must arrive as an edge — the ring's
// entries cross the move with it (kernel.c drain_track asks for room before it
// resets the count). Opened tiny, the scenario grows the edge table here.
await bothAgree("the track ring survives a growth in the middle of its drain", (K, h, r) => {
  const cells = [];
  for (let i = 0; i < 200; i++) { const c = K.addCell(0, false); cells.push(c); K.set(c, i); }
  const push = (v) => { K.trackRing[K.trackCount[0]++] = v; };
  const rule = K.addRule(-1, KIND.DYNAMIC, 0, [], 0);
  h.bodies.set(rule, () => { for (const c of cells) push(c); return 0; });   // 200 reads, 64 edges of room
  r("run", K.run(rule));
  const deps = K.deps(rule);
  assert.equal(deps.length, cells.length, `every read became an edge (${deps.length} of ${cells.length})`);
  r("deps", deps.length);
  K.set(cells[199], 1000);                        // the last read wakes it
  r("settle", K.settle());
}, { extra_elems: 8, extra_cells: 256, extra_rules: 16, dyn_edges: 64, ring: 256, code_words: 64, consts: 8, track_ring: 256 });

await bothAgree("phase 1 runs after every phase 0 rule", (K, h, r) => {
  const src = K.addCell(0, false), first = K.addCell(0, false), second = K.addCell(0, false);
  K.set(src, 1);
  const order = [];
  const r0 = K.addRule(first, KIND.BODY, 0, [src], 0);
  const r1 = K.addRule(second, KIND.BODY, FLAG.PHASE1, [src], 0);
  const r2 = K.addRule(-1, KIND.BODY, 0, [src], 0);
  h.bodies.set(r0, () => { order.push("p0-a"); return 1; });
  h.bodies.set(r1, () => { order.push("p1"); return 1; });
  h.bodies.set(r2, () => { order.push("p0-b"); return 1; });
  K.run(r0); K.run(r1); K.run(r2);
  order.length = 0;
  K.set(src, 2);
  r("settle", K.settle());
  r("order", order.join(" "));
});

await bothAgree("a rule that re-runs without end is a cycle, and the settle reports it", (K, h, r) => {
  const cell = K.addCell(0, false);
  const rule = K.addRule(-1, KIND.BODY, 0, [cell], 0);
  let n = 0;
  h.bodies.set(rule, () => { K.set(cell, ++n); return 1; });   // wakes itself, forever
  K.run(rule);
  K.set(cell, 1);
  r("settle", K.settle());
});

// AN ABORT KEEPS THE QUEUE. The host aborts a settle when a step or a change
// handler throws; the rules that step's writes queued are not the thrower's,
// and dropping them left each holding a value its inputs had moved past until
// one of those inputs moved again. They stay queued, a settle is scheduled, and
// it runs them. A cycle still drops its queue (the case above): re-running it
// would only repeat the loop.
await bothAgree("a settle a step aborts keeps what is still queued, and the next settle runs it", (K, h, r) => {
  const src = K.addCell(0, false), mid = K.addCell(0, false);
  const ran = [];
  const ra = K.addRule(-1, KIND.BODY, 0, [src], 0);
  const rb = K.addRule(-1, KIND.BODY, 0, [mid], 0);
  const rc = K.addRule(-1, KIND.BODY, 0, [mid], 0);
  h.bodies.set(ra, () => { ran.push("a"); return 1; });
  h.bodies.set(rb, () => { ran.push("b"); return 1; });
  h.bodies.set(rc, () => { ran.push("c"); return 1; });
  K.run(ra); K.run(rb); K.run(rc);
  r("land", K.settle());
  ran.length = 0;
  h.onAfter(() => { K.set(mid, 1); K.abort(); });   // a step that writes, then throws
  K.set(src, 1);
  r("settle", K.settle());
  r("ran", ran.join(" "));
  r("pending", K.pending());
  ran.length = 0;
  r("settle2", K.settle());
  assert.equal(ran.join(" "), "c", "the rule queued behind the abort runs at the next settle");
  r("ran2", ran.join(" "));
  r("pending2", K.pending());
});

await bothAgree("a rule runs after every rule that writes what it reads: once, on moved inputs only", (K, h, r) => {
  // src → a → b → c (three steps) and src → d (one): e reads c and d, and must never see one moved and
  // the other not, whatever order they were made or woken in
  const src = K.addCell(0, false), ca = K.addCell(0, false), cb = K.addCell(0, false), cc = K.addCell(0, false), cd = K.addCell(0, false), ce = K.addCell(0, false);
  const seen = [];
  const e = K.addRule(ce, KIND.BODY, 0, [cc, cd], 0);
  const d = K.addRule(cd, KIND.BODY, 0, [src], 0);
  const c = K.addRule(cc, KIND.BODY, 0, [cb], 0);
  const b = K.addRule(cb, KIND.BODY, 0, [ca], 0);
  const a = K.addRule(ca, KIND.BODY, 0, [src], 0);
  h.bodies.set(a, () => K.table[src]); h.bodies.set(b, () => K.table[ca]); h.bodies.set(c, () => K.table[cb]);
  h.bodies.set(d, () => K.table[src]);
  h.bodies.set(e, () => { seen.push(`${K.table[cc]}/${K.table[cd]}`); return K.table[cc] + K.table[cd]; });
  for (const x of [a, b, c, d, e]) K.run(x);
  K.settle(); seen.length = 0;
  K.set(src, 7);
  r("settle", K.settle());
  r("e saw", seen.join(" "));
  assert.equal(seen.join(" "), "7/7", "e ran once, on both inputs moved");
});

await bothAgree("a rule its own pull disposes is not run, and its id is freed once", (K, h, r) => {
  // `victim` reads a cell `killer` writes; a host run of victim pulls killer first, and killer's body
  // disposes victim (a list's rule discarding the row a handler is reading). victim's body must not
  // run, and the ids handed out afterwards must be distinct.
  const src = K.addCell(0, false), mid = K.addCell(0, false), out = K.addCell(0, false);
  const ran = [];
  const killer = K.addRule(mid, KIND.BODY, 0, [src], 0);
  const victim = K.addRule(out, KIND.BODY, 0, [mid], 0);
  h.bodies.set(killer, () => { ran.push("killer"); K.dispose(victim); return 1; });
  h.bodies.set(victim, () => { ran.push("victim"); return 2; });
  K.run(killer); ran.length = 0;                 // (first run: victim goes; made again below)
  const victim2 = K.addRule(out, KIND.BODY, 0, [mid], 0);
  h.bodies.set(victim2, () => { ran.push("victim"); return 2; });
  h.bodies.set(killer, () => { ran.push("killer"); K.dispose(victim2); return 1; });
  K.set(src, 5);                                 // killer is queued
  r("run", K.run(victim2));                      // the pull runs killer, which disposes victim2
  r("ran", ran.join(" "));
  assert.equal(ran.join(" "), "killer", "the disposed rule's body did not run");
  const a = K.addRule(-1, KIND.BODY, 0, [], 0), b = K.addRule(-1, KIND.BODY, 0, [], 0);
  assert.notEqual(a, b, "two rules made afterwards have ids of their own");
  r("distinct", a !== b);
  r("settle", K.settle());
});

await bothAgree("a chain longer than any fixed number of heights runs each rule once", (K, h, r) => {
  // 1,500 rules in a line and one that reads the last 40: no height cap, so no rule runs twice
  const N = 1500, cells = [K.addCell(0, false)], rules = [], runs = new Map();
  for (let i = 0; i < N; i++) {
    const c = K.addCell(0, false), prev = cells[i];
    const id = K.addRule(c, KIND.BODY, 0, [prev], 0);
    h.bodies.set(id, () => { runs.set(id, (runs.get(id) ?? 0) + 1); return K.table[prev] + 1; });
    cells.push(c); rules.push(id);
  }
  const total = K.addCell(0, false), last = cells.slice(-40);
  const sum = K.addRule(total, KIND.BODY, 0, last, 0);
  h.bodies.set(sum, () => { runs.set(sum, (runs.get(sum) ?? 0) + 1); return last.reduce((s, c) => s + K.table[c], 0); });
  for (const id of rules) K.run(id);
  K.run(sum); K.settle(); runs.clear();
  K.set(cells[0], 10);
  r("settle", K.settle());
  r("most runs of one rule", Math.max(...runs.values()));
  r("total", K.table[total]);
  assert.equal(Math.max(...runs.values()), 1, "each rule ran once");
});

await bothAgree("removing a view that was never added changes nothing", (K, h, r) => {
  K.viewLayout(VIEW_LAYOUT_FIELDS);
  const b1 = K.addCells(VIEW_LAYOUT_FIELDS.span ?? 64), b2 = K.addCells(VIEW_LAYOUT_FIELDS.span ?? 64);
  const v1 = K.viewAdd(b1, -1);
  K.viewRemove(-1);
  const v2 = K.viewAdd(b2, -1);
  r("distinct views", v1 !== v2 && v1 >= 0 && v2 >= 0);
  assert.ok(v1 !== v2 && v1 >= 0 && v2 >= 0, "a view id is not handed out twice");
});

await bothAgree("a writer that re-links the rule a pull is holding: the walk follows the rule's reads, no other's", (K, h, r) => {
  // X reads s, b (W2 writes it) and a (W writes it). The host asks for X; W, run by the pull, rewires
  // X to read s alone. U and V are no part of X: V's old read of U's cell sits on the free list, where
  // a walk that went on down X's old reads would find it and run U.
  const cell = () => K.addCell(0, false);
  const s = cell(), s2 = cell(), a = cell(), b = cell(), xt = cell(), u = cell(), vt = cell();
  K.write(s, 1); K.write(s2, 1);
  const log = [], st = { vReads: true, act: false };
  const rule = (name, target, kind, edges, f) => { const id = K.addRule(target, kind, 0, edges, 0); h.bodies.set(id, () => { log.push(name); return f(); }); return id; };
  let X;
  const U = rule("U", u, KIND.BODY, [s2], () => K.table[s2] * 10);
  const V = rule("V", vt, KIND.DYNAMIC, [], () => { if (st.vReads) K.track(u); return 1; });
  const W = rule("W", a, KIND.BODY, [s], () => { if (st.act) { st.act = false; K.rewire(X, [s]); } return K.table[s]; });
  const W2 = rule("W2", b, KIND.BODY, [s], () => K.table[s] + 1);
  X = rule("X", xt, KIND.BODY, [s, b, a], () => K.table[a] + K.table[b]);
  for (const id of [U, V, W, W2, X]) K.run(id);
  K.settle();
  st.vReads = false; K.invalidate(V); K.settle();
  log.length = 0;
  K.write(s, 2); K.write(s2, 2);
  st.act = true;
  K.run(X);
  r("on the run", log.join(" "));
  assert.ok(!log.includes("U"), "the unrelated rule did not run in X's pull");
  K.settle();
  r("after", log.join(" "));
});

await bothAgree("150 host-asked runs between two settles each pull the writer: none is refused as a cycle", (K, h, r) => {
  // W writes a; before each of 150 runs of a new reader of a, W is woken again. A pull runs a writer
  // once, so it is not counted against the settle's limit of 100 runs.
  const s = K.addCell(0, false), a = K.addCell(0, false);
  const W = K.addRule(a, KIND.BODY, 0, [s], 0);
  h.bodies.set(W, () => K.table[s] * 10);
  K.run(W); K.settle();
  const outs = [], codes = [];
  for (let i = 1; i <= 150; i++) {
    K.write(s, i);
    const t = K.addCell(0, false), X = K.addRule(t, KIND.BODY, 0, [a], 0);
    h.bodies.set(X, () => K.table[a] + 1);
    codes.push(K.run(X)); outs.push(K.table[t]);
  }
  r("codes", [...new Set(codes)].join(","));
  r("last", outs[149]);
  assert.deepEqual([...new Set(codes)], [0], "every run answered");
  assert.equal(outs[149], 1501, "the 150th reader read the writer's newest value");
  r("settle", K.settle() >= 0);
  r("a", K.table[a]);
});

await bothAgree("heights that outgrow the queue are renumbered: order holds through a long churn", (K, h, r) => {
  // a window of 8 rules in a line; each step (2,600 of them) makes a rule on the end and disposes the one at the
  // start, so heights climb by one a step though the rules never number more than 9 — past the room
  // a kernel this small has, many times over. Every settle must run each live rule once, in line.
  const src = K.addCell(0, false);
  let cells = [src], line = [], order = [], worst = 0;
  const add = () => {
    const c = K.addCell(0, false), prev = cells[cells.length - 1];
    const id = K.addRule(c, KIND.BODY, 0, [prev], 0);
    h.bodies.set(id, () => { order.push(id); return K.table[prev] + 1; });
    K.run(id); cells.push(c); line.push(id);
  };
  for (let i = 0; i < 8; i++) add();
  K.settle();
  for (let step = 1; step <= 2600; step++) {
    add();
    if (line.length > 8) {
      // the oldest goes; the next now reads the source directly
      const gone = line.shift(); K.dispose(gone); h.bodies.delete(gone);
      const goneCell = cells.splice(1, 1)[0], first = line[0], firstCell = cells[1];
      K.rewire(first, [src]); h.bodies.set(first, () => { order.push(first); return K.table[src] + 1; });
      K.freeCell(goneCell); void firstCell;
    }
    order.length = 0;
    K.set(src, step * 10);
    const s = K.settle();
    if (s < 0) { r("failed at step", step); break; }
    const counts = new Map(); for (const id of order) counts.set(id, (counts.get(id) ?? 0) + 1);
    worst = Math.max(worst, ...counts.values());
    assert.deepEqual(order, line, "step " + step + ": each rule once, in line");
    assert.equal(K.table[cells[cells.length - 1]], step * 10 + line.length, "step " + step + ": the end of the line holds the new value");
  }
  r("most runs of one rule in a settle", worst);
  r("end", K.table[cells[cells.length - 1]]);
}, { extra_elems: 16, extra_cells: 64, extra_rules: 16, dyn_edges: 64, ring: 64, track_ring: 64, code_words: 64, consts: 16 });

await bothAgree("after-settle steps and change events loop until quiet", (K, h, r) => {
  const cell = K.addCell(0, false), out = K.addCell(0, false);
  const at = K.addCode([OP.LOAD, cell, OP.LOAD, cell, OP.ADD, OP.END]);
  const rule = K.addExprRule(out, 0, [cell], at, 6);
  K.own(out, rule);
  K.run(rule);
  h.onAfter(() => K.set(cell, 5));       // a step that writes: the settle loops back
  h.onChange(() => K.set(cell, 6));      // and so does a change event
  K.set(cell, 1);
  r("settle", K.settle());
  r("out", K.table[out]);
});

await bothAgree("suspend stops a rule; resume runs it once and re-wires", (K, h, r) => {
  const src = K.addCell(0, false), out = K.addCell(0, false);
  K.set(src, 1);
  const at = K.addCode([OP.LOAD, src, OP.END]);
  const rule = K.addExprRule(out, 0, [src], at, 3);
  K.own(out, rule);
  K.run(rule);
  K.suspend(rule);
  K.set(src, 2);
  r("settle while suspended", K.settle());
  r("out unchanged", K.table[out]);
  r("resume", K.resume(rule));
  r("out after resume", K.table[out]);
  K.set(src, 3);
  r("settle", K.settle());
  r("out follows again", K.table[out]);
});

await bothAgree("disposing a rule drops its edges and frees its cell", (K, h, r) => {
  const src = K.addCell(0, false), out = K.addCell(0, false);
  K.set(src, 1);
  const at = K.addCode([OP.LOAD, src, OP.END]);
  const rule = K.addExprRule(out, 0, [src], at, 3);
  K.own(out, rule);
  K.run(rule);
  r("owner", K.owner(out));
  K.dispose(rule);
  r("owner after dispose", K.owner(out));
  r("listened", K.listened(src) ? 1 : 0);
  K.set(src, 9);
  r("settle", K.settle());
  r("out frozen", K.table[out]);
  r("write now allowed", K.write(out, 5));
});

await bothAgree("rewiring replaces a rule's reads wholesale", (K, h, r) => {
  const a = K.addCell(0, false), b = K.addCell(0, false), out = K.addCell(0, false);
  K.set(a, 1); K.set(b, 2);
  const at = K.addCode([OP.LOAD, a, OP.END]);
  const rule = K.addExprRule(out, 0, [a], at, 3);
  K.own(out, rule);
  K.run(rule);
  // ⚠ ORDER IS NOT PART OF THE CONTRACT, and the two differ: the C prepends each
  // discovered edge to a list (so it reports them newest-first) while the
  // JavaScript one appends (oldest-first). Nothing documented promises an order,
  // and `deps` is a diagnostic — but it does mean the PULL visits a rule's
  // queued owners in a different order on the two kernels, which deserves a
  // ruling rather than a shrug. Compared as a set until there is one.
  r("deps", K.deps(rule).join(","));
  r("rewire", K.rewire(rule, [b]));
  r("deps2", K.deps(rule).join(","));
  K.set(a, 5);
  r("settle on old input", K.settle());
  K.set(b, 6);
  r("settle on new input", K.settle());
});

await bothAgree("the write ring carries host writes into the next settle", (K, h, r) => {
  const src = K.addCell(0, false), out = K.addCell(0, false);
  const at = K.addCode([OP.LOAD, src, OP.END]);
  const rule = K.addExprRule(out, 0, [src], at, 3);
  K.own(out, rule);
  K.run(rule);
  // the host's own path: write the table, then append the id to the ring
  K.table[src] = 12;
  K.ring[K.ringCount[0]++] = src;
  r("settle", K.settle());
  r("out", K.table[out]);
});

await bothAgree("a freed cell's subscribers survive, minus that edge", (K, h, r) => {
  const a = K.addCell(0, false), b = K.addCell(0, false), out = K.addCell(0, false);
  K.set(a, 1); K.set(b, 2);
  const at = K.addCode([OP.LOAD, a, OP.LOAD, b, OP.ADD, OP.END]);
  const rule = K.addExprRule(out, 0, [a, b], at, 6);
  K.own(out, rule);
  K.run(rule);
  K.freeCell(a);
  r("deps after free", K.deps(rule).join(","));
  K.set(b, 5);
  r("settle", K.settle());
  r("out", K.table[out]);
});

// The free list's LAST cell once looked live to the "already free" guard (its
// owner word was -2 - NONE = -1), so a second free of it closed the list into a
// cycle and one id went to two owners. (2026-10-17)
await bothAgree("a cell freed twice is handed out once", (K, h, r) => {
  const a = K.addCell(0, false), b = K.addCell(0, false);
  K.freeCell(b); K.freeCell(a);   // b is now the free list's last cell
  K.freeCell(b);
  const ids = [K.addCell(0, false), K.addCell(0, false), K.addCell(0, false)];
  r("ids", ids.join(","));
  r("distinct", new Set(ids).size);
  assert.equal(new Set(ids).size, 3, "three cells, three ids");
});

// Freeing or reusing a cell once reset its dirty flag and left its entry, so a
// recycled cell dirtied again was listed again: undrained, the C kernel's list
// ran past its table into the next one. (2026-10-17: a long scroll through a
// virtualized list, then a settle that never returned.)
await bothAgree("the dirty list holds a recycled cell once", (K, h, r) => {
  K.dirty();
  let c = K.addCell(0, false);
  for (let i = 0; i < 50; i++) { K.set(c, i + 1); K.freeCell(c); c = K.addCell(0, false); }
  const d = Array.from(K.dirty());
  r("dirty", d.join(","));
  assert.equal(d.length, new Set(d).size, "no cell listed twice");
});

await bothAgree("a REF cell carries the wake but no value", (K, h, r) => {
  const ref = K.addCell(1, false), out = K.addCell(0, false);   // kind 1 = REF
  const rule = K.addRule(out, KIND.BODY, 0, [ref], 0);
  let runs = 0;
  h.bodies.set(rule, () => { runs++; return runs; });
  K.own(out, rule);
  K.run(rule);
  r("runs", runs);
  K.touch(ref);
  r("settle", K.settle());
  r("runs after touch", runs);
  r("ref value untouched", K.table[ref]);
});


// ── the built-in VIEW rules (EVAL-KERNEL: the port into kernel-js) ──────────
// Random view trees laid out the way view.ts lays out View blocks; both kernels
// get the same tree, the same writes, the same rules, and must end identical.
const LAYOUT = Object.fromEntries(VIEW_LAYOUT_FIELDS.map((f, i) => [f, i]));
const NF = VIEW_LAYOUT_FIELDS.length;
function viewTree(K, seed, n) {
  let s = seed; const rnd = (m) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % m; };
  K.viewLayout(LAYOUT);
  const dpr = K.addCell(0, false); K.set(dpr, 2); K.viewDprCell(dpr);
  const base = K.addCells(n * NF);
  const views = [], bases = [];
  for (let i = 0; i < n; i++) {
    const b = base + i * NF; bases.push(b);
    const set = (f, v) => K.set(b + LAYOUT[f], v);
    set("x", rnd(400) - 60); set("y", rnd(300) - 60); set("width", i === 0 ? 800 : 20 + rnd(300)); set("height", i === 0 ? 600 : 20 + rnd(200));
    set("visible", rnd(9) === 0 ? 0 : 1);
    set("scale", rnd(3) === 0 ? 0.5 + rnd(20) / 10 : 1); set("scaleX", 1); set("scaleY", rnd(6) === 0 ? 0.7 : 1);
    set("rotation", rnd(4) === 0 ? rnd(90) - 45 : 0); set("skewX", rnd(6) === 0 ? rnd(30) - 15 : 0); set("skewY", 0);
    set("pivotX", rnd(80)); set("pivotY", rnd(60));
    set("$scrollsOn", rnd(3) === 0 ? 1 : 0); set("scrollX", rnd(50)); set("scrollY", rnd(120)); set("ignoreScroll", rnd(8) === 0 ? 1 : 0);
    set("rotateX", 0); set("rotateY", 0); set("translateZ", 0); set("ignoreClip", 0);
    const parent = i === 0 ? -1 : views[rnd(i)];
    views.push(K.viewAdd(b, parent));
  }
  return { views, bases, rnd, dpr };
}

await bothAgree("the visibility rule: random trees, transforms, scrolls, hidden ancestors", (K, h, r) => {
  const { views, bases, rnd, dpr } = viewTree(K, 11, 24);
  const rules = views.map((v) => K.visAdd(v, views[0]));
  r("added", rules.join(","));
  for (const rule of rules) K.run(rule);
  for (let round = 0; round < 6; round++) {
    for (let w = 0; w < 5; w++) {
      const b = bases[rnd(bases.length)], f = ["x", "y", "width", "scale", "rotation", "scrollY", "visible"][rnd(7)];
      K.set(b + LAYOUT[f], f === "visible" ? rnd(2) : f === "scale" ? 0.5 + rnd(15) / 10 : rnd(300) - 40);
    }
    if (round === 3) { K.set(dpr, 3); K.set(bases[5] + LAYOUT.rotateX, 20); }   // a 3D ancestor: the host's walk takes over
    r(`settle${round}`, K.settle() >= 0);
  }
  // reparent a view and rewire its rule
  K.viewParent(views[7], views[2]); r("rewire", K.visRewire(rules[7])); K.run(rules[7]);
  r("final", K.settle() >= 0);
});

await bothAgree("the auto-extent rule: footprints, percent-owned and hidden children, a 3D decline", (K, h, r) => {
  const { views, bases, rnd } = viewTree(K, 23, 10);
  const targetW = K.addCell(0, false), targetH = K.addCell(0, false);
  const kids = bases.slice(1, 8);
  const ew = K.extentAdd(0, targetW, [0xffffffff, ...kids]); r("ew", ew); r("ownW", K.own(targetW, ew));
  const eh = K.extentAdd(1, targetH, [0xffffffff, ...kids]); r("eh", eh); r("ownH", K.own(targetH, eh));
  K.run(ew); K.run(eh); r("w0", K.table[targetW]); r("h0", K.table[targetH]);
  // a percent binding owns one child's width: the extent skips that child
  const at = K.addCode([OP.CONST, K.addConst(50), OP.END]);
  const pct = K.addExprRule(kids[2] + LAYOUT.width, 4, [], at, 3); K.own(kids[2] + LAYOUT.width, pct); K.run(pct);
  r("s1", K.settle() >= 0); r("w1", K.table[targetW]);
  for (let w = 0; w < 8; w++) K.set(kids[rnd(kids.length)] + LAYOUT[["x", "y", "width", "height", "rotation", "visible"][rnd(6)]], rnd(200));
  r("s2", K.settle() >= 0); r("w2", K.table[targetW]); r("h2", K.table[targetH]);
  K.set(kids[4] + LAYOUT.translateZ, 30);   // out of the plane: declined, value kept
  r("s3", K.settle() >= 0); r("w3", K.table[targetW]);
  r("rewire", K.extentRewire(ew, [0xffffffff, ...kids.slice(0, 3)])); K.run(ew); r("w4", K.table[targetW]);
  // an author write displaces the yielding extent
  r("write", K.write(targetH, 77)); r("h5", K.table[targetH]);
});


// ── GROWTH: the capacities are an opening size, not a ceiling ────────────────
// Both kernels open tiny here and are driven far past it. The WebAssembly
// kernel grows between settles (the loader's reserve) and on a spent capacity
// at an allocating call; the JavaScript one grows as it goes. Either way the
// program sees nothing: the same values, the same host calls.
await bothAgree("tables grow past their opening capacities: cells, rules, reads, code, constants, views", (K, h, r) => {
  const cells = [];
  for (let i = 0; i < 300; i++) { const c = K.addCell(0, false); cells.push(c); K.set(c, i); }
  r("cells", K.cells());
  const outs = [];
  for (let i = 0; i < 120; i++) {
    const out = K.addCell(0, false);
    const a = cells[i], b = cells[(i * 7) % 300];
    const at = K.addCode([OP.LOAD, a, OP.LOAD, b, OP.ADD, OP.CONST, K.addConst(i), OP.ADD, OP.END]);
    const rule = K.addExprRule(out, 0, [a, b], at, 9);
    K.own(out, rule); K.run(rule); outs.push(out);
  }
  r("rules", K.rules());
  r("settle1", K.settle());
  for (let i = 0; i < 300; i += 3) K.set(cells[i], cells[i] * 2 + 1);
  r("settle2", K.settle());
  r("outs", outs.map((o) => K.table[o]).join(","));
  const bases = K.addCells(28 * 40);
  K.viewLayout(Object.fromEntries(VIEW_LAYOUT_FIELDS.map((f, i) => [f, i])));
  const views = [];
  for (let i = 0; i < 40; i++) views.push(K.viewAdd(bases + 28 * i, i === 0 ? -1 : views[(i - 1) >> 1]));
  r("views", views.join(","));
  r("fits", K.capacity >= K.cells() ? "yes" : "no");
  // after growing, the capacity IS the table's size as the kernel holds it, and
  // the table view spans exactly it (a view past the table reads memory that is
  // not the table; one past the memory's end fails, stranding every view after it)
  r("capacity is the table", K.capacity === K.tableSize() && K.table.length === K.capacity ? "yes" : `no: capacity ${K.capacity}, table ${K.tableSize()}, view ${K.table.length}`);
}, { extra_elems: 8, extra_cells: 64, extra_rules: 16, dyn_edges: 64, ring: 256, code_words: 64, consts: 8, track_ring: 256 });

// ── rule lifecycle under teardown ───────────────────────────────────────────
// A body can tear down the view that owns it — a reconcile discarding rows, an
// `exists` going false — and so dispose the very rule that is running. The id
// must not be handed out again while that run is on the stack, nothing may land
// for it, and it must reach the free list exactly once.

await bothAgree("a rule disposed by its own body lands nothing, and its id is freed once, after the run", (K, h, r) => {
  const src = K.addCell(0, false), out = K.addCell(0, false);
  const rule = K.addRule(out, KIND.BODY, FLAG.YIELDING, [src]);
  r("own", K.own(out, rule));
  h.bodies.set(rule, () => {
    K.dispose(rule);
    assert.notEqual(r("allocated while running", K.addRule(-1, KIND.BODY, 0, [])), rule, "the running rule's id is not handed out");
    return 42;
  });
  r("run", K.run(rule));
  assert.equal(r("nothing landed", K.table[out]), 0, "a disposed rule lands nothing");
  const a = K.addRule(-1, KIND.BODY, 0, []), b = K.addRule(-1, KIND.BODY, 0, []);
  assert.notEqual(a, b, "the freed id is handed out once");
  r("ids", `${a},${b}`);
});


// A body's reads become edges once it has run; the host grows the edge table
// first when they may not fit. A free list holding a few nodes is not room for
// a long batch — the batch must still land, with no capacity error.
await bothAgree("a long batch of reads lands though only a short free list is spare", (K, h, r) => {
  const cells = []; for (let i = 0; i < 40; i++) cells.push(K.addCell(0, false));
  const push = (v) => { K.trackRing[K.trackCount[0]++] = v; };
  const reader = (n) => { const rule = K.addRule(-1, KIND.DYNAMIC, 0, [], 0); h.bodies.set(rule, () => { for (let i = 0; i < n; i++) push(cells[i]); return 0; }); return rule; };
  const a = reader(6); K.run(a); K.dispose(a);         // six nodes back on the free list
  const b = reader(40); r("run", K.run(b));            // forty reads: more than the free list holds
  assert.ok(!h.log.some((l) => l.startsWith("error -7")), "no capacity error: " + h.log.filter((l) => l.startsWith("error")).join(", "));
  assert.equal(K.deps(b).length, 40, "every read became an edge");
}, { extra_elems: 16, extra_cells: 256, extra_rules: 64, dyn_edges: 12, ring: 64, track_ring: 256, code_words: 64, consts: 16 });


// What each table holds live (Health's report, memory.md): the same counts from
// both kernels, through allocation, freeing and reuse of every table.
await bothAgree("what is live in each table: counted alike through allocation, freeing and reuse", (K, h, r) => {
  const live0 = K.live();
  const cells = []; for (let i = 0; i < 20; i++) cells.push(K.addCell(0, false));
  const rules = []; for (let i = 0; i < 6; i++) { const rule = K.addRule(-1, KIND.DYNAMIC, 0, [], 0); h.bodies.set(rule, () => { K.trackRing[K.trackCount[0]++] = cells[i]; return 0; }); K.run(rule); rules.push(rule); }
  const short = K.addCode([1, 2, 3]), long = K.addCode(Array.from({ length: 70 }, (_, i) => i));
  const c1 = K.addConst(1.5);
  const delta = () => K.live().map((n, i) => n - live0[i]).join(",");
  r("after allocating", delta());
  for (const c of cells.slice(0, 10)) K.freeCell(c);
  K.dispose(rules[0]); K.dispose(rules[1]);
  r("after freeing", delta());
  K.addCell(0, false); K.addRule(-1, KIND.DYNAMIC, 0, [], 0);
  r("after reuse", delta());
  assert.equal(K.live().length, 6);
  assert.ok(K.live().every((n, i) => n <= K.highWater()[i] && K.highWater()[i] <= K.capacities()[i] || i >= 3), `live ≤ high water ≤ capacity: ${K.live()} / ${K.highWater()} / ${K.capacities()}`);
  r("unit bytes", K.unitBytes.join(","));
  void short; void long; void c1;
}, { extra_elems: 16, extra_cells: 256, extra_rules: 64, dyn_edges: 64, ring: 64, track_ring: 256, code_words: 256, consts: 16 });

// A queued rule the host runs now (a handler reading a computed dataset after its writes) is current:
// left in the queue, it ran again at every later read, and once more at the settle.
await bothAgree("a queued rule run on request leaves the queue, and is queued again by the next write it reads", (K, h, r) => {
  const c = K.addCell(0, false); let runs = 0;
  const rule = K.addRule(-1, KIND.DYNAMIC, 0, [], 0);
  h.bodies.set(rule, () => { runs++; K.trackRing[K.trackCount[0]++] = c; return 0; });
  K.run(rule); K.write(c, 1); K.flush();
  r("woken", K.stateOf(rule) & 1);
  K.run(rule); r("after running", K.stateOf(rule) & 1);
  K.settle(); r("runs after a settle", runs); assert.equal(runs, 2);
  K.write(c, 2); K.settle(); r("woken again", runs); assert.equal(runs, 3);
}, { extra_elems: 16, extra_cells: 64, extra_rules: 16, dyn_edges: 32, ring: 64, track_ring: 64, code_words: 64, consts: 16 });

// A rule woken and run again from inside its own run: the outer run lands its older value over the
// newer one, so the rule must still be queued for the settle to put right.
for (const from of ["settle", "host run"]) await bothAgree(`a rule run again inside its own run ends on what its input holds (${from})`, (K, h, r) => {
  const c = K.addCell(0, false), t = K.addCell(0, false); let armed = false, inner = false;
  K.write(c, 1);
  const rule = K.addRule(t, KIND.DYNAMIC, 0, [], 0);
  h.bodies.set(rule, () => {
    K.trackRing[K.trackCount[0]++] = c; const v = K.table[c];
    if (armed && !inner) { inner = true; K.write(c, v + 1); K.flush(); K.run(rule); inner = false; armed = false; }
    return v;
  });
  K.run(rule);
  armed = true; K.write(c, 10); if (from === "host run") K.run(rule);
  K.settle(); r("holds", K.table[t]); assert.equal(K.table[t], 11);
}, { extra_elems: 16, extra_cells: 64, extra_rules: 16, dyn_edges: 64, ring: 64, track_ring: 64, code_words: 64, consts: 16 });

summarize("kernel-conformance");
