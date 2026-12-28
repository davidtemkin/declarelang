// How a program gets the library's classes: what an automatic file includes comes with it, a class
// the program has not included is reported with the line that includes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { compileProgram } from "../compiler/dist/declarec.js";

const originDir = fileURLToPath(new URL("../apps/", import.meta.url));
const build = (src) => compileProgram(src, { originDir });
const names = (r) => { assert.deepEqual(r.errors.map((e) => e.message), []); return r.program.classes.map((c) => c.name); };

test("a file an automatic library file includes is loaded with it", async () => {
  const has = names(await build(`App [ theme: MountainView [ ], Checkbox [ label = "x" ] ]`));
  for (const c of ["MountainView", "MountainViewCheckMark", "MaterialIcon"]) assert.ok(has.includes(c), c);
});

test("a library class that needs an include is reported with the line to add", async () => {
  const line = /'Redmond2001' is in the library, .* add: include \[ "themes\/redmond2001\/redmond2001\.declare" \]/;
  for (const src of [
    `App [ theme: Redmond2001 [ ] ]`,
    `class Mine extends Redmond2001 [ ]\nApp [ theme: Mine [ ] ]`,
    `App [ onInit() { const t = new Redmond2001() } ]`,
  ]) assert.match((await build(src)).errors.map((e) => e.message).join("\n"), line, src);
  const has = names(await build(`include [ "themes/redmond2001/redmond2001.declare" ]\nApp [ theme: Redmond2001 [ ] ]`));
  assert.ok(has.includes("Redmond2001ButtonFace"));
});
