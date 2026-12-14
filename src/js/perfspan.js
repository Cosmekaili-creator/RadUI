// SPDX-License-Identifier: AGPL-3.0-or-later
// `performance.measure` over a span of work: `const end = span('radui:mount'); ...; end();`. The e2e cache suite reads these
// measures to say where a long task went (they show in the browser's performance panel too). No effect on behaviour.

export function span(name) {
  const perf = globalThis.performance;
  if (!perf || typeof perf.mark !== 'function' || typeof perf.measure !== 'function') return () => {};
  perf.mark(`${name}:start`);
  return () => {
    perf.mark(`${name}:end`);
    perf.measure(name, `${name}:start`, `${name}:end`);
    if (typeof perf.clearMarks === 'function') {
      perf.clearMarks(`${name}:start`);
      perf.clearMarks(`${name}:end`);
    }
  };
}
