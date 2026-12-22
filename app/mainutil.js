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
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function replaceFile(tmp, target, { platform = process.platform, fsx = fs, wait = sleepSync, delays = [50, 100, 200, 400, 800] } = {}) {
  for (let i = 0; ; i++) {
    try { fsx.renameSync(tmp, target); return; }
    catch (e) {
      if (platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      if (i >= delays.length) throw Object.assign(new Error('locked'), { code: 'LOCKED' });
      wait(delays[i]);
    }
  }
}
// Files handed over by a second start wait here until the page listens (start, reload after a crash)
function openQueue(deliver) {
  const q = []; let ready = false;
  return { push(x) { if (ready) deliver(x); else q.push(x); }, setReady(on) { ready = on; while (ready && q.length) deliver(q.shift()); } };
}
module.exports = { moveNoReplace, replaceFile, openQueue };
