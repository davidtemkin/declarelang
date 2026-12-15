// A BODY THAT NAMES `Keyboard` STILL GETS ITS `parent` AND `classroot`. askingKeys wraps such a
// body in `function (this, ...args)`; usesOf read the wrapper's parameters, found no names, and
// handed the body null for both. Pins: one press() that uses parent, classroot and
// Keyboard.isDown together gets all three, held or not, and nothing is thrown.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compile } from "../compiler/dist/compile-node.js";
import { parseProgram } from "../runtime/dist/parser.js";
import { instantiate, settle, Keys } from "../runtime/dist/index.js";
import { applyDeps } from "../runtime/dist/deps.js";

const SRC = `class Chip [ height = 22,
    wid: number = 7,
    b: Control [ height = 22, width = 40,
        press() { app.hit(classroot.wid + parent.height * 100, Keyboard.isDown("ShiftLeft")) },
        TextLabel [ text = "k" ] ]
    ]
App [ width = 200, height = 100,
    got: number = -1,
    hit(n: number, s?: boolean) { got = n + ((s ?? false) ? 1000 : 0) },
    chip: Chip []
    ]`;

const r = await compile(SRC, {});
assert.equal(r.errors.length, 0, "compiles: " + r.errors.map((e) => e.message).join("; "));
const program = parseProgram(r.source);
applyDeps(program, r.deps);
const app = instantiate(program);
settle();

await test("press() naming Keyboard, classroot and parent gets both objects", async () => {
  Keys.clearHeld();
  app.chip.b.press();
  assert.equal(app.got, 7 + 22 * 100, "classroot and parent were handed over");
});

await test("and Keyboard.isDown still answers", async () => {
  Keys.keyDown({ code: "ShiftLeft", key: "Shift", shift: true, ctrl: false, alt: false, meta: false, repeat: false });
  app.chip.b.press();
  Keys.clearHeld();
  assert.equal(app.got, 7 + 22 * 100 + 1000, "the held key was seen");
});

summarize("keyboard-classroot");
