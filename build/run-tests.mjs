// Runs the local test suite one step after another and stops at the first failure.
//   LAYR_BIN=<layr-executable or wrapper> npm test     (needs a display; on Linux without one use xvfb-run or DISPLAY=:NN)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const rel = f => fileURLToPath(new URL('../' + f, import.meta.url));

const bin = process.env.LAYR_BIN;
if (!bin) { console.error('LAYR_BIN is not set. Example: LAYR_BIN=/path/to/layr npm test'); process.exit(2); }
try { fs.accessSync(bin, fs.constants.X_OK); if (!fs.statSync(bin).isFile()) throw new Error('not a file'); }
catch (e) { console.error(`LAYR_BIN is not an executable file: ${bin}`); process.exit(2); }

// [name, args, timeout in ms]
const steps = [
  ['Smoke test', ['build/smoke-test.mjs', bin], 25 * 60e3],
  ['Fingerprint check', ['build/fingerprint.mjs', bin, 'check', 'build/fingerprint-ref-3.10.0-main.json'], 5 * 60e3],
  ['Close timeout', ['build/test-close-timeout.mjs', bin], 5 * 60e3],
  ['Ensure draft', ['build/test-ensure-draft.mjs'], 5 * 60e3],
];
const results = [];
for (const [name, args, ms] of steps) {
  console.log(`\n=== ${name} ===`);
  const t = Date.now();
  const r = spawnSync(process.execPath, args.map(a => a.startsWith('build/') ? rel(a) : a), { stdio: 'inherit', cwd: root, timeout: ms, killSignal: 'SIGKILL' });
  const timedOut = r.error && r.error.code === 'ETIMEDOUT';
  if (timedOut) console.error(`\n"${name}" timed out after ${ms / 60e3} min and was killed.`);
  const ok = r.status === 0; results.push(`${ok ? 'OK  ' : 'FAIL'} ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  if (!ok) { console.log('\n' + results.join('\n') + `\nStopped at the first failure: ${name}`); process.exit(r.status || 1); }
}
console.log('\n' + results.join('\n') + '\nAll tests passed.');
