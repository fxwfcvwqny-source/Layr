// Markdown autosave drafts and recovery: a second profile run after SIGKILL gets the unsaved text back.
// Usage: node build/test-md-recovery.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the md test hook)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2]; const PORT = 9342;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-rec-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-rec-md-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir };
const D = n => path.join(dir, n), rd = n => fs.readFileSync(D(n), 'utf8'), pick = n => fs.writeFileSync(D('pick.txt'), n);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); if (!cond) failed++; };

const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
// only processes of this run: they carry the debug port or the temporary profile in their command line
const mine = () => process.platform !== 'linux' ? [] : fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && +n !== process.pid).filter(n => {
  try { const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.includes(`--remote-debugging-port=${PORT}`) || c.includes(profile); } catch (e) { return false; } }).map(Number);
let proc = null, ws = null, seq = 0; const waiting = new Map();
const kill = async () => {
  try { ws && ws.close(); } catch (e) {}
  for (const p of [proc && proc.pid, ...mine()]) { if (p) try { process.kill(p, 'SIGKILL'); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || mine().length); i++) await sleep(200);
};
const cdp = (method, params) => new Promise((res, rej) => { const id = ++seq; const t = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + method)); }, 30000);
  waiting.set(id, v => { clearTimeout(t); res(v); }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async code => { const r = await cdp('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value; };
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n)),toast=()=>(document.querySelector('.toast')||{}).textContent||'';const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))};const flip=v=>{const c=document.getElementById('autoSave');c.checked=v;c.onchange({target:c})};const md=n=>TABS.find(t=>t.md&&t.md.name===n);`;
const run = code => ev(`(async()=>{${HELP}${code}})()`);
const start = async () => {
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox'], { env, stdio: 'ignore' });
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url)); }
  if (!t) throw new Error('app did not start');
  ws = new WebSocket(t.webSocketDebuggerUrl); waiting.clear();
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  for (let i = 0; i < 60; i++) { if (await ev('typeof S==="object"&&!!S.bytes&&!tabBusy&&typeof mdAuto==="function"').catch(() => false)) break; await sleep(500); }
  await sleep(1500);
};
const open = async n => { pick(n); return await run('return await mdOpenFile(null)'); };

// drafts live next to the other settings of the profile
const userData = () => { for (const n of fs.readdirSync(profile)) if (fs.existsSync(path.join(profile, n, 'md-drafts'))) return path.join(profile, n); return null; };
const draftDir = () => { const u = userData(); return u ? path.join(u, 'md-drafts') : null; };
const drafts = () => { const d = draftDir(); return d ? fs.readdirSync(d).map(n => ({ n, f: path.join(d, n), ...(n.endsWith('.json') ? JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')) : {}) })) : []; };
const draftOf = n => drafts().find(x => x.p === D(n));

try {
  for (const n of ['a.md', 'b.md', 'c.md']) fs.writeFileSync(D(n), n + ' original\n');
  await start();
  await run('flip(false)');
  await open('a.md'); await open('b.md');
  await run(`type(md('a.md'),'a unsaved\\n');await w(3300)`);
  const d = draftOf('a.md'), mode = f => fs.statSync(f).mode & 0o777;
  ok('Draft: written when autosave is off (path, signature, time, text), file untouched', !!d && d.text === 'a unsaved\n' && d.sig && d.t > 0 && rd('a.md') === 'a.md original\n', d);
  ok('Draft: folder 0700, file 0600, name is sha256 of the path, no temp files', !!d && mode(draftDir()) === 0o700 && mode(d.f) === 0o600 && d.n === crypto.createHash('sha256').update(D('a.md')).digest('hex') + '.json' && drafts().length === 1, d && [mode(draftDir()), mode(d.f), d.n]);
  const lim = await run(`const t=md('a.md');return[await werkbank.mdDraft(t.id,'x'.repeat(11*1024*1024+1)),await werkbank.mdDraft(t.id,'a\\u0000'),await werkbank.mdDraft('nope','x')]`);
  ok('Draft: same limits as md-save, unknown tab refused', lim[0].error === 'size' && lim[1].error === 'nul' && lim[2].error === 'tab' && draftOf('a.md').text === 'a unsaved\n', lim);
  await run(`await mdSaveTab(md('a.md'),false,true)`);
  ok('Draft: removed after a successful save', !draftOf('a.md') && rd('a.md') === 'a unsaved\n');
  await run(`type(md('b.md'),'b unsaved\\n');await w(3300)`);
  const had = !!draftOf('b.md');
  await run(`type(md('b.md'),'b.md original\\n');await w(3300)`);
  ok('Draft: removed when the text is back to the saved one', had && !draftOf('b.md'));
  await run(`type(md('b.md'),'b again\\n');await w(3300);const t=md('b.md');await tabClose(t);await tabClose(t);await w(3300)`);
  ok('Draft: removed when the tab is discarded, a late timer does not bring it back', !draftOf('b.md') && rd('b.md') === 'b.md original\n' && !(await run(`return !!md('b.md')`)));
  await open('c.md');
  fs.writeFileSync(D('c.md'), 'c foreign\n'); fs.utimesSync(D('c.md'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await run(`flip(true);type(md('c.md'),'c mine\\n');await w(3300)`);
  ok('Draft: written when autosave may not write (changed outside)', draftOf('c.md')?.text === 'c mine\n' && rd('c.md') === 'c foreign\n');
  fs.writeFileSync(D('close.txt'), '1');
  // Browser.close asks the window to close, like the close button
  { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);
    await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(JSON.stringify({ id: 1, method: 'Browser.close' })); await sleep(500); try { b.close(); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || []).length; i++) await sleep(200);
  ok('Draft: "Don\'t save" at quit removes the drafts', !draftOf('c.md') && rd('c.md') === 'c foreign\n', drafts());
  fs.rmSync(D('close.txt'));
  await kill();
} catch (e) { ok('test run', false, String(e && e.stack || e)); }
finally {
  await kill();
  fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
