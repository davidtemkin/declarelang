import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./harness.mjs";

const dir = tempDir("focused-input-retirement-");
const file = join(dir, "app.declare");
const check = join(dir, "check.mjs");
writeFileSync(file, `schema Row [ id: string, name: string ]

class Crumb [ layout: SimpleLayout [ axis = x, spacing = 6, align = center ],
    last: boolean = { classroot.rowIndex == app.count - 1 },
    Text [ visible = { !classroot.last }, text = :name ],
    name: TextInput [ visible = { classroot.last }, width = 120, commitOn = "end",
        value = { :name ?? "" },
        commit(v: string) { app.said = v }
        ]
    ]

App [ width = 500, height = 200, theme = SanFrancisco,
    count: number = 3,
    said: string = "",
    take(n: number) -> Row[] {
        return [({ id: "a", name: "One" }), ({ id: "b", name: "Two" }), ({ id: "c", name: "Three" })].slice(0, n)
        },
    rows: Dataset [ schema = [ rows[]: Row ], contents = { { rows: app.take(app.count) } } ],
    list: View [ datapath = { app.rows.value }, layout: SimpleLayout [ axis = x, spacing = 6, align = center ],
        Crumb [ datapath = :rows[] ]
        ],
    shorter: Button [ y = 80, label = "Shorter", onClick() { app.count = app.count - 1 } ]
    ]`);
writeFileSync(check, `export default async ({drive, expect, page}) => {
  page.on("pageerror", e => console.log(e.stack));
  await drive.click("app.shorter");
  await drive.settleMotion();
  expect(await drive.read("app.said")).toBe("");
  await drive.selectAll("app.list.1.name");
  await drive.type("Edited");
  await drive.click("app.shorter");
  await drive.settleMotion();
  expect(await drive.read("app.said")).toBe("Edited");
};`);
const verify = (program, script) => {
  const result = spawnSync(process.execPath, ["tools/verify.mjs", program, "--assert", script], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
};
// a field edited and left as its row goes: what its element reports afterwards reaches no one
verify(file, check);

// The row whose field was built first goes, then another: the rows share the field's height rule,
// and one that binds it for itself computes its own field's height, not the first one's.
const file2 = join(dir, "first.declare");
const check2 = join(dir, "first.mjs");
writeFileSync(file2, `schema Row [ id: string, name: string ]

class Crumb [ layout: SimpleLayout [ axis = x, spacing = 6, align = center ],
    name: TextInput [ width = 120, accessibilityLabel = "Name", value = { :name ?? "" },
        commit(v: string) { app.said = v } ]
    ]

App [ width = 600, height = 200, theme = SanFrancisco,
    said: string = "",
    keep: string[] = { ["a", "b", "c"] },
    take(keep: string[]) -> Row[] {
        return [({ id: "a", name: "One" }), ({ id: "b", name: "Two" }), ({ id: "c", name: "Three" })].filter((r) => keep.includes(r.id))
        },
    rows: Dataset [ schema = [ rows[]: Row ], contents = { { rows: app.take(app.keep) } } ],
    list: View [ datapath = { app.rows.value }, layout: SimpleLayout [ axis = x, spacing = 6, align = center ],
        Crumb [ datapath = :rows[] ]
        ],
    first: Button [ y = 80, label = "Drop first", onClick() { app.keep = app.keep.slice(1) } ],
    last: Button [ y = 80, x = 160, label = "Drop last", onClick() { app.keep = app.keep.slice(0, -1) } ]
    ]`);
writeFileSync(check2, `export default async ({drive, expect, page}) => {
  page.on("pageerror", e => console.log(e.stack));
  const tall = await drive.read("app.list.0.name.height");
  await drive.click("app.first");
  await drive.settleMotion();
  await drive.click("app.last");
  await drive.settleMotion();
  expect((await drive.read("app.rows.value.rows")).map((r) => r.id)).toEqual(["b"]);
  expect(await drive.read("app.list.0.name.height")).toBe(tall);
};`);
verify(file2, check2);
