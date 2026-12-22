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
module.exports = { moveNoReplace };
