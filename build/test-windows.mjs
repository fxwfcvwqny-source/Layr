// Several windows: a file open in one window is locked for the others, and closing a window releases it.
// Usage: node build/test-windows.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the window and md test hooks)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2]; const PORT = 9343;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-win-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-win-files-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir, LAYR_TEST_WINDOWS: '1' };
const D = n => path.join(dir, n), J = JSON.stringify, pick = n => fs.writeFileSync(D('pick.txt'), n);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + J(extra) : ''}`); if (!cond) failed++; };

const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
// only processes of this run: they carry the debug port or the temporary profile in their command line
const mine = () => process.platform !== 'linux' ? [] : fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && +n !== process.pid).filter(n => {
  try { const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.includes(`--remote-debugging-port=${PORT}`) || c.includes(profile); } catch (e) { return false; } }).map(Number);
let proc = null; const known = new Set(), sockets = [];
const kill = async () => {
  for (const s of sockets.splice(0)) { try { s.close(); } catch (e) {} }
  for (const p of [proc && proc.pid, ...mine()]) { if (p) try { process.kill(p, 'SIGKILL'); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || mine().length); i++) await sleep(200);
};
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n));const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))};const flip=v=>{const c=document.getElementById('autoSave');c.checked=v;c.onchange({target:c})};const md=n=>TABS.find(t=>t.md&&t.md.name===n);const mds=()=>TABS.filter(t=>t.md).map(t=>t.md.name);`;
// connects to the next window that is not connected yet and returns its evaluate function
const attach = async () => {
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url) && !known.has(x.id)); }
  if (!t) throw new Error('window did not open');
  known.add(t.id);
  const ws = new WebSocket(t.webSocketDebuggerUrl), waiting = new Map(); let seq = 0; sockets.push(ws);
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const ev = code => new Promise((res, rej) => { const id = ++seq; const timer = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + code.slice(0, 80))); }, 30000);
    waiting.set(id, m => { clearTimeout(timer); if (m.result?.exceptionDetails) rej(new Error(J(m.result.exceptionDetails).slice(0, 500))); else res(m.result?.result?.value); });
    ws.send(J({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } })); });
  for (let i = 0; i < 60; i++) { if (await ev('typeof S==="object"&&!!S.bytes&&!tabBusy&&typeof mdAuto==="function"').catch(() => false)) break; await sleep(500); }
  await sleep(1500);
  const run = c => ev(`(async()=>{${HELP}${c}})()`);
  return { ev, run, open: async n => { pick(n); return await run('return await mdOpenFile(null)'); } };
};
const start = async (...files) => {
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox', ...files], { env, stdio: 'ignore' });
  return attach();
};
const count = async n => { let c = 0; for (let i = 0; i < 50; i++) { c = ((await pages()) || []).length; if (c === n) break; await sleep(200); } return c; };
const draftDir = path.join(profile, 'PDF-Werkbank', 'md-drafts');
const drafts = () => { try { return fs.readdirSync(draftDir).filter(n => n.endsWith('.json')).map(n => JSON.parse(fs.readFileSync(path.join(draftDir, n), 'utf8'))); } catch (e) { return []; } };

