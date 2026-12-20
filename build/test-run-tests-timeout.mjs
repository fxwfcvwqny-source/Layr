// Test for the timeout in run-tests.mjs: a hanging dummy step that has a grandchild must be killed together with it.
// Run: node build/test-run-tests-timeout.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
const pidFile = path.join(dir, 'grandchild.pid'), dummy = path.join(dir, 'hang.mjs');
// the dummy spawns a grandchild that records its pid and hangs, then hangs itself
fs.writeFileSync(dummy, `import { spawn } from 'node:child_process'; import fs from 'node:fs';
const c = spawn(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)', ${JSON.stringify(pidFile)}], { stdio: 'ignore' });
setInterval(() => {}, 1000);`);
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); if (!cond) failed++; };
// a killed process whose parent is gone can stay a zombie for a while (no init to reap it): that counts as dead
const alive = pid => { try { process.kill(pid, 0); } catch (e) { return e.code === 'EPERM'; }
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /, '')[0] !== 'Z'; } catch (e) { return true; } };
const t0 = Date.now();
const r = spawnSync(process.execPath, [path.join(root, 'build/run-tests.mjs')], { cwd: root, encoding: 'utf8', timeout: 30000,
  env: { ...process.env, LAYR_BIN: process.execPath, LAYR_RUN_TESTS_DUMMY: dummy, LAYR_RUN_TESTS_DUMMY_MS: '1500' } });
const ms = Date.now() - t0;
let gpid = 0; try { gpid = +fs.readFileSync(pidFile, 'utf8'); } catch (e) {}
await new Promise(res => setTimeout(res, 500));
const gAlive = gpid > 0 && alive(gpid);
if (gAlive) { try { process.kill(gpid, 'SIGKILL'); } catch (e) {} } // clean up after a failing run
ok('run-tests ends a hanging step after its timeout with a non-zero exit', r.status === 1 && ms < 15000 && /timed out after 1\.5 s/.test(r.stderr), { status: r.status, ms });
ok('the grandchild of the hanging step was started and is gone after the timeout', gpid > 0 && !gAlive, { gpid, gAlive });
// SIGHUP (closing the terminal) must also end the step's process group: no orphaned Electron
if (process.platform !== 'win32') {
  fs.rmSync(pidFile, { force: true });
  const rt = spawn(process.execPath, [path.join(root, 'build/run-tests.mjs')], { cwd: root, stdio: 'ignore',
    env: { ...process.env, LAYR_BIN: process.execPath, LAYR_RUN_TESTS_DUMMY: dummy, LAYR_RUN_TESTS_DUMMY_MS: '60000' } });
  const rtExit = new Promise(res => rt.on('close', (code, sig) => res({ code, sig })));
  for (let k = 0; k < 100 && !fs.existsSync(pidFile); k++) await new Promise(res => setTimeout(res, 100));
  await new Promise(res => setTimeout(res, 200));
  let hpid = 0; try { hpid = +fs.readFileSync(pidFile, 'utf8'); } catch (e) {}
  rt.kill('SIGHUP');
  const ex = await Promise.race([rtExit, new Promise(res => setTimeout(() => res(null), 10000))]);
  await new Promise(res => setTimeout(res, 500));
  const hAlive = hpid > 0 && alive(hpid);
  if (hAlive) { try { process.kill(hpid, 'SIGKILL'); } catch (e) {} }
  if (!ex) { try { rt.kill('SIGKILL'); } catch (e) {} }
  ok('SIGHUP ends run-tests and the grandchild of the running step is gone', hpid > 0 && !!ex && ex.code === 130 && !hAlive, { hpid, hAlive, ex });
}
try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
console.log(failed ? `\n${failed} check(s) failed` : '\nAlles in Ordnung');
process.exit(failed ? 1 : 0);
