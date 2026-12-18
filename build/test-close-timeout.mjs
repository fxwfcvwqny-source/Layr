// S2-06: if the renderer does not answer the dirty query on close, the window must stay open (unsaved-changes prompt).
// Usage: node build/test-close-timeout.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
const exe = process.argv[2]; const PORT = 9341;
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-close-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, LAYR_CLOSE_HANG_TEST: '1' };
const proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox'], { env, stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(1000); t = ((await pages()) || []).find(x => /index\.html/.test(x.url)); }
let okAll = false;
if (!t) console.log('FAIL S2-06: app did not start');
else {
  await sleep(5000); // the test hook in main.js requests a close 1.5 s after load
  const left = await pages(); const alive = proc.exitCode === null && left && left.length > 0;
  console.log(`${alive ? 'OK  ' : 'FAIL'} S2-06: window stays open when the renderer does not answer the close query`, { pages: left && left.length, exit: proc.exitCode });
  okAll = alive;
}
try { proc.kill(); } catch (e) {} fs.rmSync(profile, { recursive: true, force: true });
process.exit(okAll ? 0 : 1);
