// Runs the local test suite one step after another and stops at the first failure.
//   LAYR_BIN=<layr-executable or wrapper> npm test     (needs a display; on Linux without one use xvfb-run or DISPLAY=:NN)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const bin = process.env.LAYR_BIN;
if (!bin) { console.error('LAYR_BIN is not set. Example: LAYR_BIN=/path/to/layr npm test'); process.exit(2); }
try { fs.accessSync(bin, fs.constants.X_OK); if (!fs.statSync(bin).isFile()) throw new Error('not a file'); }
catch (e) { console.error(`LAYR_BIN is not an executable file: ${bin}`); process.exit(2); }

const steps = [
  ['Smoke test', ['build/smoke-test.mjs', bin]],
  ['Fingerprint check', ['build/fingerprint.mjs', bin, 'check', 'build/fingerprint-ref-3.10.0-main.json']],
  ['Close timeout', ['build/test-close-timeout.mjs', bin]],
  ['Ensure draft', ['build/test-ensure-draft.mjs']],
];
const results = [];
for (const [name, args] of steps) {
  console.log(`\n=== ${name} ===`);
  const t = Date.now();
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  const ok = r.status === 0; results.push(`${ok ? 'OK  ' : 'FAIL'} ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  if (!ok) { console.log('\n' + results.join('\n') + `\nStopped at the first failure: ${name}`); process.exit(r.status || 1); }
}
console.log('\n' + results.join('\n') + '\nAll tests passed.');
