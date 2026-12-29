// Runs the local test suite one step after another and stops at the first failure.
//   LAYR_BIN=<layr-executable or wrapper> npm test     (needs a display; on Linux without one use xvfb-run or DISPLAY=:NN)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const rel = f => fileURLToPath(new URL('../' + f, import.meta.url));

const bin = process.env.LAYR_BIN;
if (!bin) { console.error('LAYR_BIN is not set. Example: LAYR_BIN=/path/to/layr npm test'); process.exit(2); }
try { fs.accessSync(bin, fs.constants.X_OK); if (!fs.statSync(bin).isFile()) throw new Error('not a file'); }
catch (e) { console.error(`LAYR_BIN is not an executable file: ${bin}`); process.exit(2); }

const SKIPPED = 77;   // exit code of a test file that could not run here (needs an unpackaged Layr)
// [name, args, timeout in ms]
const steps = [
  ['Markdown link check', ['build/test-md-link.mjs'], 60e3],
  ['Docx ZIP reader', ['build/test-docx-zip.mjs'], 2 * 60e3],
  ['Main process helpers', ['build/test-mainutil.mjs'], 60e3],
  ['Smoke test', ['build/smoke-test.mjs', bin], 25 * 60e3],
  ['Fingerprint check', ['build/fingerprint.mjs', bin, 'check', 'build/fingerprint-ref-3.10.0-main.json'], 5 * 60e3],
  ['Close timeout', ['build/test-close-timeout.mjs', bin], 5 * 60e3],
  ['Markdown drafts and recovery', ['build/test-md-recovery.mjs', bin], 10 * 60e3],
  ['Markdown and Word surface', ['build/test-md-ui.mjs', bin], 5 * 60e3],
  ['Word editing', ['build/test-docx-edit.mjs', bin], 20 * 60e3],
  ['Multiple windows', ['build/test-windows.mjs', bin], 20 * 60e3],
  ['Open with (command line)', ['build/test-open-args.mjs', bin], 5 * 60e3],
  ['Closing and recovery', ['build/test-close-recovery.mjs', bin], 15 * 60e3],
  ['Ensure draft', ['build/test-ensure-draft.mjs'], 5 * 60e3],
  ['Timeout kills process group', ['build/test-run-tests-timeout.mjs'], 2 * 60e3],
];
// Test hook for build/test-run-tests-timeout.mjs: run only this (hanging) dummy script with a short timeout instead of the real steps
if (process.env.LAYR_RUN_TESTS_DUMMY) steps.splice(0, steps.length, ['Dummy', [process.env.LAYR_RUN_TESTS_DUMMY], +process.env.LAYR_RUN_TESTS_DUMMY_MS || 1500]);

// Runs one step in its own process group, so a timeout also ends grandchildren (Electron and its helpers), not only the node process.
const killTree = child => { try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-child.pid, 'SIGKILL'); } catch (e) { try { child.kill('SIGKILL'); } catch (x) {} } };
let current = null;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { if (current) killTree(current); process.exit(130); });
const runStep = (argv, ms) => new Promise(resolve => {
  const child = current = spawn(process.execPath, argv, { stdio: 'inherit', cwd: root, detached: process.platform !== 'win32' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child); }, ms);
  child.on('error', () => { clearTimeout(timer); resolve({ status: 1, timedOut }); });
  child.on('close', (code, signal) => { clearTimeout(timer); current = null; if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) {} } resolve({ status: timedOut ? null : (code === null && signal ? 1 : code), timedOut }); });
});
const results = [];
for (const [name, args, ms] of steps) {
  console.log(`\n=== ${name} ===`);
  const t = Date.now();
  const r = await runStep(args.map(a => a.startsWith('build/') ? rel(a) : a), ms);
  const timedOut = r.timedOut;
  if (timedOut) console.error(`\n"${name}" timed out after ${ms >= 60e3 ? ms / 60e3 + ' min' : ms / 1e3 + ' s'} and was killed (with its child processes).`);
  const skip = r.status === SKIPPED, ok = r.status === 0 || skip; results.push(`${skip ? 'SKIP' : ok ? 'OK  ' : 'FAIL'} ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  if (!ok) { console.log('\n' + results.join('\n') + `\nStopped at the first failure: ${name}`); process.exit(r.status || 1); }
}
const skipped = results.filter(x => x.startsWith('SKIP')).length;
console.log('\n' + results.join('\n') + (skipped ? `\nNo failures, ${skipped} skipped.` : '\nAll tests passed.'));
