// boot-perf — the page boot's stages on the performance timeline, and `window.__declarePerf`: what
// the startup benchmarks read, on either runtime's page boot (boot-page.js; an engine build's entry).

// Every boot stage lands on the PERFORMANCE TIMELINE as a `declare:<stage>`
// measure (startTime is relative to navigation start, so overlapping stages —
// the compiler load and the source fetch run in parallel — read as a real
// waterfall in devtools or from a harness). `window.__declarePerf` carries the
// summary: { stages, path, completed } and a `done` promise that resolves at
// the first PAINTED frame after render — the number everything leads to.
export const perfStage = (name) => {
  const startMark = `declare:${name}:start`;
  performance.mark(startMark);
  return {
    end() {
      try { performance.measure(`declare:${name}`, startMark); } catch { /* timeline API absent */ }
    },
  };
};
export const perfDone = (() => {
  let signal;
  const done = new Promise((r) => { signal = r; });
  window.__declarePerf = { done, completed: false };
  return (path) => {
    const stages = performance.getEntriesByType("measure")
      .filter((m) => m.name.startsWith("declare:"))
      .map((m) => ({ stage: m.name.slice(8), start: +m.startTime.toFixed(1), dur: +m.duration.toFixed(1) }));
    Object.assign(window.__declarePerf, { stages, path, completed: true });
    signal(window.__declarePerf);
  };
})();
