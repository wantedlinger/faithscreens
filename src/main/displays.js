// Decides what to do with the output windows when a screen is unplugged or
// plugged back in. Pure logic, so it can be tested without real hardware.
//
// placed:  { main: displayId | null, ... }   where each open output is fullscreen
// waiting: Set of outputs whose screen went away while they were showing
// target:  (which) => displayId | null       where the output should open now
function planDisplayChange({ displayIds, placed, waiting, target }) {
  const ids = new Set(displayIds.map(String));
  const close = [];
  const open = [];
  for (const which of ['main', 'stage', 'stream']) {
    const at = placed[which];
    if (at != null && !ids.has(String(at))) { close.push(which); continue; }
    if (at == null && waiting.has(which) && target(which) != null) open.push(which);
  }
  return { close, open };
}

module.exports = { planDisplayChange };
