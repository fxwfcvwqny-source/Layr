'use strict';
// File and startup helpers of the main process. No Electron here; platform, file system and waiting are parameters (build/test-mainutil.mjs).
const fs = require('fs');

// Rename without ever replacing an existing target. If the old name cannot be removed (file locked), the new one is taken back.
function moveNoReplace(src, target, fsx = fs) {
  try { fsx.linkSync(src, target); }
  catch (e) {
    if (e.code === 'EEXIST' || fsx.existsSync(target)) return { error: 'exists' };
    try { fsx.renameSync(src, target); } catch (x) { return { error: 'fs', msg: String(x && x.code || x) }; }   // no hard links on this drive
    return { ok: true };
  }
  try { fsx.unlinkSync(src); }
  catch (e) { try { fsx.unlinkSync(target); } catch (x) {} return { error: 'fs', msg: String(e && e.code || e) }; }
  return { ok: true };
}
// Windows: a virus scanner, sync client or viewer can hold the target for a moment. Retry with growing pauses, then say so.
// check (optional) runs right before every attempt; false means the target is no longer the one to replace: CHANGED.
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function replaceFile(tmp, target, { platform = process.platform, fsx = fs, wait = sleepSync, delays = [50, 100, 200, 400, 800], check } = {}) {
  for (let i = 0; ; i++) {
    if (check && !check()) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
    try { fsx.renameSync(tmp, target); return; }
    catch (e) {
      if (platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      // EACCES is a matter of rights as often as of an open file: do not claim another program holds it
      if (i >= delays.length) throw Object.assign(new Error('locked'), { code: e.code === 'EACCES' ? 'DENIED' : 'LOCKED' });
      wait(delays[i]);
    }
  }
}
// Files handed over by a second start wait here until the page listens (start, reload after a crash)
// More than OPEN_MAX waiting: the first ones are kept, overflow() tells about every file that is left out
const OPEN_MAX = 100;
function openQueue(deliver, overflow = () => {}, max = OPEN_MAX) {
  const q = []; let ready = false, closed = false, held = false;
  const flush = () => { while (ready && !held && q.length) deliver(q.shift()); };
  return { push(x) { if (closed) return; if (ready && !held) return deliver(x); if (q.length >= max) return overflow(); q.push(x); },
    setReady(on) { ready = on; if (on) closed = false; flush(); },
    ready() { return ready; },   // the page listens
    hold(on) { held = on; flush(); },   // the close question is open
    take() { return q.splice(0); },   // the window closes: what still waits goes elsewhere
    close() { ready = false; closed = true; q.length = 0; } };   // the page is gone for good
}
// Folders are replaced through a backup next to them, <dst>.previous (never inside a temporary folder that is deleted).
// A lone backup is the only copy left: put it back. An existing dst is never touched.
function restorePrevious(dst, fsx = fs) { const bak = dst + '.previous'; if (!fsx.existsSync(dst) && fsx.existsSync(bak)) fsx.renameSync(bak, dst); }
// Put src in the place of dst. The backup is deleted only after a successful swap; if the swap fails it is restored, with retries.
function replaceDir(src, dst, { fsx = fs, wait = sleepSync, delays = [100, 300, 800] } = {}) {
  const bak = dst + '.previous', drop = () => fsx.rmSync(bak, { recursive: true, force: true });
  restorePrevious(dst, fsx);
  if (fsx.existsSync(dst)) { drop(); fsx.renameSync(dst, bak); }
  try { fsx.renameSync(src, dst); }
  catch (e) {
    for (let i = 0; ; i++) {
      try { restorePrevious(dst, fsx); break; }
      catch (x) { if (i >= delays.length) break; wait(delays[i]); }   // still locked: the backup stays and is restored at the next look
    }
    throw e;
  }
  try { drop(); } catch (e) {}
}
// Place of a window torn off at the mouse pointer: the tab bar ends up near the pointer, the window stays inside the work area of that
// display. at: pointer { x, y }, size: { width, height }, area: work area { x, y, width, height }; x and y can be negative (display left of or above the main one)
function placeWindow(at, size, area) {
  const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height);
  const fit = (v, lo, room) => Math.round(Math.max(lo, Math.min(v, lo + room)));
  return { x: fit(at.x - 120, area.x, area.width - width), y: fit(at.y - 20, area.y, area.height - height), width, height };
}
// A tab dragged over the tab bar of another window. The bar is reported by the page (pixels inside its content area): anything else is null.
function barRect(r) {
  const v = r ? [r.x, r.y, r.width, r.height] : [];
  return v.length && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0 ? { x: v[0], y: v[1], width: v[2], height: v[3] } : null;
}
// Id of the window whose tab bar is at the pointer. wins: { id, bounds: content area on screen, bar: barRect or null, order: higher = focused later },
// visible windows only. The window the drag comes from wins wherever it covers, else the one focused last; a bar counts only inside its content area
function barHit(at, wins, source) {
  const inside = (p, r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
  const under = wins.filter(w => inside(at, w.bounds));
  if (under.some(w => w.id === source)) return null;
  const top = under.sort((a, b) => b.order - a.order)[0];
  return top && top.bar && inside({ x: at.x - top.bounds.x, y: at.y - top.bounds.y }, top.bar) ? top.id : null;
}
// Native Wayland gives no usable screen positions of pointer and windows. ozone: the --ozone-platform switch
const nativeWayland = (platform, env, ozone) => platform === 'linux' && !!env.WAYLAND_DISPLAY && ozone !== 'x11';
module.exports = { barRect, barHit, nativeWayland, placeWindow, moveNoReplace, replaceFile, OPEN_MAX, openQueue, restorePrevious, replaceDir };