try {
  const first = await start();
  const bytes = await first.ev('(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()');
  await kill();
  const orig = Buffer.from(bytes);
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  for (const n of ['one.md', 'two.md', 'draft.md', 'other.md']) fs.writeFileSync(D(n), n + ' original\n');

  const w1 = await start(D('a.pdf'));
  await w1.run('flip(false)');
  await w1.open('one.md');
  await w1.ev(`werkbank.winTest('open')`);
  const w2 = await attach();
  ok('Windows: the hook opens a second window that can call the main process', (await count(2)) === 2 && (await w2.ev(`werkbank.winTest('count')`)) === 2);

  const pdfDup = await w2.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`);
  ok('Windows: a PDF open in the first window is refused in the second', !!pdfDup?.dup && !pdfDup.data, pdfDup);
  pick('one.md');
  const mdDup = await w2.ev(`werkbank.mdOpen(tabNewId(),null)`);
  ok('Windows: a Markdown file open in the first window is refused in the second', !!mdDup?.dup, mdDup);

  await w2.open('two.md');
  pick('one.md');
  const saveAs = await w2.run(`return await werkbank.mdSave(md('two.md').id,'from window two\\n',true,false)`);
  ok('Windows: "save as" onto a Markdown file of another window is refused', saveAs?.error === 'dup' && fs.readFileSync(D('one.md'), 'utf8') === 'one.md original\n', saveAs);

  const exp = async (name, target) => { pick(target); return await w2.ev(`werkbank.exportFile(${J(name)},new Uint8Array(${name.endsWith('.pdf') ? J(bytes) : J([...Buffer.from('exported text\n')])}))`); };
  const e1 = await exp('x.pdf', 'a.pdf'), e2 = await exp('x.md', 'one.md'), e3 = await exp('x.md', 'free.md');
  ok('Windows: export never overwrites a file of another window (a free name works)', e1 === null && e2 === null && e3 === 'free.md' && fs.readFileSync(D('a.pdf')).equals(orig) && fs.readFileSync(D('one.md'), 'utf8') === 'one.md original\n', [e1, e2, e3]);

  await w1.open('draft.md');
  await w1.run(`type(md('draft.md'),'unsaved\\n');await w(3300)`);
  const had = drafts().some(d => d.p === D('draft.md'));
  await w2.ev(`werkbank.winTest('open')`);
  const w3 = await attach(); await w3.run('await w(1500)');
  const left = drafts().find(d => d.p === D('draft.md')), seen = await w3.run('return mds()');
  ok('Windows: a new window leaves the draft of a file open elsewhere alone (no tab, no try counted)', had && left?.tries === 0 && left.text === 'unsaved\n' && !seen.includes('draft.md'), [had, left?.tries, seen]);
  await w3.ev(`werkbank.winTest('close')`);
  await count(2);

  await w2.ev(`werkbank.winTest('open',${J(D('a.pdf'))})`);
  const w4 = await attach();
  const name = await w4.ev('S.name');
  ok('Windows: a new window does not load a PDF that is already open', !/^a(\.pdf)?$/.test(name), name);
  await w4.ev(`werkbank.winTest('close')`);
  await count(2);

  await w2.ev(`werkbank.winTest('open',${J(D('b.pdf'))})`);
  const w5 = await attach();
  const held = await w1.ev(`werkbank.recentOpen(${J(D('b.pdf'))})`);
  await w5.open('other.md');
  pick('other.md');
  const heldMd = await w1.ev(`werkbank.mdOpen(tabNewId(),null)`);
  await w5.ev(`werkbank.winTest('close')`);
  const n = await count(2);
  const freeMd = await w1.open('other.md'), free = await w1.ev(`werkbank.recentOpen(${J(D('b.pdf'))}).then(r=>r&&{dup:r.dup,name:r.name})`);
  ok('Windows: closing a window releases its files', !!held?.dup && !!heldMd?.dup && n === 2 && freeMd === true && free?.name === 'b.pdf' && !free.dup, [held?.dup, heldMd, n, freeMd, free]);

  // w1 holds a.pdf again; it is gone from the disk but still belongs to that window
  await w1.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`);
  fs.rmSync(D('a.pdf'));
  fs.writeFileSync(D('c.pdf'), orig);
  await w2.ev(`werkbank.winTest('open',${J(D('c.pdf'))})`);
  const w6 = await attach();
  const ren = await w6.ev(`werkbank.renameFile('a')`);
  ok('Windows: rename never takes the name of a file another window holds (gone from the disk)', ren?.error === 'exists' && fs.existsSync(D('c.pdf')), ren);
  await w6.ev(`werkbank.newDoc()`);
  const auto = await w6.ev(`werkbank.autoSave('a',new Uint8Array(${J(bytes)}),true,TAB.id)`);
  ok('Windows: autosave of a new sheet skips that name too', auto === 'a (2).pdf' && !fs.existsSync(D('a.pdf')), auto);
  await w6.ev(`werkbank.winTest('close')`);
  await count(2);
  fs.writeFileSync(D('a.pdf'), orig);

  await w2.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`);
  ok('Windows: asking for a file of another window brings that window to the front', (await w1.ev(`werkbank.winTest('front')`)) === true && (await w2.ev(`werkbank.winTest('front')`)) === false);
  await w1.run(`flip(false)`);
  await w1.run(`type(md('draft.md'),'unsaved two\\n');await w(3300)`);
  fs.writeFileSync(D('close.txt'), '2');
  await w2.ev(`werkbank.winTest('closeAll')`); await sleep(2000);
  ok('Windows: closing all asks first; "Cancel" keeps every window and draft', (await count(2)) === 2 && drafts().some(d => d.p === D('draft.md')));
  fs.writeFileSync(D('close.txt'), '1');
  await w2.ev(`werkbank.winTest('closeAll')`);
  ok('Windows: closing all with "Don\'t save" closes every window and drops the draft', (await count(0)) === 0 && !drafts().some(d => d.p === D('draft.md')));
} catch (e) { ok('test run', false, String(e && e.stack || e)); }
finally {
  await kill();
  fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
