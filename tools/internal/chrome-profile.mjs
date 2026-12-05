// chrome-profile — removing a Chrome profile the tools made, and what Chrome made
// for it outside it.
//
// On a Mac, Chrome keeps a profile's singleton socket in a folder of its own in the
// system temp folder (`com.google.chrome.for.testing.XXXXXX/SingletonSocket`), linked
// from the profile, and does not remove it when it is killed. They built up, hundreds
// of them, one per Chrome a run ever started. The link says where it is, so a
// profile's removal takes it too.
import { readlinkSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Remove a profile folder, and the socket folder Chrome made for it. */
export function removeProfileDir(dir) {
  for (const p of [dir, join(dir, "profile")]) {
    try {
      const target = readlinkSync(join(p, "SingletonSocket"));
      const holder = dirname(target);
      if (basename(target) === "SingletonSocket" && /^(com\.google\.chrome|org\.chromium)/i.test(basename(holder)))
        rmSync(holder, { recursive: true, force: true });
    } catch { /* no socket link here */ }
  }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}
