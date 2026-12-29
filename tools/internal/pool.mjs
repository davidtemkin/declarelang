// pool.mjs — a build step's work, shared across processor cores.
//
// The steps that compile many programs (doc/extract.mjs, prewarm.mjs) hand each one to a worker
// process and take the answers in whatever order they come; each step writes what it writes in its
// own order, so the result does not depend on how many workers there were.
//
// HOW MANY. Half the cores, at most six, and no more than the memory holds (a worker compiling
// large programs grows past a gigabyte). DECLARE_JOBS sets it: `DECLARE_JOBS=1 npm run derive` is
// one core, for a machine with other work to do. The workers run at a low priority either way, so
// what a person is doing on the machine comes first.
import { fork } from "node:child_process";
import { writeSync } from "node:fs";
import { availableParallelism, totalmem, constants, setPriority } from "node:os";

export const JOBS = Math.max(1, Math.floor(Number(process.env.DECLARE_JOBS))
  || Math.min(6, Math.floor(availableParallelism() / 2), Math.floor(totalmem() / 5e9)));

// What derive.mjs shows while a rule runs: a count, on the line that names the rule. It hands a rule
// this descriptor for it, since the rule's own output is kept for when it fails.
const progress = (text) => { if (process.env.DERIVE_PROGRESS) try { writeSync(Number(process.env.DERIVE_PROGRESS), text); } catch { /* nobody is watching */ } };

/** Workers running `file` (a module that calls serve, below), started as they are needed. `of`: how
 *  many jobs there will be, where that is known (the count shows quarters; else every fifty). */
export function pool(file, { of = 0, jobs = JOBS } = {}) {
  const idle = [], all = new Set(), waiting = [];
  let done = 0;
  const count = () => {
    done++;
    if (of > 0 ? done < of && Math.floor(done * 4 / of) > Math.floor((done - 1) * 4 / of) : done % 50 === 0) progress(of > 0 ? ` ${done}/${of}` : ` ${done}`);
  };
  const start = () => {
    const p = fork(file, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    all.add(p);
    p.on("message", ({ value, error }) => { const t = p.task; p.task = null; idle.push(p); count(); error === undefined ? t.done(value) : t.fail(new Error(error)); next(); });
    p.on("exit", (code, signal) => { all.delete(p); if (p.task) p.task.fail(new Error(`a build worker stopped (${signal ?? `exit ${code}`}) at ${JSON.stringify(p.task.job).slice(0, 200)}`)); });
    return p;
  };
  const next = () => {
    while (waiting.length > 0) {
      const p = idle.pop() ?? (all.size < jobs ? start() : null);
      if (p === null) return;
      p.task = waiting.shift();
      p.send(p.task.job);
    }
  };
  return {
    run: (job) => new Promise((done, fail) => { waiting.push({ job, done, fail }); next(); }),
    close: () => { for (const p of all) p.disconnect(); },
  };
}

/** A worker's side: answer each job with `work(job)`. */
export function serve(work) {
  try { setPriority(constants.priority.PRIORITY_LOW); } catch { /* as it is, then */ }
  process.on("message", async (job) => {
    try { process.send({ value: await work(job) }); } catch (e) { process.send({ error: e?.stack ?? String(e) }); }
  });
  process.on("disconnect", () => process.exit(0));
}
