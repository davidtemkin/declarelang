// The release this runtime and its compiler are: package.json's version, written
// here by `release.mjs --scaffold` and held equal to it by test/release.test.mjs.
// The compiler compares a program's `declareVersion [ "…" ]` with it (migration.md
// §2.1, compiler/src/version.ts); RuntimeMetrics reports it (environment.version).
export const DECLARE_VERSION = "0.7.1";
//# sourceMappingURL=version.js.map